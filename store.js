// Small JSON-file store. On Render, point DATA_DIR at a persistent disk so approvals and logs survive deploys.
const fs = require('fs');
const path = require('path');
const { DEFAULT_SETTINGS } = require('./calllist');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'store.json');

const empty = () => ({
  carriers: { records: [], receivedAt: null },
  shipments: { records: [], raw: {}, receivedAt: null },
  manualShipments: {},
  overrides: {},
  calls: {},
  campaigns: {},
  agent: { available: true },
  leadStatus: {},
  settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
  audit: [],
});

let db = null;
function load() {
  if (db) return db;
  try {
    db = { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
    db.settings = { ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), ...db.settings };
    // v2: add Sunnybrook v2 status names (payment processing, covered, dispatched, en route...) to saved lists
    if ((db.settings.settingsVersion || 1) < 2) {
      for (const k of ['volumeStatuses', 'closedStatuses']) db.settings[k] = [...new Set([...(db.settings[k] || []), ...DEFAULT_SETTINGS[k]])];
      db.settings.settingsVersion = 2;
    }
  } catch { db = empty(); }
  return db;
}
let timer = null;
function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 200);
}
function flush() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, FILE);
}
function audit(user, action, detail = {}) {
  load().audit.unshift({ at: new Date().toISOString(), user: user || 'system', action, ...detail });
  if (db.audit.length > 3000) db.audit.length = 3000;
  save();
}
function reset() { db = empty(); flush(); }

module.exports = { load, save, flush, audit, reset, DATA_DIR };
