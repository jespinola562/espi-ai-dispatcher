// Calling engine: dials a load's call list in waves, tracks every call's outcome,
// decides live whether a carrier can be transferred to the dispatcher, and stops on transfer.
const store = require('./store');
const vapi = require('./vapi');
const { buildCallList, loadGuards, inCallWindow, e164 } = require('./calllist');
const { text, money } = require('./normalize');

let getShipment = () => null; // injected by server
const setShipmentGetter = fn => { getShipment = fn; };
const db = () => store.load();
const now = () => new Date().toISOString();
const ACTIVE = new Set(['queued', 'ringing', 'in-progress', 'forwarding', 'dialing', 'scheduled']);

function callList(sh, targetRate) {
  const d = db();
  return buildCallList(sh, d.carriers.records, d.shipments.records, d.settings);
}

function outcomeOf(call) {
  const r = call.endedReason || '';
  const resp = call.response;
  if (call.dnc) return 'Do not call';
  if (call.transferred || /forwarded/.test(r)) return 'Transferred';
  if (resp?.interested) return call.decision === 'CALLBACK' ? 'Interested: call back' : 'Interested';
  if (resp && !resp.interested) return resp.truck_empty_now === 'no' || /no truck/i.test(resp.notes || '') ? 'No truck' : 'Not interested';
  if (/voicemail/.test(r)) return 'Voicemail';
  if (/did-not-answer|no-answer/.test(r)) return 'No answer';
  if (/busy/.test(r)) return 'Busy';
  if (/failed|error|invalid|twilio|vonage|sip|not-found|unavailable/.test(r)) return 'Call failed';
  if (/customer-ended-call|silence-timed-out/.test(r)) return 'Hung up / no info';
  if (call.status === 'ended') return 'Ended';
  return 'In progress';
}
const HOT = new Set(['Transferred', 'Interested', 'Interested: call back']);

function callsToday(carrierId) {
  const day = now().slice(0, 10);
  return Object.values(db().calls).filter(c => c.carrierId === carrierId && !c.test && (c.createdAt || '').slice(0, 10) === day).length;
}
function activeTransfer() {
  const cutoff = Date.now() - 15 * 60 * 1000;
  return Object.values(db().calls).find(c => c.decision === 'TRANSFER' && c.status !== 'ended' && Date.parse(c.decidedAt || 0) > cutoff);
}

async function dial({ sh, targetRate, row, phone, carrierName, campaignId, test, user }) {
  const d = db();
  const rec = { callId: null, shipmentId: sh.shipmentId, carrierId: row?.carrierId || null, carrierName, phone, campaignId: campaignId || null, test: !!test, targetRate, createdAt: now(), createdBy: user, status: 'dialing', outcome: 'In progress', tierLabel: row?.tierLabel || null };
  try {
    const r = await vapi.placeCall({ sh, targetRate, carrierName, row, phone, agentName: d.settings.agentName });
    rec.callId = r.id; rec.status = r.status || 'queued';
  } catch (e) {
    rec.callId = 'failed-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    rec.status = 'ended'; rec.endedReason = 'create-failed'; rec.error = e.message; rec.outcome = 'Call failed';
  }
  d.calls[rec.callId] = rec; store.save();
  store.audit(user, test ? 'test call placed' : 'AI call placed', { shipmentId: sh.shipmentId, carrier: carrierName, phone, error: rec.error });
  return rec;
}

// ---------- campaigns ----------
function startCampaign(shipmentId, { carrierIds, targetRate, user }) {
  const d = db();
  const sh = getShipment(shipmentId);
  if (!sh) throw new Error('Load not found');
  const conf = vapi.configured(); if (!conf.ok) throw new Error(`AI calling not set up: missing ${conf.missing.join(', ')}`);
  const g = loadGuards(sh, d.settings, { targetRate });
  if (g.blocked) throw new Error(`Calling blocked: ${g.blocks.join('; ')}`);
  const list = callList(sh).callable;
  const pick = carrierIds?.length ? list.filter(r => carrierIds.includes(r.carrierId)) : list;
  if (!pick.length) throw new Error('No callable carriers selected');
  const existing = d.campaigns[shipmentId];
  if (existing && ['running', 'waiting'].includes(existing.status)) throw new Error('Calling is already running for this load');
  d.campaigns[shipmentId] = { shipmentId, status: 'running', targetRate: g.pricing.targetRate, queue: pick.map(r => r.carrierId), skippedAtDial: [], waves: 0, startedAt: now(), sinceAt: now(), startedBy: user, note: '' };
  store.save();
  store.audit(user, 'AI calling started', { shipmentId, carriers: pick.length, targetRate: g.pricing.targetRate });
  return tick();
}
function setCampaignStatus(shipmentId, status, user) {
  const c = db().campaigns[shipmentId]; if (!c) throw new Error('No calling for this load');
  if (status === 'running') {
    const conf = vapi.configured(); if (!conf.ok) throw new Error(`AI calling not set up: missing ${conf.missing.join(', ')}`);
  }
  c.status = status; c.note = status === 'running' ? '' : c.note;
  if (status === 'running') c.sinceAt = now();
  store.save();
  store.audit(user, `AI calling ${status === 'running' ? 'resumed' : status}`, { shipmentId });
  if (status === 'running') tick();
  return c;
}

let ticking = false;
async function tick() {
  if (ticking) return; ticking = true;
  try {
    const d = db();
    for (const camp of Object.values(d.campaigns)) {
      if (!['running', 'waiting'].includes(camp.status)) continue;
      const mine = Object.values(d.calls).filter(c => c.campaignId === camp.shipmentId);
      if (mine.some(c => c.status !== 'ended')) continue; // wave still in progress
      if (d.settings.stopOnTransfer && mine.some(c => c.outcome === 'Transferred' && c.createdAt >= (camp.sinceAt || camp.startedAt))) { camp.status = 'transferred'; camp.note = 'Stopped: a carrier was transferred to you. Resume if the load is still open.'; store.audit('system', 'AI calling stopped after transfer', { shipmentId: camp.shipmentId }); continue; }
      const sh = getShipment(camp.shipmentId);
      const g = sh && loadGuards(sh, d.settings, { targetRate: camp.targetRate });
      if (!sh || g.blocked) { camp.status = 'stopped'; camp.note = `Stopped: ${g ? g.blocks.join('; ') : 'load missing'}`; continue; }
      const rows = new Map(callList(sh).callable.map(r => [r.carrierId, r]));
      const wave = []; const keep = [];
      for (const id of camp.queue) {
        const row = rows.get(id);
        if (!row) { camp.skippedAtDial.push({ carrierId: id, reason: 'No longer callable (DNU / do-not-call / no phone)' }); continue; }
        if (wave.length >= d.settings.waveSize) { keep.push(id); continue; }
        if (callsToday(id) >= d.settings.maxAiCallsPerCarrierPerDay) { camp.skippedAtDial.push({ carrierId: id, name: row.name, reason: `Already got ${d.settings.maxAiCallsPerCarrierPerDay} AI calls today` }); continue; }
        if (!inCallWindow({ state: row.state }, d.settings).ok) { keep.push(id); continue; }
        wave.push(row);
      }
      camp.queue = keep;
      if (!wave.length) {
        if (keep.length) { camp.status = 'waiting'; camp.note = 'Waiting for carriers\' calling hours'; }
        else { camp.status = 'done'; camp.note = 'Everyone on the list has been called'; store.audit('system', 'AI calling finished', { shipmentId: camp.shipmentId }); }
        continue;
      }
      camp.status = 'running'; camp.note = ''; camp.waves++;
      store.save();
      await Promise.all(wave.map(row => dial({ sh, targetRate: camp.targetRate, row, phone: row.phone.number, carrierName: row.name, campaignId: camp.shipmentId, user: 'AI dispatcher' })));
    }
    store.save();
  } finally { ticking = false; }
}

// ---------- webhook handling ----------
function findCall(msg) {
  const id = msg?.call?.id;
  return id ? db().calls[id] : null;
}
function handleToolCall(msg) {
  const call = findCall(msg);
  const list = msg.toolCallList || msg.toolWithToolCallList?.map(t => t.toolCall) || [];
  const results = [];
  for (const tc of list) {
    const name = tc.function?.name || tc.name;
    let args = tc.function?.arguments ?? tc.arguments ?? {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
    let result = 'OK';
    if (!call) result = 'CALLBACK: Tell them the dispatcher will call them back shortly, then end the call.';
    else if (name === 'log_carrier_response') {
      call.response = {
        interested: args.interested === true || args.interested === 'true',
        truck_empty_now: text(args.truck_empty_now) || 'unknown', truck_location: text(args.truck_location), empty_time: text(args.empty_time),
        can_make_pickup: text(args.can_make_pickup) || 'unknown', requested_rate: money(args.requested_rate), contact_name: text(args.contact_name),
        callback_number: e164(args.callback_number) || text(args.callback_number) || '', notes: text(args.notes), at: now(),
        mc_number: String(args.mc_number ?? '').replace(/\D/g, ''),
      };
      const onFile = call.carrierId ? String(db().carriers.records.find(c => c.carrierId === call.carrierId)?.mc || '').replace(/\D/g, '') : '';
      call.response.mc_on_file = onFile || null;
      call.response.mc_match = call.response.mc_number && onFile ? call.response.mc_number === onFile : null;
      if (call.response.interested) {
        const d = db();
        const busy = activeTransfer();
        const canTransfer = d.agent.available && (!busy || busy.callId === call.callId);
        call.decision = canTransfer ? 'TRANSFER' : 'CALLBACK'; call.decidedAt = now();
        result = canTransfer ? 'TRANSFER: Tell them you are connecting them to the dispatcher now, then use transferCall.'
          : 'CALLBACK: The dispatcher is on another call. Tell them he will call them back in the next few minutes, thank them, and end the call.';
        notifyLead(call);
      } else result = 'Logged. Thank them and end the call.';
      store.audit('AI dispatcher', 'carrier response logged', { shipmentId: call.shipmentId, carrier: call.carrierName, interested: call.response.interested, location: call.response.truck_location || undefined, rate: call.response.requested_rate || undefined, mc: call.response.mc_number || undefined, mcMismatch: call.response.mc_match === false ? `gave ${call.response.mc_number}, file has ${call.response.mc_on_file}` : undefined, decision: call.decision });
    } else if (name === 'do_not_call') {
      call.dnc = true;
      const d = db();
      if (call.carrierId && !d.settings.dnc.includes(call.carrierId)) d.settings.dnc.push(call.carrierId);
      store.audit('AI dispatcher', 'carrier asked not to be called by AI', { carrier: call.carrierName, carrierId: call.carrierId, reason: text(args.reason) || undefined });
      result = 'Removed. Apologize briefly and end the call.';
    }
    results.push({ name, toolCallId: tc.id, result });
  }
  if (call) call.outcome = outcomeOf(call);
  store.save();
  return { results };
}
function handleStatus(msg) {
  const call = findCall(msg); if (!call) return;
  call.status = msg.status || call.status;
  if (msg.status === 'forwarding') { call.transferred = true; call.transferAt = now(); }
  if (msg.status === 'ended') { call.endedReason = msg.endedReason || call.endedReason; call.endedAt = call.endedAt || now(); }
  call.outcome = outcomeOf(call); store.save();
  if (msg.status === 'ended') setTimeout(tick, 1500);
}
function handleEnd(msg) {
  const call = findCall(msg); if (!call) return;
  const a = msg.artifact || {};
  Object.assign(call, {
    status: 'ended', endedReason: msg.endedReason || call.endedReason, endedAt: msg.endedAt || call.endedAt || now(), startedAt: msg.startedAt || call.startedAt,
    transcript: a.transcript || msg.transcript || call.transcript, recordingUrl: a.recordingUrl || msg.recordingUrl || call.recordingUrl,
    summary: msg.analysis?.summary || msg.summary || call.summary, cost: msg.cost ?? call.cost,
  });
  if (/forwarded/.test(call.endedReason || '')) call.transferred = true;
  call.outcome = outcomeOf(call);
  store.save();
  store.audit('AI dispatcher', 'call ended', { shipmentId: call.shipmentId, carrier: call.carrierName, outcome: call.outcome, reason: call.endedReason });
  setTimeout(tick, 1500);
}
function handleWebhook(body) {
  const msg = body?.message || {};
  if (msg.type === 'tool-calls') return handleToolCall(msg);
  if (msg.type === 'status-update') handleStatus(msg);
  else if (msg.type === 'end-of-call-report') handleEnd(msg);
  return {};
}

async function notifyLead(call) {
  const url = process.env.NOTIFY_WEBHOOK_URL; if (!url) return;
  try {
    await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'carrier-interested', decision: call.decision, shipmentId: call.shipmentId, carrier: call.carrierName, phone: call.phone, ...call.response }) });
  } catch { /* best effort */ }
}

// Safety net if a webhook is missed: ask Vapi for calls that look stuck.
async function reconcile() {
  if (!vapi.configured().ok) return;
  const d = db();
  const stale = Object.values(d.calls).filter(c => c.status !== 'ended' && c.callId && !c.callId.startsWith('failed-') && Date.now() - Date.parse(c.createdAt) > 3 * 60 * 1000);
  for (const c of stale) {
    try {
      const v = await vapi.getCall(c.callId);
      if (v.status === 'ended') handleEnd({ call: { id: c.callId }, endedReason: v.endedReason, endedAt: v.endedAt, startedAt: v.startedAt, artifact: v.artifact, cost: v.cost, analysis: v.analysis });
      else if (Date.now() - Date.parse(c.createdAt) > 20 * 60 * 1000) { c.status = 'ended'; c.endedReason = 'unknown-timeout'; c.outcome = outcomeOf(c); store.save(); }
    } catch { /* try next time */ }
  }
  await tick();
}

module.exports = { setShipmentGetter, callList, startCampaign, setCampaignStatus, tick, dial, handleWebhook, reconcile, outcomeOf, HOT };
