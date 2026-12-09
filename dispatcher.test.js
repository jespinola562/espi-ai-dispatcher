// End-to-end dry run of the AI dispatcher against a MOCK Vapi server. No real calls are placed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const express = require('express');

const placed = []; let n = 0;
const mock = express(); mock.use(express.json({ limit: '10mb' }));
mock.post('/call', (req, res) => { const id = `call_${++n}`; placed.push({ id, body: req.body }); res.json({ id, status: 'queued' }); });
mock.get('/call/:id', (req, res) => res.json({ id: req.params.id, status: 'in-progress' }));
const mockServer = mock.listen(0);

Object.assign(process.env, {
  DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'espi-')), INGEST_KEY: 'test-key',
  VAPI_BASE_URL: `http://127.0.0.1:${mockServer.address().port}`, VAPI_API_KEY: 'k', VAPI_PHONE_NUMBER_ID: 'pn_1',
  TRANSFER_NUMBER: '+13105550199', VAPI_WEBHOOK_SECRET: 'whsec', PUBLIC_URL: 'https://desk.example.com',
});
delete process.env.APP_PASSWORD;
const app = require('../server');
const F = require('./fixtures');

let base, server;
const call = async (method, p, body, headers = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const hook = (message, secret = 'whsec') => call('POST', '/api/vapi/webhook', { message }, { 'x-vapi-secret': secret });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const idOf = name => F.carriers.find(c => c.carrierInfo.carrierName === name).carrierInfo.carrierId + '';
const callFor = name => placed.find(p => p.body.customer.name === name);
const toolCall = (callId, name, args) => hook({ type: 'tool-calls', call: { id: callId }, toolCallList: [{ id: 'tc_' + Math.random(), type: 'function', function: { name, arguments: args } }] });

test.before(async () => {
  server = app.listen(0); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/api/ingest/carriers', F.carrierPages, { 'x-ingest-key': 'test-key' });
  await call('POST', '/api/ingest/shipments', F.historyPages, { 'x-ingest-key': 'test-key' });
  await call('PUT', '/api/settings', { callWindow: { start: 0, end: 24 }, callDays: '0,1,2,3,4,5,6' });
});
test.after(() => { server.close(); mockServer.close(); setTimeout(() => process.exit(0), 50); });

test('call list = carriers with ESPI load history, ranked by lane match; active + inactive; DNU/risk/no-phone/no-equipment skipped', async () => {
  const r = (await call('GET', '/api/calllist/2401')).body;
  assert.deepEqual(r.rows.map(x => x.name), ['ALPHA HAUL', 'HOTEL TRUCKING', 'KILO DRAYAGE', 'LIMA VANS', 'BRAVO LINES', 'DELTA TRANSPORT', 'ECHO FREIGHT']);
  assert.deepEqual(r.rows.map(x => x.tier), [1, 1, 1, 1, 2, 2, 4]);
  assert.equal(r.rows[0].laneLoads, 11); // 10 + test load 2386 (accounting review)
  assert.ok(r.rows.find(x => x.name === 'HOTEL TRUCKING').flags.some(f => /Inactive/.test(f)), 'inactive carrier included and flagged');
  const skipped = Object.fromEntries(r.skipped.map(s => [s.name, s.reason]));
  assert.match(skipped['FOXTROT CARRIERS'], /DNU/);
  assert.match(skipped['INDIA LOGISTICS'], /double broker/);
  assert.match(skipped['GOLF REEFER'], /No VAN/);
  assert.match(skipped['MIKE TRANSIT'], /phone/);
  assert.ok(!skipped['CHARLIE EXPRESS'] && !r.rows.some(x => x.name === 'CHARLIE EXPRESS'), 'no hauled history = not on list');
  assert.equal(r.rows[0].phone.number, '+12135550010', 'dispatch contact phone in E.164');
});

test('closed/test load 2386 cannot be campaigned, but a test call to my own phone works', async () => {
  const blocked = await call('POST', '/api/campaign/2386/start', {});
  assert.equal(blocked.status, 400); assert.match(blocked.body.error, /closed|test/);
  const t = await call('POST', '/api/test-call/2386', { phone: '(310) 555-0100' });
  assert.equal(t.status, 200);
  assert.equal(placed.at(-1).body.customer.number, '+13105550100');
  const bad = await call('POST', '/api/campaign/2402/start', {});
  assert.match(bad.body.error, /Target rate missing/);
});

test('wave of 3; script has target rate only, never the max, no addresses or customer', async () => {
  const before = placed.length;
  const r = await call('POST', '/api/campaign/2401/start', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await sleep(100);
  const wave = placed.slice(before);
  assert.deepEqual(wave.map(p => p.body.customer.name), ['ALPHA HAUL', 'HOTEL TRUCKING', 'KILO DRAYAGE']);
  const json = JSON.stringify(wave[0].body);
  assert.ok(json.includes('$1,100'), 'target rate given');
  assert.ok(!/1,?250/.test(json), 'MAX BUY RATE MUST NEVER BE SENT TO VAPI');
  assert.ok(!json.includes('6101 Peachtree') && !json.includes('Secret Customer') && !json.includes('Stater'), 'no street address / customer / receiver name');
  assert.ok(json.includes('AI assistant'), 'AI disclosure');
  assert.match(wave[0].body.assistant.firstMessage, /December 10, at 8 AM/, 'pickup date and time in the pitch');
  assert.match(wave[0].body.assistant.firstMessage, /\$1,100/, 'rate in the pitch');
  assert.match(wave[0].body.assistant.model.messages[0].content, /MC number/);
  const a = wave[0].body.assistant;
  assert.equal(a.server.headers['x-vapi-secret'], 'whsec');
  const tr = a.model.tools.find(t => t.type === 'transferCall');
  assert.equal(tr.destinations[0].number, '+13105550199');
  assert.equal(tr.destinations[0].transferPlan.mode, 'warm-transfer-say-summary');
});

test('webhook secret is enforced', async () => {
  assert.equal((await hook({ type: 'status-update', call: { id: 'x' }, status: 'ended' }, 'wrong')).status, 401);
});

test('interested carrier -> TRANSFER; second interested at same time -> CALLBACK; info logged; stop after transfer', async () => {
  const hotel = callFor('HOTEL TRUCKING').id, alpha = callFor('ALPHA HAUL').id, kilo = callFor('KILO DRAYAGE').id;
  const r1 = await toolCall(hotel, 'log_carrier_response', { interested: true, truck_empty_now: 'yes', truck_location: 'Pomona, CA', empty_time: 'now', can_make_pickup: 'yes', requested_rate: 1200, contact_name: 'Rosa', mc_number: 'MC 100017' });
  assert.match(r1.body.results[0].result, /^TRANSFER/);
  const r2 = await toolCall(alpha, 'log_carrier_response', JSON.stringify({ interested: true, truck_empty_now: 'no', truck_location: 'Fontana, CA', empty_time: '2pm', mc_number: '999999' }));
  assert.match(r2.body.results[0].result, /^CALLBACK/, 'only one live transfer at a time');
  await hook({ type: 'status-update', call: { id: hotel }, status: 'forwarding' });
  await hook({ type: 'end-of-call-report', call: { id: hotel }, endedReason: 'assistant-forwarded-call', artifact: { transcript: 'AI: Hi... User: yes', recordingUrl: 'https://rec/1' } });
  await hook({ type: 'end-of-call-report', call: { id: alpha }, endedReason: 'assistant-ended-call' });
  await hook({ type: 'end-of-call-report', call: { id: kilo }, endedReason: 'voicemail' });
  await sleep(1800);
  const r = (await call('GET', '/api/calllist/2401')).body;
  assert.equal(r.campaign.status, 'transferred', 'stops dialing after a transfer');
  const byName = Object.fromEntries(r.calls.map(c => [c.carrierName, c]));
  assert.equal(byName['HOTEL TRUCKING'].outcome, 'Transferred');
  assert.equal(byName['HOTEL TRUCKING'].response.truck_location, 'Pomona, CA');
  assert.equal(byName['ALPHA HAUL'].outcome, 'Interested: call back');
  assert.equal(byName['HOTEL TRUCKING'].response.mc_match, true, 'MC matches profile');
  assert.equal(byName['ALPHA HAUL'].response.mc_match, false, 'MC mismatch flagged');
  assert.equal(byName['ALPHA HAUL'].response.mc_on_file, '100010');
  assert.equal(byName['KILO DRAYAGE'].outcome, 'Voicemail');
  const live = (await call('GET', '/api/live')).body;
  assert.deepEqual(live.hot.map(h => h.carrierName).sort(), ['ALPHA HAUL', 'HOTEL TRUCKING']);
});

test('resume -> next wave; do-not-call honored; not-interested logged; carrier activity tracked', async () => {
  const before = placed.length;
  await call('POST', '/api/campaign/2401/resume');
  await sleep(100);
  assert.deepEqual(placed.slice(before).map(p => p.body.customer.name), ['LIMA VANS', 'BRAVO LINES', 'DELTA TRANSPORT']);
  const lima = callFor('LIMA VANS').id, bravo = callFor('BRAVO LINES').id, delta = callFor('DELTA TRANSPORT').id;
  await toolCall(lima, 'do_not_call', { reason: 'no robots' });
  await toolCall(bravo, 'log_carrier_response', { interested: false, truck_empty_now: 'no', notes: 'runs Fresno to LA on Mondays' });
  for (const [id, why] of [[lima, 'assistant-ended-call'], [bravo, 'customer-ended-call'], [delta, 'customer-did-not-answer']]) await hook({ type: 'end-of-call-report', call: { id }, endedReason: why });
  await sleep(1800);
  const r = (await call('GET', '/api/calllist/2401')).body;
  assert.ok(!r.rows.some(x => x.name === 'LIMA VANS'), 'DNC carrier removed from future lists');
  const byName = Object.fromEntries(r.calls.map(c => [c.carrierName, c]));
  assert.equal(byName['LIMA VANS'].outcome, 'Do not call');
  assert.equal(byName['BRAVO LINES'].outcome, 'No truck');
  assert.equal(byName['DELTA TRANSPORT'].outcome, 'No answer');
  assert.equal(placed.at(-1).body.customer.name, 'ECHO FREIGHT', 'third wave continues down the list');
  const act = (await call('GET', '/api/carrier-activity')).body.rows;
  const h = act.find(a => a.name === 'HOTEL TRUCKING');
  assert.equal(h.transferred, 1); assert.equal(h.lastLocation, 'Pomona, CA');
});

test('frequency cap: no more than 2 AI calls per carrier per day', async () => {
  const one = await call('POST', `/api/call-one/2401/${idOf('ALPHA HAUL')}`, {});
  assert.equal(one.status, 200);
  await hook({ type: 'end-of-call-report', call: { id: placed.at(-1).id }, endedReason: 'customer-did-not-answer' });
  await call('POST', '/api/campaign/2401/stop');
  await call('PUT', '/api/settings', {});
  // ALPHA now has 2 calls today; restarting the list must skip ALPHA
  const echo = placed.find(p => p.body.customer.name === 'ECHO FREIGHT').id;
  await hook({ type: 'end-of-call-report', call: { id: echo }, endedReason: 'customer-did-not-answer' });
  const before = placed.length;
  const r = await call('POST', '/api/campaign/2401/start', { carrierIds: [idOf('ALPHA HAUL'), idOf('DELTA TRANSPORT')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await sleep(100);
  assert.deepEqual(placed.slice(before).map(p => p.body.customer.name), ['DELTA TRANSPORT']);
});

test('no bank/tax values persisted', async () => {
  await sleep(400);
  const raw = fs.readFileSync(path.join(process.env.DATA_DIR, 'store.json'), 'utf8');
  assert.ok(!/121000358|000123456789|99-9999999/.test(raw));
});
