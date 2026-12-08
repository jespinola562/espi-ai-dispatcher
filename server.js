const express = require('express');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
const path = require('path');
const store = require('./lib/store');
const { normCarrier, normShipment, extractRecords, money, num, text, scrub, equipCode, date } = require('./lib/normalize');
const { loadGuards, inCallWindow, e164 } = require('./lib/calllist');
const vapi = require('./lib/vapi');
const campaign = require('./lib/campaign');

const env = process.env;
const PORT = env.PORT || 3000;
const APP_PASSWORD = env.APP_PASSWORD || '';
const INGEST_KEY = env.INGEST_KEY || '';
const SESSION_SECRET = env.SESSION_SECRET || crypto.randomBytes(24).toString('hex');
const SB = {
  base: (env.SUNNYBROOK_BASE_URL || '').replace(/\/$/, ''),
  token: env.SUNNYBROOK_TOKEN || '',
  carrierPath: env.SUNNYBROOK_CARRIER_PATH || '/public-api/carrier',
  shipmentsPath: env.SUNNYBROOK_SHIPMENTS_PATH || '',
  shipmentDetailPath: env.SUNNYBROOK_SHIPMENT_DETAIL_PATH || '', // e.g. /public-api/shipment/{id}
  pageSize: Number(env.SUNNYBROOK_PAGE_SIZE || 100),
  pageStart: Number(env.SUNNYBROOK_PAGE_START || 1),
};

const app = express();
app.use(express.json({ limit: '60mb' }));
app.use(cookieParser(SESSION_SECRET));

// ---------- auth ----------
const userOf = req => req.signedCookies?.espi_user || null;
function requireUser(req, res, next) {
  if (!APP_PASSWORD) { req.user = 'local'; return next(); }
  const u = userOf(req);
  if (!u) return res.status(401).json({ error: 'Not signed in' });
  req.user = u; next();
}
function requireIngest(req, res, next) {
  const key = req.get('x-ingest-key');
  if (INGEST_KEY && key && crypto.timingSafeEqual(Buffer.from(key.padEnd(64)), Buffer.from(INGEST_KEY.padEnd(64))) && key.length === INGEST_KEY.length) { req.user = 'n8n'; return next(); }
  return requireUser(req, res, next);
}
app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
  const { password = '', name = '' } = req.body || {};
  if (!APP_PASSWORD || password !== APP_PASSWORD || !String(name).trim()) return res.redirect('/login.html?e=1');
  res.cookie('espi_user', String(name).trim().slice(0, 60), { signed: true, httpOnly: true, sameSite: 'lax', secure: env.NODE_ENV === 'production', maxAge: 1000 * 60 * 60 * 24 * 14 });
  store.audit(String(name).trim(), 'sign in');
  res.redirect('/');
});
app.post('/logout', (req, res) => { res.clearCookie('espi_user'); res.redirect('/login.html'); });
app.get('/', (req, res, next) => (APP_PASSWORD && !userOf(req) ? res.redirect('/login.html') : next()));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.json({ ok: true }));

// ---------- helpers ----------
const db = () => store.load();
function allShipments() {
  const d = db();
  const map = new Map(d.shipments.records.map(s => [s.shipmentId, s]));
  for (const [id, s] of Object.entries(d.manualShipments)) if (!map.has(id)) map.set(id, s);
  return map;
}
function getShipment(id) {
  const base = allShipments().get(String(id));
  if (!base) return null;
  const o = db().overrides[String(id)] || {};
  const s = JSON.parse(JSON.stringify(base));
  for (const k of ['status', 'commodity', 'customerName']) if (o[k] !== undefined && o[k] !== '') s[k] = o[k];
  for (const k of ['weight', 'pieces', 'customerMiles', 'trailerLength']) if (o[k] !== undefined && o[k] !== '') s[k] = num(o[k]);
  for (const k of ['beginningBuyRate', 'maxBuyRate']) if (o[k] !== undefined && o[k] !== '') s[k] = money(o[k]);
  if (o.equipment) { s.equipmentRaw = o.equipment; s.equipment = equipCode(o.equipment); }
  for (const side of ['origin', 'destination']) if (o[side]) s[side] = { ...(s[side] || {}), ...Object.fromEntries(Object.entries(o[side]).filter(([, v]) => v !== '' && v !== undefined)) };
  s.overridden = Object.keys(o);
  return s;
}
const missingFields = s => ['equipment', 'beginningBuyRate', 'maxBuyRate', 'status'].filter(k => s[k] === null || s[k] === '' || s[k] === undefined)
  .concat(!s.origin?.city ? ['origin'] : [], !s.destination?.city ? ['destination'] : [], !s.origin?.date ? ['pickup date'] : []);

function snapshot(kind, body, source, user) {
  const { records, meta } = extractRecords(body);
  const norm = kind === 'carriers' ? normCarrier : normShipment;
  const idKey = kind === 'carriers' ? 'carrierId' : 'shipmentId';
  const seen = new Map(); let invalid = 0; let duplicates = 0;
  const raws = {};
  for (const r of records) {
    const n = norm(r);
    if (!n) { invalid++; continue; }
    if (seen.has(n[idKey])) duplicates++;
    seen.set(n[idKey], n);
    if (kind === 'shipments') raws[n[idKey]] = scrub(r);
  }
  const reportedTotal = meta.reportedTotals.length ? Math.max(...meta.reportedTotals) : null;
  if (seen.size === 0) {
    store.audit(user, `${kind} ingest REJECTED`, { source, received: records.length, reason: 'no valid records' });
    return { ok: false, error: `No valid ${kind} records found in payload (${records.length} raw items). Existing data kept.` };
  }
  const prev = db()[kind].records.length;
  const warnings = [];
  if (reportedTotal !== null && seen.size < reportedTotal) warnings.push(`INCOMPLETE: API reported ${reportedTotal} but only ${seen.size} unique records received. Check pagination.`);
  if (prev && seen.size < prev * 0.7) warnings.push(`Record count dropped from ${prev} to ${seen.size}. Check pagination.`);
  const snap = { records: [...seen.values()], receivedAt: new Date().toISOString(), source, rawItems: records.length, unique: seen.size, duplicates, invalid, reportedTotal, warnings };
  if (kind === 'shipments') snap.raw = raws;
  db()[kind] = snap;
  store.save();
  store.audit(user, `${kind} snapshot loaded`, { source, unique: seen.size, duplicates, invalid, reportedTotal, warnings: warnings.join(' ') || undefined });
  return { ok: true, unique: seen.size, duplicates, invalid, reportedTotal, warnings };
}

// ---------- ingest (n8n pushes here) ----------
app.post('/api/ingest/carriers', requireIngest, (req, res) => { const r = snapshot('carriers', req.body, req.get('x-source') || 'push', req.user); res.status(r.ok ? 200 : 422).json(r); });
app.post('/api/ingest/shipments', requireIngest, (req, res) => { const r = snapshot('shipments', req.body, req.get('x-source') || 'push', req.user); res.status(r.ok ? 200 : 422).json(r); });
app.post('/api/ingest/shipment', requireIngest, (req, res) => {
  const body = req.body;
  if (body && body.error) return res.status(422).json({ ok: false, error: `Sunnybrook returned an error: ${text(body.error)}` });
  const { records } = extractRecords(body);
  const s = normShipment(records[0] || body);
  if (!s) return res.status(422).json({ ok: false, error: 'Could not find a shipmentId in payload' });
  const d = db();
  const idx = d.shipments.records.findIndex(x => x.shipmentId === s.shipmentId);
  if (idx >= 0) d.shipments.records[idx] = s; else d.manualShipments[s.shipmentId] = s;
  d.shipments.raw = d.shipments.raw || {}; d.shipments.raw[s.shipmentId] = scrub(records[0] || body);
  store.save(); store.audit(req.user, 'shipment detail loaded', { shipmentId: s.shipmentId });
  res.json({ ok: true, shipmentId: s.shipmentId, missing: missingFields(s) });
});

// ---------- optional direct pull from Sunnybrook ----------
async function sbFetch(p) {
  const r = await fetch(SB.base + p, { headers: { Authorization: `Bearer ${SB.token}`, Accept: 'application/json' } });
  const body = await r.json().catch(() => null);
  if (!r.ok || !body || body.error) throw new Error(`Sunnybrook ${r.status} on ${p}: ${body?.error ? text(body.error) : 'bad response'}`);
  return body;
}
async function pullAll(p) {
  // Stops on an empty page or once the API's reported total is reached. Does not trust pageSize being honored.
  const pages = []; let got = 0;
  for (let page = SB.pageStart, i = 0; i < 500; page++, i++) {
    const sep = p.includes('?') ? '&' : '?';
    const body = await sbFetch(`${p}${sep}page=${page}&pageSize=${SB.pageSize}`);
    const data = Array.isArray(body.data) ? body.data : Array.isArray(body) ? body : [];
    if (!data.length) break;
    pages.push(body); got += data.length;
    const total = num(body.totalCount ?? body.total ?? body.totalRecords ?? body.totalItems);
    if (total !== null && got >= total) break;
  }
  return pages;
}
app.get('/api/sync/config', requireUser, (req, res) => res.json({ direct: !!(SB.base && SB.token), carriers: !!(SB.base && SB.token), shipments: !!(SB.base && SB.token && SB.shipmentsPath), detail: !!(SB.base && SB.token && SB.shipmentDetailPath), waveSize: db().settings.waveSize, maxPerDay: db().settings.maxAiCallsPerCarrierPerDay, vapi: vapi.configured(), ingestKey: !!INGEST_KEY, passwordSet: !!APP_PASSWORD }));
app.post('/api/sync/:kind', requireUser, async (req, res) => {
  try {
    if (!SB.base || !SB.token) throw new Error('Direct Sunnybrook sync is not configured (SUNNYBROOK_BASE_URL / SUNNYBROOK_TOKEN).');
    if (req.params.kind === 'carriers') return res.json(snapshot('carriers', await pullAll(SB.carrierPath), 'direct', req.user));
    if (req.params.kind === 'shipments') { if (!SB.shipmentsPath) throw new Error('SUNNYBROOK_SHIPMENTS_PATH not set'); return res.json(snapshot('shipments', await pullAll(SB.shipmentsPath), 'direct', req.user)); }
    throw new Error('Unknown sync kind');
  } catch (e) { store.audit(req.user, 'sync failed', { kind: req.params.kind, error: e.message }); res.status(502).json({ ok: false, error: e.message }); }
});
app.post('/api/sync/shipment/:id', requireUser, async (req, res) => {
  try {
    if (!SB.base || !SB.token || !SB.shipmentDetailPath) throw new Error('SUNNYBROOK_SHIPMENT_DETAIL_PATH not set');
    const body = await sbFetch(SB.shipmentDetailPath.replace('{id}', encodeURIComponent(req.params.id)));
    const { records } = extractRecords(body);
    const s = normShipment(records[0] || body);
    if (!s || s.shipmentId !== String(req.params.id)) throw new Error(`Shipment ${req.params.id} not found in response`);
    const d = db(); const idx = d.shipments.records.findIndex(x => x.shipmentId === s.shipmentId);
    if (idx >= 0) d.shipments.records[idx] = s; else d.manualShipments[s.shipmentId] = s;
    d.shipments.raw[s.shipmentId] = scrub(records[0] || body); store.save();
    store.audit(req.user, 'shipment detail pulled', { shipmentId: s.shipmentId });
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ ok: false, error: e.message }); }
});

// ---------- shipments ----------
app.get('/api/shipments', requireUser, (req, res) => {
  const d = db();
  const q = String(req.query.q || '').toLowerCase();
  const scope = req.query.scope || 'open';
  const closed = d.settings.closedStatuses.map(s => s.toLowerCase());
  const rows = [...allShipments().keys()].map(getShipment).filter(Boolean)
    .filter(s => scope === 'all' || !closed.includes((s.status || '').toLowerCase()))
    .filter(s => !q || [s.shipmentId, s.status, s.customerName, s.origin?.city, s.destination?.city, s.equipment].join(' ').toLowerCase().includes(q))
    .map(s => { const g = loadGuards(s, d.settings); const camp = d.campaigns[s.shipmentId]; return { ...s, pricingOk: g.pricing.ok, blocked: g.blocked, campaignStatus: camp?.status || null, missing: missingFields(s) }; })
    .sort((a, b) => (b.origin?.date || '').localeCompare(a.origin?.date || '') || Number(b.shipmentId) - Number(a.shipmentId));
  res.json({ rows: rows.slice(0, 500), total: rows.length });
});
app.get('/api/shipments/:id', requireUser, (req, res) => {
  const s = getShipment(req.params.id);
  if (!s) return res.status(404).json({ error: 'Shipment not found' });
  res.json({ shipment: s, override: db().overrides[s.shipmentId] || {}, raw: db().shipments.raw?.[s.shipmentId] || null, missing: missingFields(s) });
});
app.put('/api/shipments/:id/override', requireUser, (req, res) => {
  const id = String(req.params.id);
  if (!allShipments().has(id)) return res.status(404).json({ error: 'Shipment not found' });
  const allowed = ['status', 'equipment', 'trailerLength', 'weight', 'pieces', 'commodity', 'customerMiles', 'beginningBuyRate', 'maxBuyRate', 'customerName', 'origin', 'destination'];
  const o = {};
  for (const k of allowed) if (req.body[k] !== undefined && req.body[k] !== '') o[k] = req.body[k];
  for (const side of ['origin', 'destination']) if (o[side]) { o[side] = { city: o[side].city, state: o[side].state, zip: o[side].zip, date: date(o[side].date) || undefined, name: o[side].name }; }
  db().overrides[id] = o; store.save();
  store.audit(req.user, 'shipment fields corrected', { shipmentId: id, fields: Object.keys(o).join(', ') });
  res.json({ ok: true });
});
app.post('/api/shipments', requireUser, (req, res) => {
  const b = req.body || {};
  const id = String(b.shipmentId || '').trim();
  if (!id) return res.status(400).json({ error: 'Shipment ID required' });
  if (allShipments().has(id)) return res.status(409).json({ error: 'Shipment already exists. Open it and correct fields instead.' });
  const s = normShipment({ shipmentId: id, status: b.status || 'manual', equipmentType: b.equipment, trailerLength: b.trailerLength, weight: b.weight, commodity: b.commodity, customerMiles: b.customerMiles, beginningBuyRate: b.beginningBuyRate, maxBuyRate: b.maxBuyRate,
    stops: [{ stopType: 'Pickup', city: b.originCity, state: b.originState, zip: b.originZip, date: b.pickupDate }, { stopType: 'Delivery', city: b.destCity, state: b.destState, zip: b.destZip, date: b.deliveryDate }] });
  db().manualShipments[id] = s; store.save();
  store.audit(req.user, 'manual shipment added', { shipmentId: id });
  res.json({ ok: true, shipmentId: id });
});

// ---------- AI dispatcher: call list, calling, webhooks ----------
campaign.setShipmentGetter(getShipment);
const lastCallsFor = shipmentId => {
  const m = {};
  for (const c of Object.values(db().calls)) if (c.shipmentId === shipmentId && !c.test && c.carrierId) { if (!m[c.carrierId] || c.createdAt > m[c.carrierId].createdAt) m[c.carrierId] = c; }
  return m;
};
const publicCall = c => { const { transcript, ...rest } = c; return { ...rest, hasTranscript: !!transcript }; };

app.get('/api/calllist/:id', requireUser, (req, res) => {
  const d = db();
  const s = getShipment(req.params.id);
  if (!s) return res.status(404).json({ error: 'Load not found' });
  if (!d.carriers.records.length) return res.status(409).json({ error: 'No carrier data loaded yet. Load carriers on the Data page.' });
  const camp = d.campaigns[s.shipmentId] || null;
  const guards = loadGuards(s, d.settings, { targetRate: camp?.targetRate });
  const { callable, skipped } = campaign.callList(s);
  const last = lastCallsFor(s.shipmentId);
  const nowIso = new Date();
  const rows = callable.map(r => ({ ...r, lastCall: last[r.carrierId] ? publicCall(last[r.carrierId]) : null, window: inCallWindow({ state: r.state }, d.settings, nowIso), queued: camp?.queue?.includes(r.carrierId) || false }));
  const calls = Object.values(d.calls).filter(c => c.shipmentId === s.shipmentId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicCall);
  const dates = d.shipments.records.map(x => x.origin?.date).filter(Boolean).sort();
  res.json({ shipment: { ...s, maxBuyRate: s.maxBuyRate }, guards, rows, skipped, campaign: camp, calls, vapi: vapi.configured(), agent: d.agent,
    data: { carriersAt: d.carriers.receivedAt, shipmentsAt: d.shipments.receivedAt, historyCount: d.shipments.records.length, historyFrom: dates[0] || null, historyTo: dates[dates.length - 1] || null, warnings: [...(d.carriers.warnings || []), ...(d.shipments.warnings || [])] } });
});
app.post('/api/campaign/:id/start', requireUser, async (req, res) => {
  try {
    const rate = req.body.targetRate !== undefined && req.body.targetRate !== '' ? money(req.body.targetRate) : undefined;
    await campaign.startCampaign(String(req.params.id), { carrierIds: (req.body.carrierIds || []).map(String), targetRate: rate, user: req.user });
    res.json({ ok: true, campaign: db().campaigns[req.params.id] });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/campaign/:id/:action(pause|resume|stop)', requireUser, (req, res) => {
  try {
    const map = { pause: 'paused', resume: 'running', stop: 'stopped' };
    res.json({ ok: true, campaign: campaign.setCampaignStatus(String(req.params.id), map[req.params.action], req.user) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/call-one/:id/:cid', requireUser, async (req, res) => {
  try {
    const d = db(); const s = getShipment(req.params.id);
    if (!s) throw new Error('Load not found');
    const conf = vapi.configured(); if (!conf.ok) throw new Error(`AI calling not set up: missing ${conf.missing.join(', ')}`);
    const rate = req.body.targetRate ? money(req.body.targetRate) : d.campaigns[s.shipmentId]?.targetRate;
    const g = loadGuards(s, d.settings, { targetRate: rate });
    if (g.blocked) throw new Error(`Calling blocked: ${g.blocks.join('; ')}`);
    const row = campaign.callList(s).callable.find(r => r.carrierId === String(req.params.cid));
    if (!row) throw new Error('Carrier is not on the call list (DNU, do-not-call, no phone, or no matching history)');
    const rec = await campaign.dial({ sh: s, targetRate: g.pricing.targetRate, row, phone: row.phone.number, carrierName: row.name, user: req.user });
    if (rec.error) throw new Error(rec.error);
    res.json({ ok: true, call: publicCall(rec) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Test call: rings YOUR phone with the real script for any load (including closed/test loads like 2386).
app.post('/api/test-call/:id', requireUser, async (req, res) => {
  try {
    const s = getShipment(req.params.id); if (!s) throw new Error('Load not found');
    const conf = vapi.configured(); if (!conf.ok) throw new Error(`AI calling not set up: missing ${conf.missing.join(', ')}`);
    const phone = e164(req.body.phone || env.TEST_PHONE);
    if (!phone) throw new Error('Enter the phone number to ring (your cell)');
    const rate = money(req.body.targetRate) || s.beginningBuyRate;
    if (!(rate > 0)) throw new Error('Enter a target rate');
    const rec = await campaign.dial({ sh: s, targetRate: rate, row: { carrierId: null, laneLoads: 2, totalLoads: 5, tierLabel: 'Test' }, phone, carrierName: req.body.carrierName || 'Test Trucking', test: true, user: req.user });
    if (rec.error) throw new Error(rec.error);
    res.json({ ok: true, call: publicCall(rec) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/vapi/webhook', (req, res) => {
  const secret = vapi.cfg().webhookSecret;
  const got = req.get('x-vapi-secret') || (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!secret || !got || got.length !== secret.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(secret))) return res.status(401).json({ error: 'bad secret' });
  try { res.json(campaign.handleWebhook(req.body)); } catch (e) { console.error('webhook error', e); res.status(200).json({}); }
});

// ---------- live board, leads, carrier activity ----------
app.get('/api/live', requireUser, (req, res) => {
  const d = db();
  const all = Object.values(d.calls);
  const active = all.filter(c => c.status !== 'ended').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicCall);
  const since = Date.now() - 12 * 3600 * 1000;
  const hot = all.filter(c => campaign.HOT.has(c.outcome) && Date.parse(c.createdAt) > since && !d.leadStatus[c.callId]).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicCall);
  const running = Object.values(d.campaigns).filter(c => ['running', 'waiting'].includes(c.status)).map(c => c.shipmentId);
  res.json({ active, hot, running, agent: d.agent });
});
app.put('/api/agent', requireUser, (req, res) => { db().agent.available = !!req.body.available; store.save(); store.audit(req.user, req.body.available ? 'available for transfers' : 'not available for transfers'); res.json(db().agent); });
app.get('/api/leads', requireUser, (req, res) => {
  const d = db(); const days = Number(req.query.days || 7); const since = Date.now() - days * 86400000;
  const rows = Object.values(d.calls).filter(c => !c.test && c.response && Date.parse(c.createdAt) > since).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(c => ({ ...publicCall(c), lead: d.leadStatus[c.callId] || null }));
  res.json({ rows });
});
app.put('/api/leads/:callId', requireUser, (req, res) => {
  const d = db(); const c = d.calls[req.params.callId]; if (!c) return res.status(404).json({ error: 'Call not found' });
  d.leadStatus[c.callId] = { status: text(req.body.status), note: text(req.body.note), by: req.user, at: new Date().toISOString() };
  store.save(); store.audit(req.user, 'lead updated', { carrier: c.carrierName, shipmentId: c.shipmentId, status: text(req.body.status) });
  res.json({ ok: true });
});
app.get('/api/calls/:callId', requireUser, (req, res) => { const c = db().calls[req.params.callId]; if (!c) return res.status(404).json({ error: 'Not found' }); res.json({ ...c, lead: db().leadStatus[c.callId] || null }); });
app.get('/api/carrier-activity', requireUser, (req, res) => {
  const d = db(); const m = new Map();
  const names = new Map(d.carriers.records.map(c => [c.carrierId, c]));
  for (const c of Object.values(d.calls)) {
    if (c.test || !c.carrierId) continue;
    const a = m.get(c.carrierId) || { carrierId: c.carrierId, name: c.carrierName, calls: 0, answered: 0, interested: 0, transferred: 0, voicemail: 0, noAnswer: 0, lastCall: null, lastOutcome: null, lastLocation: null };
    a.calls++;
    if (c.response || ['Transferred', 'Hung up / no info', 'Do not call'].includes(c.outcome)) a.answered++;
    if (c.response?.interested) a.interested++;
    if (c.outcome === 'Transferred') a.transferred++;
    if (c.outcome === 'Voicemail') a.voicemail++;
    if (['No answer', 'Busy'].includes(c.outcome)) a.noAnswer++;
    if (!a.lastCall || c.createdAt > a.lastCall) { a.lastCall = c.createdAt; a.lastOutcome = c.outcome; if (c.response?.truck_location) a.lastLocation = c.response.truck_location; }
    m.set(c.carrierId, a);
  }
  const rows = [...m.values()].map(a => ({ ...a, active: names.get(a.carrierId)?.active ?? null, dnc: d.settings.dnc.includes(a.carrierId) })).sort((a, b) => (b.lastCall || '').localeCompare(a.lastCall || ''));
  res.json({ rows });
});

// ---------- settings / data / audit ----------
app.get('/api/settings', requireUser, (req, res) => res.json(db().settings));
app.put('/api/settings', requireUser, (req, res) => {
  const b = req.body || {}; const s = db().settings;
  const list = v => (Array.isArray(v) ? v : String(v || '').split(/[\n,]/)).map(x => String(x).trim()).filter(Boolean);
  for (const k of ['waveSize', 'maxAiCallsPerCarrierPerDay']) if (b[k] !== undefined) s[k] = Math.max(1, Math.min(20, Number(b[k]) || 1));
  if (b.callWindow) s.callWindow = { start: Math.max(0, Math.min(23, Number(b.callWindow.start))), end: Math.max(1, Math.min(24, Number(b.callWindow.end))) };
  if (b.callDays) s.callDays = list(b.callDays).map(Number).filter(n => n >= 0 && n <= 6);
  for (const k of ['volumeStatuses', 'closedStatuses', 'riskKeywords']) if (b[k] !== undefined) s[k] = list(b[k]).map(x => x.toLowerCase());
  for (const k of ['selfCarrierIds', 'testShipmentIds', 'dnc']) if (b[k] !== undefined) s[k] = list(b[k]);
  for (const k of ['allowReeferOnVan', 'stopOnTransfer', 'includeOtherLanes']) if (b[k] !== undefined) s[k] = !!b[k];
  if (b.agentName) s.agentName = text(b.agentName).slice(0, 20);
  store.save(); store.audit(req.user, 'settings changed');
  res.json(s);
});
app.get('/api/data', requireUser, (req, res) => {
  const d = db();
  const strip = x => { const { records, raw, ...rest } = x; return { ...rest, count: records.length }; };
  const statusCounts = {};
  for (const s of d.shipments.records) { const k = (s.status || '(blank)').toLowerCase(); statusCounts[k] = (statusCounts[k] || 0) + 1; }
  res.json({ carriers: strip(d.carriers), shipments: strip(d.shipments), manual: Object.keys(d.manualShipments).length, statusCounts, dataDir: store.DATA_DIR, persistent: !!env.DATA_DIR });
});
app.get('/api/audit', requireUser, (req, res) => res.json(db().audit.slice(0, 500)));
app.get('/api/me', requireUser, (req, res) => res.json({ user: req.user }));

if (require.main === module) {
  if (!APP_PASSWORD) console.warn('WARNING: APP_PASSWORD not set. App is open to anyone who can reach it.');
  store.load();
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { store.flush(); } finally { process.exit(0); } });
  setInterval(() => campaign.reconcile().catch(e => console.error('reconcile', e.message)), 60 * 1000);
  setInterval(() => campaign.tick().catch(e => console.error('tick', e.message)), 30 * 1000);
  const v = vapi.configured();
  app.listen(PORT, () => console.log(`ESPI AI Dispatcher on :${PORT} (AI calling ${v.ok ? 'ready' : 'NOT set up: ' + v.missing.join(', ')})`));
}
module.exports = app;
