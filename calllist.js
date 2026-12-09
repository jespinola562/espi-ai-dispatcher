// Builds the AI dispatcher call list for one load: carriers who have hauled for ESPI,
// ranked by how closely their past loads match this lane. Active AND inactive carriers are included
// (inactive ones are re-set-up through Highway before booking). DNU / DNC / self / risk-note carriers are never called.
const { equipCode, text } = require('./normalize');

const DEFAULT_SETTINGS = {
  volumeStatuses: ['completed', 'delivered', 'accounting review', 'payment processing', 'invoiced', 'paid', 'billed', 'closed', 'covered', 'dispatched', 'at shipper', 'en route', 'in transit', 'loaded', 'at receiver'],
  closedStatuses: ['accounting review', 'payment processing', 'completed', 'delivered', 'invoiced', 'closed', 'cancelled', 'canceled', 'paid', 'billed', 'void', 'covered', 'dispatched', 'at shipper', 'en route', 'in transit', 'loaded', 'at receiver'],
  settingsVersion: 2,
  selfCarrierIds: ['1'],
  riskKeywords: ['double broker', 'double-broker', 'freightguard', 'freight guard', 'fraud', 'stolen', 'do not use', 'do not call'],
  testShipmentIds: ['2386'],
  allowReeferOnVan: false,
  includeOtherLanes: true,          // tier 4: hauled for ESPI on the same equipment, different lane
  waveSize: 3,
  stopOnTransfer: true,
  callWindow: { start: 8, end: 18 }, // carrier local time
  callDays: [1, 2, 3, 4, 5, 6],      // Mon–Sat
  maxAiCallsPerCarrierPerDay: 2,
  agentName: 'Alex',
  dnc: [],                           // carrierIds that asked not to be called by the AI
};

// Market areas for ESPI corridors, by zip3. Same market = "same area".
const MARKETS = [
  ['LA / Inland Empire', [[900, 918], [923, 925], [926, 928], [935, 935]]],
  ['San Diego', [[919, 921]]],
  ['Central Valley CA', [[932, 934], [936, 937], [952, 953]]],
  ['Bay Area', [[940, 951]]],
  ['Sacramento', [[956, 958]]],
  ['Salinas / Central Coast', [[939, 939], [930, 931]]],
  ['Imperial Valley', [[922, 922]]],
  ['Laredo', [[780, 780]]],
  ['Rio Grande Valley (McAllen/Pharr)', [[785, 785]]],
  ['San Antonio', [[781, 782]]],
  ['Phoenix', [[850, 853]]],
  ['Las Vegas', [[889, 891]]],
  ['Portland', [[970, 972]]],
  ['Seattle', [[980, 984]]],
];
function zip3(z) { const m = String(z || '').match(/^(\d{3})/); return m ? Number(m[1]) : null; }
function market(stop) {
  const z = zip3(stop?.zip);
  if (z !== null) for (const [name, ranges] of MARKETS) if (ranges.some(([a, b]) => z >= a && z <= b)) return name;
  return null;
}
const norm = s => text(s).toLowerCase().replace(/[^a-z]/g, '');
function sameArea(a, b) {
  if (!a || !b) return false;
  if (a.city && b.city && norm(a.city) === norm(b.city) && norm(a.state) === norm(b.state)) return true;
  const za = zip3(a.zip), zb = zip3(b.zip);
  if (za !== null && za === zb) return true;
  const ma = market(a), mb = market(b);
  return !!(ma && ma === mb);
}
const sameState = (a, b) => !!(a?.state && b?.state && norm(a.state) === norm(b.state));

// US state -> IANA timezone (majority zone).
const TZ = { AL: 'America/Chicago', AK: 'America/Anchorage', AZ: 'America/Phoenix', AR: 'America/Chicago', CA: 'America/Los_Angeles', CO: 'America/Denver', CT: 'America/New_York', DE: 'America/New_York', FL: 'America/New_York', GA: 'America/New_York', HI: 'Pacific/Honolulu', ID: 'America/Boise', IL: 'America/Chicago', IN: 'America/Indiana/Indianapolis', IA: 'America/Chicago', KS: 'America/Chicago', KY: 'America/New_York', LA: 'America/Chicago', ME: 'America/New_York', MD: 'America/New_York', MA: 'America/New_York', MI: 'America/Detroit', MN: 'America/Chicago', MS: 'America/Chicago', MO: 'America/Chicago', MT: 'America/Denver', NE: 'America/Chicago', NV: 'America/Los_Angeles', NH: 'America/New_York', NJ: 'America/New_York', NM: 'America/Denver', NY: 'America/New_York', NC: 'America/New_York', ND: 'America/Chicago', OH: 'America/New_York', OK: 'America/Chicago', OR: 'America/Los_Angeles', PA: 'America/New_York', RI: 'America/New_York', SC: 'America/New_York', SD: 'America/Chicago', TN: 'America/Chicago', TX: 'America/Chicago', UT: 'America/Denver', VT: 'America/New_York', VA: 'America/New_York', WA: 'America/Los_Angeles', WV: 'America/New_York', WI: 'America/Chicago', WY: 'America/Denver', DC: 'America/New_York' };
const STATE_NAMES = { alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', newhampshire: 'NH', newjersey: 'NJ', newmexico: 'NM', newyork: 'NY', northcarolina: 'NC', northdakota: 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', rhodeisland: 'RI', southcarolina: 'SC', southdakota: 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', westvirginia: 'WV', wisconsin: 'WI', wyoming: 'WY', districtofcolumbia: 'DC' };
function stateCode(s) { const t = text(s); if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase(); return STATE_NAMES[norm(t)] || ''; }
function tzFor(carrier) { return TZ[stateCode(carrier.state)] || 'America/Los_Angeles'; }
function localHourDay(tz, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false, weekday: 'short' }).formatToParts(now);
  const hour = Number(parts.find(p => p.type === 'hour').value) % 24;
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.find(p => p.type === 'weekday').value);
  return { hour, day };
}
function inCallWindow(carrier, settings, now = new Date()) {
  const tz = tzFor(carrier); const { hour, day } = localHourDay(tz, now);
  const ok = settings.callDays.includes(day) && hour >= settings.callWindow.start && hour < settings.callWindow.end;
  return { ok, tz, hour, day };
}

function e164(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return null;
}
function bestPhone(c) {
  const order = [...c.contacts].sort((a, b) => (/dispatch/i.test(b.type) - /dispatch/i.test(a.type)) || (b.primary - a.primary));
  for (const ct of order) { const n = e164(ct.phone); if (n) return { number: n, name: ct.name, type: ct.type || 'contact' }; }
  const n = e164(c.phone);
  return n ? { number: n, name: '', type: 'main line' } : null;
}

const TIER_LABEL = { 1: 'Hauled this lane', 2: 'Hauled from/to this area', 3: 'Hauled this state-to-state run', 4: 'Hauled for ESPI (other lanes)' };

function buildCallList(sh, carriers, history, settings) {
  const statuses = settings.volumeStatuses.map(s => s.toLowerCase());
  const byCarrier = new Map();
  for (const h of history) {
    if (!h.assignedCarrierId || h.shipmentId === sh.shipmentId) continue;
    if (!statuses.includes((h.status || '').toLowerCase())) continue;
    (byCarrier.get(h.assignedCarrierId) || byCarrier.set(h.assignedCarrierId, []).get(h.assignedCarrierId)).push(h);
  }
  const shipEq = sh.equipment;
  const eqOk = e => e === shipEq || (settings.allowReeferOnVan && shipEq === 'VAN' && e === 'REEFER');
  const callable = [], skipped = [];
  const dnc = new Set(settings.dnc.map(String));

  for (const c of carriers) {
    const loads = byCarrier.get(c.carrierId) || [];
    if (!loads.length) continue; // only carriers with ESPI load history
    const base = { carrierId: c.carrierId, name: c.name, mc: c.mc, dot: c.dot, state: c.state, active: c.active, totalLoads: loads.length };
    const skip = reason => skipped.push({ ...base, reason });
    if (settings.selfCarrierIds.map(String).includes(c.carrierId)) { skip('ESPI self-carrier record'); continue; }
    if (c.dnu) { skip(`DNU${c.dnuDescription ? ': ' + c.dnuDescription : ''}`); continue; }
    if (c.archived || c.prohibited) { skip(c.archived ? 'Archived' : 'Prohibited'); continue; }
    if (dnc.has(c.carrierId)) { skip('Asked not to be called by the AI'); continue; }
    const notes = `${c.internalNotes} ${c.dnuDescription}`.toLowerCase();
    const hits = settings.riskKeywords.filter(k => k && notes.includes(k.toLowerCase()));
    if (hits.length) { skip(`Internal notes mention: ${hits.join(', ')}`); continue; }

    const profileEq = c.equipment.map(e => e.code || equipCode(e.type));
    const histEq = loads.map(l => l.equipment).filter(Boolean);
    const eqLoads = loads.filter(l => !l.equipment || eqOk(l.equipment));
    if (!profileEq.some(eqOk) && !histEq.some(eqOk)) { skip(`No ${shipEq} on profile or in past loads`); continue; }
    const phone = bestPhone(c);
    if (!phone) { skip('No valid phone number'); continue; }

    let lane = 0, area = 0, states = 0;
    for (const l of eqLoads) {
      const o = sameArea(l.origin, sh.origin), d = sameArea(l.destination, sh.destination);
      if (o && d) lane++; else if (o || d) area++; else if (sameState(l.origin, sh.origin) && sameState(l.destination, sh.destination)) states++;
    }
    const tier = lane ? 1 : area ? 2 : states ? 3 : 4;
    if (tier === 4 && !settings.includeOtherLanes) { skip('No lane match (other-lane carriers turned off)'); continue; }
    const lastLoad = loads.map(l => l.origin?.date).filter(Boolean).sort().pop() || null;
    const flags = [];
    if (c.active !== true) flags.push('Inactive: re-set-up in Highway before booking');
    if (c.insurance?.cargo?.expires && c.insurance.cargo.expires < new Date().toISOString().slice(0, 10)) flags.push('Cargo insurance on file expired');
    if (c.agreementOnFile !== true) flags.push('No agreement on file');
    callable.push({ ...base, tier, tierLabel: TIER_LABEL[tier], laneLoads: lane, areaLoads: area, stateLoads: states, lastLoad, phone, flags, equipment: c.equipment.map(e => e.type), tz: tzFor(c) });
  }
  callable.sort((a, b) => (a.tier - b.tier) || (b.laneLoads - a.laneLoads) || (b.areaLoads - a.areaLoads) || (b.totalLoads - a.totalLoads) || String(b.lastLoad || '').localeCompare(String(a.lastLoad || '')) || a.name.localeCompare(b.name));
  callable.forEach((r, i) => { r.rank = i + 1; });
  return { callable, skipped: skipped.sort((a, b) => a.name.localeCompare(b.name)) };
}

function pricing(sh, targetRate) {
  const t = targetRate ?? sh.beginningBuyRate;
  const problems = [];
  if (!(t > 0)) problems.push('Target rate missing (no beginning buy rate on the load)');
  if (sh.maxBuyRate > 0 && t > sh.maxBuyRate) problems.push('Target rate is above the max buy rate');
  return { targetRate: t > 0 ? t : null, ok: !problems.length, problems };
}
function loadGuards(sh, settings, { targetRate } = {}) {
  const blocks = [];
  const p = pricing(sh, targetRate);
  blocks.push(...p.problems);
  if (!sh.equipment) blocks.push('Equipment type missing');
  if (settings.closedStatuses.map(s => s.toLowerCase()).includes((sh.status || '').toLowerCase())) blocks.push(`Load status is "${sh.status}" (closed/historical)`);
  if (settings.testShipmentIds.map(String).includes(String(sh.shipmentId))) blocks.push('Marked as a test load (use Test call instead)');
  if (sh.assignedCarrierId && !settings.selfCarrierIds.includes(String(sh.assignedCarrierId))) blocks.push(`Already covered by ${sh.assignedCarrierName || 'carrier ' + sh.assignedCarrierId}`);
  if (!sh.origin?.city && !sh.origin?.zip) blocks.push('Pickup location missing');
  if (!sh.destination?.city && !sh.destination?.zip) blocks.push('Delivery location missing');
  if (!sh.origin?.date) blocks.push('Pickup date missing');
  return { pricing: p, blocked: blocks.length > 0, blocks };
}

module.exports = { DEFAULT_SETTINGS, buildCallList, loadGuards, pricing, inCallWindow, e164, bestPhone, market, sameArea, tzFor, TIER_LABEL };
