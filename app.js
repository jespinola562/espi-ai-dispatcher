/* ESPI AI Dispatcher front end. Plain JS, no build step. */
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = n => (n === null || n === undefined || n === '' ? '—' : '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));
const fmtD = d => (d ? new Date(d + (d.length === 10 ? 'T12:00:00' : '')).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const fmtT = d => (d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
const fmtPhone = p => { const d = String(p || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : esc(p || ''); };
const fmtHM = t => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };
const when = s => (s?.date ? fmtD(s.date) + (s.time ? ' · ' + fmtHM(s.time) + (s.timeEnd ? '–' + fmtHM(s.timeEnd) : '') : '') : '—');
const mcCell = r => (!r?.mc_number ? '—' : `MC ${esc(r.mc_number)}${r.mc_match === false ? `<div class="flag bad" title="Sunnybrook has MC ${esc(r.mc_on_file)}">≠ file: ${esc(r.mc_on_file)}</div>` : r.mc_match ? ' <span class="pill ok">✓</span>' : ''}`);
const place = s => (s ? [s.city, s.state].filter(Boolean).join(', ') || s.zip || '—' : '—');
let CONFIG = {};

async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { location.href = '/login.html'; throw new Error('Signed out'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `Request failed (${r.status})`); e.body = j; throw e; }
  return j;
}
function toast(msg, bad) { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), bad ? 7000 : 3500); }
const dlg = $('#dlg');
function openDialog(title, body, foot) { dlg.innerHTML = `<div class="dh"><div class="grow">${title}</div><button class="sm" onclick="dlg.close()">Close</button></div><div class="db">${body}</div>${foot ? `<div class="df">${foot}</div>` : ''}`; dlg.showModal(); }
const pill = (t, k) => `<span class="pill ${k || ''}">${esc(t)}</span>`;
const OUTCOME_KIND = { Transferred: 'ok', Interested: 'ok', 'Interested: call back': 'warn', 'No truck': '', 'Not interested': '', Voicemail: '', 'No answer': '', Busy: '', 'Call failed': 'bad', 'Do not call': 'bad', 'Hung up / no info': '', 'In progress': 'live' };
const outcomePill = c => (!c ? pill('Not called') : c.status !== 'ended' ? pill(c.status === 'forwarding' ? 'Transferring to you…' : 'On the phone…', 'live') : pill(c.outcome, OUTCOME_KIND[c.outcome] ?? ''));
const yn = v => (v === 'yes' ? 'Yes' : v === 'no' ? 'No' : '—');

// ---------- router ----------
const routes = { loads: viewLoads, load: viewLoad, leads: viewLeads, carriers: viewCarriers, data: viewData, settings: viewSettings, activity: viewActivity };
let current = '';
async function route() {
  if (dlg.open) dlg.close();
  const [, name = 'loads', arg] = location.hash.split('/');
  current = name;
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === (name === 'load' ? 'loads' : name)));
  $('#view').innerHTML = '<div class="empty">Loading…</div>';
  try { await (routes[name] || viewLoads)(arg && decodeURIComponent(arg)); } catch (e) { $('#view').innerHTML = `<div class="banner bad">${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', route);
(async () => {
  try { const me = await api('GET', '/api/me'); $('#me').textContent = me.user; } catch {}
  try { CONFIG = await api('GET', '/api/sync/config'); } catch {}
  route(); poll(); setInterval(poll, 5000);
})();

// ---------- live polling: availability, calls on the phone, hot leads ----------
let seenHot = null;
async function poll() {
  let live; try { live = await api('GET', '/api/live'); } catch { return; }
  const av = $('#avail');
  av.classList.toggle('on', live.agent.available);
  av.textContent = live.agent.available ? '● Taking transfers' : '○ Not taking transfers';
  $('#livecount').textContent = live.active.length ? `${live.active.length} on the phone` : '';
  const ids = new Set(live.hot.map(h => h.callId));
  if (seenHot) for (const h of live.hot) if (!seenHot.has(h.callId)) announce(h);
  seenHot = ids;
  $('#hotbar').innerHTML = live.hot.length ? `<div class="hotbar">${live.hot.slice(0, 3).map(h => `<a href="#/leads">🔥 <b>${esc(h.carrierName)}</b> · load ${esc(h.shipmentId)} · ${esc(h.outcome)}${h.response?.truck_location ? ' · truck in ' + esc(h.response.truck_location) : ''}${h.response?.truck_empty_now === 'yes' ? ' (empty now)' : ''}${h.response?.mc_number ? ' · MC ' + esc(h.response.mc_number) : ''}${h.response?.mc_match === false ? ' ⚠ MC mismatch' : ''}</a>`).join('')}${live.hot.length > 3 ? `<a href="#/leads">+${live.hot.length - 3} more</a>` : ''}</div>` : '';
  if (current === 'load' && L && (live.active.some(c => c.shipmentId === L.shipment.shipmentId) || live.running.includes(L.shipment.shipmentId))) refreshLoadQuiet();
}
function announce(h) {
  toast(`${h.carrierName} is interested in load ${h.shipmentId}${h.decision === 'TRANSFER' ? ': transferring to you now' : ': call them back'}`);
  try { const a = new AudioContext(); const o = a.createOscillator(); o.frequency.value = 880; o.connect(a.destination); o.start(); setTimeout(() => o.stop(), 250); } catch {}
  if ('Notification' in window && Notification.permission === 'granted') new Notification('Carrier interested', { body: `${h.carrierName} · load ${h.shipmentId} · ${h.response?.truck_location || ''}` });
}
async function toggleAvail() {
  const on = !$('#avail').classList.contains('on');
  await api('PUT', '/api/agent', { available: on });
  if (on && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  poll();
}

// ---------- Loads ----------
async function viewLoads() {
  const scope = sessionStorage.getItem('scope') || 'open';
  const q = sessionStorage.getItem('q') || '';
  const [list, data] = await Promise.all([api('GET', `/api/shipments?scope=${scope}&q=${encodeURIComponent(q)}`), api('GET', '/api/data')]);
  const camp = { running: pill('AI calling', 'live'), waiting: pill('Waiting for hours', 'warn'), paused: pill('Paused', 'warn'), transferred: pill('Transferred', 'ok'), done: pill('List finished'), stopped: pill('Stopped') };
  $('#view').innerHTML = `
    <div class="row"><div class="grow"><h1>Loads</h1><div class="sub">Open a load to have the AI dispatcher call carriers who have hauled for ESPI. ${data.carriers.count} carriers · ${data.shipments.count} shipments of history · updated ${fmtT(data.shipments.receivedAt)}</div></div>
      <button onclick="addLoad()">+ Add load manually</button></div>
    ${!CONFIG.vapi?.ok ? `<div class="banner warn">AI calling is not set up yet. Missing: ${esc((CONFIG.vapi?.missing || []).join(', '))}. See the README.</div>` : ''}
    ${!data.carriers.count ? `<div class="banner warn">No carrier data yet. Go to <a href="#/data">Data</a>.</div>` : ''}
    <div class="card">
      <div class="row" style="margin-bottom:12px">
        <input id="q" placeholder="Search load #, city, status…" value="${esc(q)}" style="max-width:360px">
        <select id="scope" style="width:auto"><option value="open">Open loads</option><option value="all">All shipments (incl. closed)</option></select>
        <span class="muted small grow" style="text-align:right">${list.total} shown</span>
      </div>
      ${list.rows.length ? `<table><thead><tr><th>Load #</th><th>Status</th><th>Pickup</th><th>Origin</th><th>Destination</th><th>Equip.</th><th class="num">Target</th><th>AI calls</th></tr></thead><tbody>
      ${list.rows.map(s => `<tr class="click" onclick="location.hash='#/load/${encodeURIComponent(s.shipmentId)}'">
        <td><b>${esc(s.shipmentId)}</b></td><td>${esc(s.status || '—')}</td><td>${when(s.origin)}</td><td>${esc(place(s.origin))}</td><td>${esc(place(s.destination))}</td>
        <td>${esc(s.equipment || '—')}</td><td class="num">${s.pricingOk ? usd(s.beginningBuyRate) : pill('No rate', 'bad')}</td>
        <td>${s.campaignStatus ? camp[s.campaignStatus] || pill(s.campaignStatus) : s.blocked ? pill('Blocked', 'warn') : pill('Ready', 'ok')}</td></tr>`).join('')}
      </tbody></table>` : `<div class="empty">No ${scope === 'open' ? 'open ' : ''}loads found.${scope === 'open' ? ' Switch to "All shipments" to see closed and test loads like 2386.' : ''}</div>`}
    </div>`;
  $('#scope').value = scope;
  $('#scope').onchange = e => { sessionStorage.setItem('scope', e.target.value); viewLoads(); };
  let t; $('#q').oninput = e => { clearTimeout(t); t = setTimeout(() => { sessionStorage.setItem('q', e.target.value); viewLoads().then(() => { const i = $('#q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 300); };
}
function addLoad() {
  openDialog('Add load manually', `
    <p class="small muted">Use this when a load is not in the synced Sunnybrook data yet.</p>
    <div class="grid g2">
      <label>Load #<input id="m_id"></label><label>Equipment<select id="m_eq"><option>VAN</option><option>REEFER</option><option>BOX</option><option>FLATBED</option></select></label>
      <label>Origin city<input id="m_oc"></label><label>Origin state / zip<div class="row" style="gap:6px"><input id="m_os" placeholder="CA" style="width:70px"><input id="m_oz" placeholder="Zip"></div></label>
      <label>Destination city<input id="m_dc"></label><label>Destination state / zip<div class="row" style="gap:6px"><input id="m_ds" placeholder="CA" style="width:70px"><input id="m_dz" placeholder="Zip"></div></label>
      <label>Pickup date<input id="m_pd" type="date"></label><label>Pickup time<input id="m_pt" type="time"></label>
      <label>Delivery date<input id="m_dd" type="date"></label><label>Delivery time<input id="m_dt" type="time"></label>
      <label>Target rate (beginning buy)<input id="m_br" inputmode="decimal"></label><label>Max buy rate (internal only)<input id="m_mr" inputmode="decimal"></label>
      <label>Commodity<input id="m_co"></label><label>Weight (lb)<input id="m_w" inputmode="numeric"></label>
    </div>`, `<button class="primary" onclick="saveLoad()">Add load</button>`);
}
async function saveLoad() {
  const v = id => $('#' + id).value.trim();
  try {
    const r = await api('POST', '/api/shipments', { shipmentId: v('m_id'), equipment: v('m_eq'), trailerLength: 53, originCity: v('m_oc'), originState: v('m_os'), originZip: v('m_oz'), destCity: v('m_dc'), destState: v('m_ds'), destZip: v('m_dz'), pickupDate: v('m_pd'), pickupTime: v('m_pt'), deliveryDate: v('m_dd'), deliveryTime: v('m_dt'), beginningBuyRate: v('m_br'), maxBuyRate: v('m_mr'), commodity: v('m_co'), weight: v('m_w'), status: 'Available' });
    dlg.close(); location.hash = '#/load/' + encodeURIComponent(r.shipmentId);
  } catch (e) { toast(e.message, true); }
}

// ---------- Load: call list + AI calling ----------
let L = null; let tab = 'list'; let selected = new Set();
async function viewLoad(id) {
  L = await api('GET', `/api/calllist/${encodeURIComponent(id)}`);
  tab = L.calls.length ? 'calls' : 'list';
  selected = new Set(L.rows.slice(0, 15).map(r => r.carrierId));
  renderLoad();
}
let quietBusy = false;
async function refreshLoadQuiet() {
  if (quietBusy || dlg.open) return; quietBusy = true;
  try { const id = L.shipment.shipmentId; const n = await api('GET', `/api/calllist/${encodeURIComponent(id)}`); if (current === 'load' && L?.shipment.shipmentId === id) { L = n; renderLoad(true); } } finally { quietBusy = false; }
}
const hardBlocks = () => L.guards.blocks.filter(b => !/^Target rate missing/.test(b));
function campaignBar() {
  const c = L.campaign; const g = L.guards;
  const rate = c?.targetRate ?? g.pricing.targetRate ?? '';
  const st = c?.status;
  const running = st === 'running' || st === 'waiting';
  const label = { running: 'AI is calling', waiting: 'Waiting for calling hours', paused: 'Paused', transferred: 'Stopped after a transfer', done: 'Finished the list', stopped: 'Stopped' }[st] || 'Not started';
  return `<div class="card campaign">
    <div class="row">
      <div><div class="small muted">AI calling</div><div style="font-size:17px;font-weight:700">${running ? '<span class="dot"></span>' : ''}${esc(label)}</div>
        ${c ? `<div class="small muted">${c.waves} wave${c.waves === 1 ? '' : 's'} · ${c.queue.length} still queued · started ${fmtT(c.startedAt)} by ${esc(c.startedBy)}${c.note ? ' · ' + esc(c.note) : ''}</div>` : `<div class="small muted">Calls ${CONFIG.waveSize || 3} carriers at a time, in list order. Stops when one is transferred to you.</div>`}</div>
      <div class="grow"></div>
      <label style="margin:0;width:150px">Target rate the AI quotes<input id="trate" inputmode="decimal" value="${esc(rate)}" ${running ? 'disabled' : ''}></label>
      ${running ? `<button onclick="campAction('pause')">Pause</button><button class="danger" onclick="campAction('stop')">Stop</button>`
        : `${['paused', 'transferred', 'waiting'].includes(st) && c.queue.length ? `<button onclick="campAction('resume')">Resume (${c.queue.length} left)</button>` : ''}
           <button class="primary" onclick="startCalls()" ${hardBlocks().length || !L.vapi.ok ? 'disabled' : ''}>Start AI calls (${[...selected].filter(id => L.rows.some(r => r.carrierId === id)).length} selected)</button>`}
      <button onclick="testCall()" ${!L.vapi.ok ? 'disabled' : ''} title="Ring your own phone with this load's script">Test call to my phone</button>
    </div></div>`;
}
function renderLoad(keepScroll) {
  const y = window.scrollY;
  const { shipment: s, guards: g, data } = L;
  $('#view').innerHTML = `
    <div class="small"><a href="#/loads">← Loads</a></div>
    <div class="row" style="margin:6px 0 16px"><div class="grow"><h1>Load ${esc(s.shipmentId)} · ${esc(place(s.origin))} → ${esc(place(s.destination))}</h1>
      <div class="muted">${esc(s.trailerLength ? s.trailerLength + "' " : '')}${esc(s.equipment || 'equipment ?')} · pickup ${when(s.origin)} · status: ${esc(s.status || '—')}${s.overridden?.length ? ` · ${pill('corrected: ' + s.overridden.join(', '), 'warn')}` : ''}</div></div>
      <button onclick="editLoad()">Correct fields</button></div>
    ${!L.vapi.ok ? `<div class="banner warn">AI calling is not set up. Missing: ${esc(L.vapi.missing.join(', '))}.</div>` : ''}
    ${hardBlocks().length ? `<div class="banner bad"><b>AI calling is blocked for this load.</b> You can still use "Test call to my phone".<ul>${hardBlocks().map(b => `<li>${esc(b)}</li>`).join('')}</ul></div>` : ''}
    ${!g.pricing.ok && !hardBlocks().length && !L.campaign?.targetRate ? `<div class="banner warn"><b>No beginning buy rate on this load in Sunnybrook.</b> Type the target rate the AI should quote in the box below before starting calls.</div>` : ''}
    ${!L.agent.available ? `<div class="banner warn">You are set to <b>not taking transfers</b>. Interested carriers will be told you'll call them back. Click the toggle in the top bar to take transfers.</div>` : ''}
    ${data.warnings.map(w => `<div class="banner warn">${esc(w)}</div>`).join('')}
    ${campaignBar()}
    <div class="grid g3">
      <div class="card"><h2>What the AI tells carriers</h2><dl class="kv">
        <dt>Pickup</dt><dd>${esc(place(s.origin))} · <b>${when(s.origin)}</b>${s.origin?.time ? '' : ' <span class="flag">no time on load</span>'}</dd>
        <dt>Delivery</dt><dd>${esc(place(s.destination))} · ${when(s.destination)}</dd>
        <dt>Equipment</dt><dd>${esc(s.trailerLength ? s.trailerLength + "' " : '')}${esc(s.equipment || '—')}</dd>
        <dt>Commodity / wt</dt><dd>${esc(s.commodity || '—')} · ${s.weight ? Number(s.weight).toLocaleString() + ' lb' : '—'}</dd>
        <dt>Target rate</dt><dd><b>${usd(L.campaign?.targetRate ?? g.pricing.targetRate)}</b></dd></dl>
        <p class="small muted" style="margin-bottom:0">City and state only. No addresses, shipper, receiver or customer names.</p></div>
      <div class="card"><h2>Kept from the AI</h2><dl class="kv">
        <dt>Max buy rate</dt><dd><b>${usd(s.maxBuyRate)}</b> <span class="muted small">never sent to the AI</span></dd>
        <dt>Booking</dt><dd>Never. Every interested carrier comes to you.</dd>
        <dt>Negotiating</dt><dd>Never. The AI writes down any rate they ask for.</dd></dl></div>
      <div class="card"><h2>History used</h2><dl class="kv">
        <dt>Shipments</dt><dd>${data.historyCount}<br><span class="muted small">${fmtD(data.historyFrom)} – ${fmtD(data.historyTo)}</span></dd>
        <dt>Carriers updated</dt><dd>${fmtT(data.carriersAt)}</dd></dl></div>
    </div>
    <div class="card" style="padding:0">
      <div class="tabs" style="padding:0 12px">
        ${[['list', `Call list (${L.rows.length})`], ['calls', `Calls on this load (${L.calls.length})`], ['skipped', `Not called (${L.skipped.length})`]].map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" onclick="setTab('${k}')">${l}</button>`).join('')}
      </div>
      <div id="tabbody" style="padding:6px 12px 12px"></div>
    </div>
    <p class="small muted">Who gets called: carriers with ESPI load history on this equipment, active or inactive, ranked by lane match first (same lane, then same pickup or delivery area, then same states, then other lanes) and then by loads hauled. DNU, do-not-call, risk notes, and no phone are never called. Each carrier gets at most ${CONFIG.maxPerDay || 2} AI calls a day, only during their local calling hours.</p>`;
  renderTab();
  if (keepScroll) window.scrollTo(0, y);
}
function setTab(k) { tab = k; renderLoad(true); }
function renderTab() {
  const el = $('#tabbody');
  if (tab === 'list') {
    if (!L.rows.length) { el.innerHTML = '<div class="empty">No carriers with matching ESPI load history. Check the Data page and Rules (history statuses).</div>'; return; }
    el.innerHTML = `<div class="row small" style="padding:8px 0"><a href="javascript:selAll(true)">Select all</a><a href="javascript:selAll(false)">Clear</a><a href="javascript:selTier(2)">Lane + area matches only</a><span class="muted">${selected.size} selected</span></div>
    <table><thead><tr><th></th><th>#</th><th>Carrier</th><th>History with ESPI</th><th>Phone</th><th>Flags</th><th>Their time</th><th>This load</th><th></th></tr></thead><tbody>
    ${L.rows.map(r => `<tr>
      <td><input type="checkbox" ${selected.has(r.carrierId) ? 'checked' : ''} onchange="sel('${r.carrierId}', this.checked)"></td>
      <td class="rank">${r.rank}</td>
      <td><b>${esc(r.name)}</b> ${r.active === true ? '' : pill('Inactive', 'warn')}<div class="small muted">${esc(r.mc || '')}${r.state ? ' · ' + esc(r.state) : ''}</div></td>
      <td><span class="pill tier${r.tier}">${esc(r.tierLabel)}${r.laneLoads ? ' ×' + r.laneLoads : r.areaLoads ? ' ×' + r.areaLoads : ''}</span><div class="small muted">${r.totalLoads} load${r.totalLoads === 1 ? '' : 's'} total · last ${fmtD(r.lastLoad)}</div></td>
      <td class="small">${fmtPhone(r.phone.number)}<div class="muted">${esc(r.phone.name || r.phone.type)}</div></td>
      <td style="max-width:240px"><div class="flags">${r.flags.map(f => `<span class="flag">${esc(f)}</span>`).join('') || ''}</div></td>
      <td class="small">${r.window.ok ? pill(`${r.window.hour}:00 ok`, 'ok') : pill(`${r.window.hour}:00 closed`)}</td>
      <td>${outcomePill(r.lastCall)}${r.queued ? ' ' + pill('queued') : ''}</td>
      <td><button class="sm" onclick="callOne('${r.carrierId}')" ${hardBlocks().length || !L.vapi.ok ? 'disabled' : ''}>Call now</button></td></tr>`).join('')}
    </tbody></table>`;
  } else if (tab === 'calls') {
    el.innerHTML = callsTable(L.calls, { showLoad: false });
  } else {
    el.innerHTML = `<table><thead><tr><th>Carrier</th><th class="num">Loads</th><th>Why not called</th></tr></thead><tbody>${L.skipped.map(e => `<tr><td>${esc(e.name)} <span class="muted small">#${esc(e.carrierId)}</span></td><td class="num">${e.totalLoads}</td><td>${esc(e.reason)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">None</td></tr>'}</tbody></table>`;
  }
}
function callsTable(calls, { showLoad }) {
  if (!calls.length) return '<div class="empty">No calls yet</div>';
  return `<table><thead><tr><th>When</th>${showLoad ? '<th>Load</th>' : ''}<th>Carrier</th><th>Result</th><th>MC given</th><th>Empty?</th><th>Truck at</th><th>Empty when</th><th>Make PU?</th><th class="num">Rate asked</th><th>Contact / notes</th><th></th></tr></thead><tbody>
  ${calls.map(c => { const r = c.response || {}; return `<tr>
    <td class="small" style="white-space:nowrap">${fmtT(c.createdAt)}</td>
    ${showLoad ? `<td><a href="#/load/${encodeURIComponent(c.shipmentId)}">${esc(c.shipmentId)}</a></td>` : ''}
    <td><b>${esc(c.carrierName)}</b>${c.test ? ' ' + pill('test') : ''}<div class="small muted">${fmtPhone(c.phone)}</div></td>
    <td>${outcomePill(c)}${c.error ? `<div class="small" style="color:var(--bad)">${esc(c.error)}</div>` : ''}</td>
    <td class="small">${mcCell(r)}</td>
    <td>${yn(r.truck_empty_now)}</td><td>${esc(r.truck_location || '—')}</td><td class="small">${esc(r.empty_time || '—')}</td><td>${yn(r.can_make_pickup)}</td>
    <td class="num">${r.requested_rate ? usd(r.requested_rate) : '—'}</td>
    <td class="small" style="max-width:240px">${esc(r.contact_name || '')}${r.callback_number ? ' · ' + fmtPhone(r.callback_number) : ''}${r.notes ? `<div class="muted">${esc(r.notes)}</div>` : ''}</td>
    <td>${c.status === 'ended' && !String(c.callId).startsWith('failed') ? `<button class="sm" onclick="showCall('${c.callId}')">Transcript</button>` : ''}</td></tr>`; }).join('')}</tbody></table>`;
}
function sel(id, on) { on ? selected.add(id) : selected.delete(id); renderLoad(true); }
function selAll(on) { selected = new Set(on ? L.rows.map(r => r.carrierId) : []); renderLoad(true); }
function selTier(max) { selected = new Set(L.rows.filter(r => r.tier <= max).map(r => r.carrierId)); renderLoad(true); }
async function startCalls() {
  const ids = L.rows.map(r => r.carrierId).filter(id => selected.has(id));
  if (!ids.length) return toast('Select at least one carrier', true);
  const rate = $('#trate').value;
  if (!(Number(String(rate).replace(/[$,]/g, '')) > 0)) { $('#trate').focus(); return toast('Type the target rate the AI should quote first', true); }
  if (!confirm(`Start AI calls to ${ids.length} carrier${ids.length > 1 ? 's' : ''} for load ${L.shipment.shipmentId} at a target of ${usd(rate)}?\n\nThe AI dials them in list order, ${CONFIG.waveSize || 3} at a time, and transfers interested carriers to you.`)) return;
  try { await api('POST', `/api/campaign/${L.shipment.shipmentId}/start`, { carrierIds: ids, targetRate: rate }); toast('AI calls started'); tab = 'calls'; viewLoadKeep(); } catch (e) { toast(e.message, true); }
}
async function campAction(a) { try { await api('POST', `/api/campaign/${L.shipment.shipmentId}/${a}`); viewLoadKeep(); } catch (e) { toast(e.message, true); } }
async function callOne(cid) {
  const r = L.rows.find(x => x.carrierId === cid);
  if (!confirm(`Have the AI call ${r.name} now about load ${L.shipment.shipmentId}?`)) return;
  try { await api('POST', `/api/call-one/${L.shipment.shipmentId}/${cid}`, { targetRate: $('#trate')?.value }); toast('Calling…'); tab = 'calls'; viewLoadKeep(); } catch (e) { toast(e.message, true); }
}
function testCall() {
  openDialog('Test call to your phone', `
    <p class="small muted">The AI calls you with this load's real script. Answer and act like a carrier. Say you have an empty truck to test the transfer: it will ring the transfer number. Nothing is logged against any carrier.</p>
    <label>Your phone number<input id="t_ph" placeholder="(310) 555-0100" value="${esc(localStorage.getItem('testPhone') || '')}"></label>
    <label>Pretend carrier name<input id="t_cn" value="Test Trucking"></label>
    <label>Target rate<input id="t_rt" value="${esc($('#trate')?.value || L.guards.pricing.targetRate || '')}"></label>`,
  `<button class="primary" onclick="doTest()">Call me</button>`);
}
async function doTest() {
  localStorage.setItem('testPhone', $('#t_ph').value);
  try { await api('POST', `/api/test-call/${L.shipment.shipmentId}`, { phone: $('#t_ph').value, carrierName: $('#t_cn').value, targetRate: $('#t_rt').value }); dlg.close(); toast('Calling your phone…'); tab = 'calls'; viewLoadKeep(); } catch (e) { toast(e.message, true); }
}
async function showCall(id) {
  const c = await api('GET', `/api/calls/${encodeURIComponent(id)}`);
  openDialog(`${esc(c.carrierName)} · load ${esc(c.shipmentId)} · ${esc(c.outcome)}`, `
    <div class="small muted">${fmtT(c.createdAt)} · ${fmtPhone(c.phone)} · ended: ${esc(c.endedReason || '—')}${c.cost ? ' · cost $' + Number(c.cost).toFixed(2) : ''}</div>
    ${c.recordingUrl ? `<audio controls src="${esc(c.recordingUrl)}" style="width:100%;margin:12px 0"></audio>` : ''}
    ${c.summary ? `<h3>Summary</h3><div class="small">${esc(c.summary)}</div>` : ''}
    <h3>Transcript</h3><div class="mail">${esc(c.transcript || 'No transcript received.')}</div>`);
}
async function viewLoadKeep() { const t = tab; L = await api('GET', `/api/calllist/${encodeURIComponent(L.shipment.shipmentId)}`); tab = t; renderLoad(true); }

async function editLoad() {
  const r = await api('GET', `/api/shipments/${encodeURIComponent(L.shipment.shipmentId)}`);
  const s = r.shipment, o = r.override;
  const f = (id, label, val, ph) => `<label>${label}<input id="o_${id}" value="${esc(val ?? '')}" placeholder="${esc(ph ?? '')}"></label>`;
  openDialog(`Correct fields for load ${esc(s.shipmentId)}`, `
    <p class="small muted">Use this when Sunnybrook data came in wrong or blank. ${r.missing.length ? `<b>Missing from sync:</b> ${esc(r.missing.join(', '))}` : ''}</p>
    <div class="grid g2">
      ${f('equipment', 'Equipment', o.equipment, s.equipmentRaw)}${f('status', 'Status', o.status, s.status)}
      ${f('beginningBuyRate', 'Target / beginning buy rate', o.beginningBuyRate, s.beginningBuyRate)}${f('maxBuyRate', 'Max buy rate', o.maxBuyRate, s.maxBuyRate)}
      ${f('ocity', 'Origin city', o.origin?.city, s.origin?.city)}${f('ostate', 'Origin state', o.origin?.state, s.origin?.state)}
      ${f('odate', 'Pickup date (YYYY-MM-DD)', o.origin?.date, s.origin?.date)}${f('otime', 'Pickup time (e.g. 8:00 AM)', o.origin?.time, s.origin?.time)}
      ${f('ozip', 'Origin zip', o.origin?.zip, s.origin?.zip)}
      ${f('dcity', 'Destination city', o.destination?.city, s.destination?.city)}${f('dstate', 'Destination state', o.destination?.state, s.destination?.state)}
      ${f('ddate', 'Delivery date (YYYY-MM-DD)', o.destination?.date, s.destination?.date)}${f('dtime', 'Delivery time', o.destination?.time, s.destination?.time)}
      ${f('dzip', 'Destination zip', o.destination?.zip, s.destination?.zip)}
      ${f('commodity', 'Commodity', o.commodity, s.commodity)}${f('weight', 'Weight', o.weight, s.weight)}
    </div>
    <p class="small muted">Placeholders show the synced value. Leave a box empty to keep it.</p>
    ${r.raw ? `<details><summary class="small">Raw Sunnybrook record (sensitive fields removed)</summary><pre>${esc(JSON.stringify(r.raw, null, 2))}</pre></details>` : ''}`,
  `<button class="danger" onclick="saveOverride(true)">Clear corrections</button><button class="primary" onclick="saveOverride()">Save</button>`);
}
async function saveOverride(clear) {
  const v = id => (clear ? '' : $('#o_' + id).value.trim());
  const body = clear ? {} : { equipment: v('equipment'), status: v('status'), beginningBuyRate: v('beginningBuyRate'), maxBuyRate: v('maxBuyRate'), commodity: v('commodity'), weight: v('weight'),
    origin: { city: v('ocity'), state: v('ostate'), zip: v('ozip'), date: v('odate'), time: v('otime') }, destination: { city: v('dcity'), state: v('dstate'), zip: v('dzip'), date: v('ddate'), time: v('dtime') } };
  for (const side of ['origin', 'destination']) if (body[side] && !Object.values(body[side]).some(Boolean)) delete body[side];
  try { await api('PUT', `/api/shipments/${L.shipment.shipmentId}/override`, body); dlg.close(); toast('Saved'); viewLoadKeep(); } catch (e) { toast(e.message, true); }
}

// ---------- Interested carriers ----------
const LEAD_STATUSES = ['Talked: covering it', 'Talked: no fit', 'Called back', 'Missed: need to call back', 'Not a real lead'];
async function viewLeads() {
  const days = sessionStorage.getItem('leadDays') || '7';
  const { rows } = await api('GET', `/api/leads?days=${days}`);
  const interested = rows.filter(r => r.response?.interested);
  const other = rows.filter(r => !r.response?.interested);
  $('#view').innerHTML = `<div class="row"><div class="grow"><h1>Interested carriers</h1><div class="sub">Everything the AI collected before handing carriers to you. Mark each one so nothing falls through.</div></div>
    <select id="days" style="width:auto"><option value="1">Today</option><option value="7">7 days</option><option value="30">30 days</option></select></div>
    <div class="card">${interested.length ? `<table><thead><tr><th>When</th><th>Load</th><th>Carrier</th><th>Result</th><th>MC given</th><th>Empty?</th><th>Truck at</th><th>Empty when</th><th>Make PU?</th><th class="num">Rate asked</th><th>Contact</th><th>Your follow-up</th></tr></thead><tbody>
      ${interested.map(c => { const r = c.response; return `<tr>
        <td class="small" style="white-space:nowrap">${fmtT(c.createdAt)}</td><td><a href="#/load/${encodeURIComponent(c.shipmentId)}">${esc(c.shipmentId)}</a></td>
        <td><b>${esc(c.carrierName)}</b><div class="small muted">${fmtPhone(r.callback_number || c.phone)}</div></td>
        <td>${outcomePill(c)}</td><td class="small">${mcCell(r)}</td><td>${yn(r.truck_empty_now)}</td><td>${esc(r.truck_location || '—')}</td><td class="small">${esc(r.empty_time || '—')}</td><td>${yn(r.can_make_pickup)}</td>
        <td class="num">${r.requested_rate ? usd(r.requested_rate) : '—'}</td><td class="small">${esc(r.contact_name || '')}${r.notes ? `<div class="muted">${esc(r.notes)}</div>` : ''}</td>
        <td><select onchange="setLead('${c.callId}', this.value)" style="width:auto;font-size:12.5px"><option value="">— New —</option>${LEAD_STATUSES.map(s => `<option ${c.lead?.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
          <button class="sm" onclick="showCall('${c.callId}')" style="margin-top:4px">Transcript</button></td></tr>`; }).join('')}</tbody></table>` : '<div class="empty">No interested carriers in this period.</div>'}</div>
    <h3>Other answers (not interested, no truck, wrong person)</h3>
    <div class="card">${callsTable(other, { showLoad: true })}</div>`;
  $('#days').value = days; $('#days').onchange = e => { sessionStorage.setItem('leadDays', e.target.value); viewLeads(); };
}
async function setLead(id, status) { try { await api('PUT', `/api/leads/${encodeURIComponent(id)}`, { status }); toast('Saved'); poll(); } catch (e) { toast(e.message, true); } }

// ---------- Carrier activity ----------
async function viewCarriers() {
  const { rows } = await api('GET', '/api/carrier-activity');
  $('#view').innerHTML = `<h1>Carrier activity</h1><div class="sub">How each carrier responds to AI calls, across all loads. Use it to spot who picks up, who is interested, and who never answers.</div>
    <div class="card">${rows.length ? `<table><thead><tr><th>Carrier</th><th class="num">AI calls</th><th class="num">Answered</th><th class="num">Interested</th><th class="num">Transferred</th><th class="num">Voicemail</th><th class="num">No answer</th><th>Last call</th><th>Last truck location</th><th></th></tr></thead><tbody>
    ${rows.map(a => `<tr><td><b>${esc(a.name)}</b> ${a.active === false ? pill('Inactive', 'warn') : ''} ${a.dnc ? pill('Do not call', 'bad') : ''}</td>
      <td class="num">${a.calls}</td><td class="num">${a.answered}</td><td class="num">${a.interested}</td><td class="num">${a.transferred}</td><td class="num">${a.voicemail}</td><td class="num">${a.noAnswer}</td>
      <td class="small">${fmtT(a.lastCall)}<div>${outcomePill({ status: 'ended', outcome: a.lastOutcome })}</div></td><td>${esc(a.lastLocation || '—')}</td>
      <td>${a.dnc ? `<button class="sm" onclick="undnc('${a.carrierId}')">Allow AI calls again</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No AI calls yet.</div>'}</div>`;
}
async function undnc(id) {
  if (!confirm('Only do this if the carrier told you they are OK with AI calls again. Continue?')) return;
  const s = await api('GET', '/api/settings');
  await api('PUT', '/api/settings', { dnc: s.dnc.filter(x => x !== id) }); viewCarriers();
}

// ---------- Data ----------
async function viewData() {
  const d = await api('GET', '/api/data');
  const snap = (label, s, kind) => `<div class="card"><div class="row"><h2 class="grow" style="margin:0">${label}</h2>
      ${CONFIG[kind] ? `<button class="primary" onclick="syncNow('${kind}')">Sync from Sunnybrook now</button>` : ''}
      <button onclick="uploadJson('${kind}')">Upload JSON</button></div>
    <dl class="kv" style="margin-top:12px">
      <dt>Records</dt><dd><b>${s.count}</b>${s.reportedTotal != null ? ` · API reported ${s.reportedTotal} ${s.count >= s.reportedTotal ? pill('complete', 'ok') : pill('incomplete', 'bad')}` : ''}</dd>
      <dt>Last update</dt><dd>${fmtT(s.receivedAt)} via ${esc(s.source || '—')}</dd>
      <dt>Raw items</dt><dd>${s.rawItems ?? '—'} · duplicates removed ${s.duplicates ?? 0} · unreadable ${s.invalid ?? 0}</dd>
    </dl>${(s.warnings || []).map(w => `<div class="banner warn" style="margin-top:10px">${esc(w)}</div>`).join('')}</div>`;
  $('#view').innerHTML = `<h1>Data</h1><div class="sub">What the AI dispatcher is working from. n8n pushes fresh Sunnybrook data here on a schedule.</div>
    ${!d.persistent ? '<div class="banner warn">DATA_DIR is not set, so call history is lost when the server restarts. Attach a Render disk and set DATA_DIR.</div>' : ''}
    ${snap('Carriers', d.carriers, 'carriers')}
    ${snap('Shipment history (who hauled what)', d.shipments, 'shipments')}
    <div class="card"><h2>Shipments by status</h2><table><tbody>${Object.entries(d.statusCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${v}</td></tr>`).join('') || '<tr><td class="muted">No shipments loaded</td></tr>'}</tbody></table>
      <p class="small muted">Check these names against <a href="#/settings">Rules</a>: "counts as hauled history" and "closed" must use the names Sunnybrook actually returns.</p></div>
    <div class="card"><h2>Connection</h2><dl class="kv small">
      <dt>n8n push</dt><dd>${CONFIG.ingestKey ? pill('INGEST_KEY set', 'ok') : pill('INGEST_KEY not set', 'bad')}</dd>
      <dt>AI calling (Vapi)</dt><dd>${CONFIG.vapi?.ok ? pill('ready', 'ok') : pill('missing: ' + (CONFIG.vapi?.missing || []).join(', '), 'bad')}</dd>
      <dt>Direct pull</dt><dd>${CONFIG.direct ? pill('configured', 'ok') : pill('off')} <span class="muted">(optional)</span></dd>
      <dt>Password</dt><dd>${CONFIG.passwordSet ? pill('set', 'ok') : pill('APP_PASSWORD not set: app is open', 'bad')}</dd></dl></div>`;
}
async function syncNow(kind) { toast('Syncing…'); try { const r = await api('POST', `/api/sync/${kind}`); toast(`Loaded ${r.unique} ${kind}`); viewData(); } catch (e) { toast(e.message, true); } }
function uploadJson(kind) {
  const i = document.createElement('input'); i.type = 'file'; i.accept = '.json,application/json'; i.multiple = true;
  i.onchange = async () => {
    try {
      const bodies = await Promise.all([...i.files].map(f => f.text().then(JSON.parse)));
      const r = await api('POST', `/api/ingest/${kind}`, bodies.length === 1 ? bodies[0] : bodies);
      toast(`Loaded ${r.unique} ${kind}${r.warnings?.length ? ' (with warnings)' : ''}`, !!r.warnings?.length); viewData();
    } catch (e) { toast(e.message, true); }
  };
  i.click();
}

// ---------- Rules ----------
async function viewSettings() {
  const s = await api('GET', '/api/settings');
  const ta = (k, l, help) => `<label>${l}<textarea data-l="${k}" style="min-height:70px">${esc(s[k].join('\n'))}</textarea><span class="muted small" style="font-weight:400">${help}</span></label>`;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  $('#view').innerHTML = `<h1>Rules</h1><div class="sub">How the AI dispatcher picks and calls carriers. Changes are recorded in Activity.</div>
    <div class="grid g2">
      <div class="card"><h2>Calling</h2><div class="grid g2">
        <label>AI's name<input id="s_an" value="${esc(s.agentName)}"></label>
        <label>Carriers per wave<input id="s_wave" type="number" min="1" max="10" value="${s.waveSize}"></label>
        <label>Call from (carrier local hour, 0–23)<input id="s_ws" type="number" value="${s.callWindow.start}"></label>
        <label>Call until (hour)<input id="s_we" type="number" value="${s.callWindow.end}"></label>
        <label>Max AI calls per carrier per day<input id="s_cap" type="number" min="1" value="${s.maxAiCallsPerCarrierPerDay}"></label></div>
        <div class="row" style="gap:10px;margin-bottom:10px">${days.map((d, i) => `<label class="check"><input type="checkbox" data-day="${i}" ${s.callDays.includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
        <label class="check"><input type="checkbox" id="s_stop" ${s.stopOnTransfer ? 'checked' : ''}> Stop calling a load after a carrier is transferred to me</label>
        <label class="check"><input type="checkbox" id="s_other" ${s.includeOtherLanes ? 'checked' : ''}> Include carriers who hauled other lanes for ESPI (same equipment)</label>
        <label class="check"><input type="checkbox" id="s_rv" ${s.allowReeferOnVan ? 'checked' : ''}> Allow reefer carriers on dry van loads</label></div>
      <div class="card">${ta('volumeStatuses', 'Shipment statuses that count as "hauled for ESPI"', 'One per line, matching the names on the Data page.')}
        ${ta('closedStatuses', 'Closed statuses (AI never calls for these loads)', '')}</div>
      <div class="card">${ta('riskKeywords', 'Never call if internal notes mention', 'For example double broker or FreightGuard.')}
        ${ta('selfCarrierIds', 'ESPI own carrier IDs (never called)', '')}${ta('testShipmentIds', 'Test load IDs (test calls only)', '')}</div>
      <div class="card">${ta('dnc', 'Do-not-call carrier IDs (asked the AI to stop)', 'Added automatically when a carrier asks. Remove only if they say AI calls are OK again.')}</div>
    </div>
    <button class="primary" onclick="saveSettings()">Save rules</button>`;
}
async function saveSettings() {
  const body = {};
  document.querySelectorAll('[data-l]').forEach(i => { body[i.dataset.l] = i.value; });
  Object.assign(body, { agentName: $('#s_an').value, waveSize: $('#s_wave').value, maxAiCallsPerCarrierPerDay: $('#s_cap').value, callWindow: { start: $('#s_ws').value, end: $('#s_we').value },
    callDays: [...document.querySelectorAll('[data-day]')].filter(i => i.checked).map(i => i.dataset.day).join(','), stopOnTransfer: $('#s_stop').checked, includeOtherLanes: $('#s_other').checked, allowReeferOnVan: $('#s_rv').checked });
  try { await api('PUT', '/api/settings', body); CONFIG = await api('GET', '/api/sync/config'); toast('Rules saved'); viewSettings(); } catch (e) { toast(e.message, true); }
}

// ---------- Activity ----------
async function viewActivity() {
  const a = await api('GET', '/api/audit');
  const skip = new Set(['at', 'user', 'action']);
  $('#view').innerHTML = `<h1>Activity</h1><div class="sub">Every sync, AI call, carrier answer, transfer and rule change, newest first.</div>
    <div class="card"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead><tbody>
    ${a.map(x => `<tr><td class="small" style="white-space:nowrap">${fmtT(x.at)}</td><td>${esc(x.user)}</td><td><b>${esc(x.action)}</b></td><td class="small">${Object.entries(x).filter(([k, v]) => !skip.has(k) && v !== undefined && v !== null).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(' · ')}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nothing yet</td></tr>'}
    </tbody></table></div>`;
}
