// Normalization of Sunnybrook TMS payloads into one canonical shape.
// Carrier fields are WHITELISTED: tax, banking, routing and account fields are never kept.

const SENSITIVE_KEY = /(tax|ssn|\bein\b|fein|bank|routing|account.?number|acct|iban|swift|password|secret|token|authorization|api.?key)/i;

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function blank(v) { return v === undefined || v === null || (typeof v === 'string' && v.trim() === ''); }
function first(...vals) { for (const v of vals) if (!blank(v)) return v; return undefined; }

// Case-insensitive recursive key search, used only as a fallback when the documented path is absent.
function findKey(obj, names, depth = 4) {
  if (!obj || depth < 0 || typeof obj !== 'object') return undefined;
  const wanted = names.map(n => n.toLowerCase());
  if (isObj(obj)) {
    for (const [k, v] of Object.entries(obj)) if (wanted.includes(k.toLowerCase()) && !blank(v) && typeof v !== 'object') return v;
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') { const r = findKey(v, names, depth - 1); if (r !== undefined) return r; }
    }
  } else if (Array.isArray(obj)) {
    for (const v of obj) { const r = findKey(v, names, depth - 1); if (r !== undefined) return r; }
  }
  return undefined;
}

function scrub(v, depth = 0) {
  if (depth > 12) return undefined;
  if (Array.isArray(v)) return v.map(x => scrub(x, depth + 1));
  if (isObj(v)) {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (SENSITIVE_KEY.test(k)) continue;
      out[k] = scrub(x, depth + 1);
    }
    return out;
  }
  return v;
}

function text(v) {
  if (blank(v)) return '';
  if (isObj(v)) return String(first(v.name, v.description, v.value, v.code, v.label) ?? '').trim();
  return String(v).trim();
}

function money(v) {
  if (blank(v)) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v).trim().toLowerCase().replace(/[$,\s]/g, '');
  let mult = 1;
  if (s.endsWith('k')) { mult = 1e3; s = s.slice(0, -1); }
  else if (s.endsWith('m')) { mult = 1e6; s = s.slice(0, -1); }
  const n = Number(s);
  return Number.isFinite(n) ? n * mult : null;
}

function num(v) {
  if (blank(v)) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function bool(v) {
  if (typeof v === 'boolean') return v;
  if (blank(v)) return null;
  const s = String(v).trim().toLowerCase();
  if (['true', 'yes', 'y', '1', 'active'].includes(s)) return true;
  if (['false', 'no', 'n', '0', 'inactive'].includes(s)) return false;
  return null;
}

function date(v) {
  if (blank(v)) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
  const d = new Date(s);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}


// Date + time of day from a Sunnybrook date/time value. Values with a timezone (Z or +hh:mm) are shown in Pacific time.
function dateTime(v) {
  if (blank(v)) return { date: null, time: null };
  const str = String(v).trim();
  if (/T\d{1,2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
    const d = new Date(str);
    if (!isNaN(d)) {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d).map(p => [p.type, p.value]));
      const hh = parts.hour === '24' ? '00' : parts.hour;
      const t = `${hh}:${parts.minute}`;
      return { date: `${parts.year}-${parts.month}-${parts.day}`, time: t === '00:00' ? null : t };
    }
  }
  const m = str.match(/[T ](\d{1,2}):(\d{2})/);
  const t = m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
  return { date: date(str), time: t === '00:00' ? null : t };
}
// "8:30 AM", "08:30", "830", "14:00" -> "HH:MM"
function timeOnly(v) {
  if (blank(v)) return null;
  const str = String(v).trim().toLowerCase();
  if (/\d{4}-\d{2}-\d{2}/.test(str)) return dateTime(str).time;
  const m = str.match(/^(\d{1,2}):?(\d{2})?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = Number(m[1]); const mi = m[2] || '00'; const ap = m[3];
  if (ap && ap.startsWith('p') && h < 12) h += 12;
  if (ap && ap.startsWith('a') && h === 12) h = 0;
  if (h > 23 || Number(mi) > 59) return null;
  return `${String(h).padStart(2, '0')}:${mi}`;
}

// ---------- Equipment ----------
const EQUIP_ALIASES = {
  VAN: ['van', 'v', 'dryvan', 'dry van', '53 van', '53ft van', "53' van", '53 dry van', "53' dry van", 'dv', 'vn'],
  REEFER: ['reefer', 'r', 'refrigerated', 'rf', 'temp controlled', 'temperature controlled', '53 reefer', "53' reefer"],
  FLATBED: ['flatbed', 'f', 'fb', 'flat'],
  STEPDECK: ['stepdeck', 'step deck', 'sd'],
  BOX: ['box', 'box truck', '26 box', "26' box", '26ft box', 'straight truck', 'straight'],
  POWERONLY: ['power only', 'po'],
  CONTAINER: ['container', 'drayage', 'chassis'],
};
function equipCode(v) {
  const s = text(v).toLowerCase().replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (s.includes('sprinter') || s.includes('cargo van')) return 'SPRINTER';
  if (s.includes('hotshot')) return 'HOTSHOT';
  if (/step|drop deck/.test(s)) return 'STEPDECK';
  for (const [code, aliases] of Object.entries(EQUIP_ALIASES)) {
    if (s === code.toLowerCase() || aliases.includes(s)) return code;
  }
  for (const [code] of Object.entries(EQUIP_ALIASES)) if (s.replace(/ /g, '').includes(code.toLowerCase())) return code;
  if (s.includes('dry')) return 'VAN';
  if (s.includes('refrig')) return 'REEFER';
  return s.toUpperCase();
}

// ---------- Carrier ----------
function normCarrier(raw) {
  if (!isObj(raw)) return null;
  const ci = isObj(raw.carrierInfo) ? raw.carrierInfo : raw;
  const id = first(ci.carrierId, raw.carrierId, raw.id);
  if (blank(id)) return null;

  const equipmentRaw = Array.isArray(raw.equipment) ? raw.equipment : Array.isArray(ci.equipment) ? ci.equipment : [];
  const equipment = equipmentRaw.map(e => (isObj(e)
    ? { type: text(first(e.equipmentType, e.type, e.name)), code: equipCode(first(e.equipmentType, e.type, e.name)), count: num(e.count) }
    : { type: text(e), code: equipCode(e), count: null })).filter(e => e.type);

  const comp = isObj(raw.compliance) ? raw.compliance : {};
  const ins = isObj(raw.carrierInsurance) ? raw.carrierInsurance : isObj(raw.insurance) ? raw.insurance : {};
  const cov = c => (isObj(c) ? { amount: money(c.coverage ?? c.amount ?? c.limit), raw: text(c.coverage ?? c.amount ?? c.limit), expires: date(c.expirationDate ?? c.expiration ?? c.expires) } : null);

  const contacts = (Array.isArray(raw.contacts) ? raw.contacts : []).filter(isObj).map(c => ({
    type: text(c.contactType),
    name: [text(c.firstName), text(c.lastName)].filter(Boolean).join(' '),
    phone: text(c.primaryPhone ?? c.phone),
    email: text(c.primaryEmail ?? c.email),
    primary: bool(c.primaryContact) === true,
  }));
  const primaryContact = contacts.find(c => c.primary && (c.email || c.phone)) || contacts.find(c => c.email) || null;

  const activeVal = bool(ci.active);
  return {
    carrierId: String(id),
    name: text(first(ci.carrierName, ci.carrierLegalName, ci.name)) || `Carrier ${id}`,
    legalName: text(ci.carrierLegalName),
    mc: text(ci.mcNumber),
    dot: text(ci.dotNumber),
    email: text(ci.carrierEmail) || primaryContact?.email || '',
    phone: text(ci.carrierPhoneNumber) || primaryContact?.phone || '',
    state: text(ci.carrierStateName),
    active: activeVal,
    dnu: bool(ci.dnu) === true,
    dnuDescription: text(ci.dnuDescription),
    archived: bool(first(ci.archived, ci.isArchived, raw.archived)) === true || /archiv/i.test(text(ci.status)),
    prohibited: bool(first(ci.prohibited, ci.isProhibited, raw.prohibited)) === true,
    internalNotes: text(ci.internalNotes),
    rateConfirmationNotes: text(ci.rateConfirmationNotes),
    equipment,
    agreementOnFile: bool(first(comp.agreementOnFile, comp.carrierAgreementOnFile)),
    safetyRating: text(comp.safetyRating),
    insurance: { cargo: cov(ins.cargo), autoLiability: cov(ins.autoLiability ?? ins.liability) },
    contacts,
    primaryContact,
    preferredLanes: Array.isArray(raw.preferredLanes) ? scrub(raw.preferredLanes) : [],
    customPreferredLaneIds: (Array.isArray(raw.customPreferredLanes) ? raw.customPreferredLanes : []).map(l => (isObj(l) ? l.id : l)).filter(x => !blank(x)),
  };
}

// ---------- Shipment ----------
function pickStop(stops, kind) {
  if (!Array.isArray(stops) || !stops.length) return null;
  const isPick = s => /pick|shipper|origin|load/i.test(text(first(s.stopType, s.type, s.stopTypeName)));
  const isDrop = s => /deliver|drop|consignee|receiver|dest|unload/i.test(text(first(s.stopType, s.type, s.stopTypeName)));
  const ordered = [...stops].filter(isObj).sort((a, b) => (num(a.stopNumber ?? a.sequence ?? a.order) ?? 0) - (num(b.stopNumber ?? b.sequence ?? b.order) ?? 0));
  if (kind === 'pick') return ordered.find(isPick) || ordered[0];
  const drops = ordered.filter(isDrop);
  return drops[drops.length - 1] || ordered[ordered.length - 1];
}
function normStop(s, kind) {
  if (!s) return null;
  const loc = isObj(s.location) ? s.location : isObj(s.address) ? s.address : isObj(s.facility) ? s.facility : s;
  const out = {
    name: text(first(s.name, s.locationName, loc.locationName, s.facilityName, loc.name, s.companyName)),
    address: text(first(loc.locationAddress1, loc.address1, loc.addressLine1, loc.street, typeof s.address === 'string' ? s.address : undefined)),
    city: text(first(loc.locationCity, loc.city, s.city)),
    state: text(first(loc.locationState, loc.locationStateName, loc.state, loc.stateCode, s.state, s.stateCode)),
    zip: text(first(loc.locationPostalCode, loc.zip, loc.zipCode, loc.postalCode, s.zip, s.zipCode, s.postalCode)),
  };
  // Sunnybrook v2: appointmentDate "YYYY-MM-DD HH:MM:SS" (local), else readyDate/shipByDate (pickup) or mustDeliverDate (delivery), plus fcfsStart/fcfsEnd times.
  const dayFallback = kind === 'drop'
    ? first(s.mustDeliverDate, s.deliveryAvailableDate, s.requestedArrivalDate, s.dropBy)
    : first(s.readyDate, s.shipByDate, s.requestedShipDate, s.pickBy);
  const startRaw = first(s.appointmentDate, s.appointmentStart, s.scheduledDate, s.earliestDate, dayFallback, s.date, s.stopDate, s.pickupDate, s.deliveryDate, s.startDate, findKey(s, ['appointmentDate', 'scheduledDate', 'earliestDate', 'stopDate']));
  const dt = dateTime(startRaw);
  out.date = dt.date;
  out.time = timeOnly(first(s.appointmentTime, s.earliestTime, s.startTime, s.time, s.pickupTime, s.deliveryTime)) || dt.time || timeOnly(s.fcfsStart);
  const endT = timeOnly(first(s.latestTime, s.endTime, s.appointmentEndTime, s.fcfsEnd)) || dateTime(first(s.appointmentEndDate, s.appointmentEnd, s.latestDate, s.endDate)).time;
  out.timeEnd = endT && endT !== out.time ? endT : null;
  out.scheduling = text(s.schedulingType) || null;
  return out;
}

function normShipment(raw) {
  if (!isObj(raw)) return null;
  const d = isObj(raw.shipmentDetails) ? raw.shipmentDetails : {};
  const req = isObj(raw.shipmentRequirements) ? raw.shipmentRequirements : {};
  const id = first(raw.shipmentId, d.shipmentId, raw.id, d.id, raw.loadNumber, d.loadNumber);
  if (blank(id)) return null;
  const F = (names, ...direct) => first(...direct, findKey(raw, names));

  const carrierObj = isObj(raw.carrier) ? raw.carrier : isObj(raw.carrierInfo) ? raw.carrierInfo : {};
  const carrierInner = isObj(carrierObj.carrierInfo) ? carrierObj.carrierInfo : carrierObj;
  const stops = Array.isArray(raw.stops) ? raw.stops : Array.isArray(d.stops) ? d.stops : [];

  const s = {
    shipmentId: String(id),
    status: text(F(['status', 'shipmentStatus', 'statusName'], d.status, raw.status, d.shipmentStatus, raw.shipmentStatus)),
    equipmentRaw: text(F(['equipmentType', 'equipment', 'trailerType'], req.equipmentType, d.equipmentType, raw.equipmentType, req.equipment, d.equipment)),
    trailerLength: num(F(['trailerLength'], req.trailerLength, d.trailerLength)),
    weight: num(F(['weight', 'totalWeight'], d.weight, d.totalWeight, raw.weight)),
    pieces: num(F(['pieces', 'totalPieces', 'pieceCount', 'quantity'], d.pieces, d.totalPieces, raw.pieces)),
    commodity: text(F(['commodity', 'commodityDescription'], d.commodity, d.description, raw.commodity)),
    customerMiles: num(F(['customerMiles', 'miles', 'totalMiles'], d.customerMiles, raw.customerMiles)),
    beginningBuyRate: money(F(['beginningBuyRate', 'beginBuyRate', 'startBuyRate'], d.beginningBuyRate, raw.beginningBuyRate)),
    maxBuyRate: money(F(['maxBuyRate', 'maximumBuyRate'], d.maxBuyRate, raw.maxBuyRate)),
    customerName: text(F(['customerName'], d.customerName, raw.customerName)),
    assignedCarrierId: blank(first(carrierInner.carrierId, raw.carrierId)) ? null : String(first(carrierInner.carrierId, raw.carrierId)),
    assignedCarrierName: text(first(carrierInner.carrierName, raw.carrierName)),
    origin: normStop(pickStop(stops, 'pick'), 'pick'),
    destination: normStop(pickStop(stops, 'drop'), 'drop'),
  };
  s.equipment = equipCode(s.equipmentRaw);
  return s;
}

// Accepts every shape we have seen from Sunnybrook / n8n: a record array, {data:[...]},
// an array of pages, n8n Aggregate output ({data:[[...],[...]]}), or {records:[...]}.
function extractRecords(body, meta = { reportedTotals: [] }) {
  const out = [];
  const walk = x => {
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (!isObj(x)) return;
    if (isObj(x.json)) { walk(x.json); return; }
    const total = num(first(x.totalCount, x.total, x.totalRecords, x.totalItems, isObj(x.pagination) ? x.pagination.total : undefined));
    if (Array.isArray(x.data)) { if (total !== null) meta.reportedTotals.push(total); walk(x.data); return; }
    if (Array.isArray(x.records)) { walk(x.records); return; }
    if (Array.isArray(x.items)) { walk(x.items); return; }
    if (Array.isArray(x.results)) { walk(x.results); return; }
    out.push(x);
  };
  walk(body);
  return { records: out, meta };
}

module.exports = { dateTime, timeOnly, normCarrier, normShipment, extractRecords, equipCode, money, date, num, text, scrub, bool };
