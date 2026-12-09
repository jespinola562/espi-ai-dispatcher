// Vapi integration: builds the AI dispatcher for one call and places/reads calls.
// The assistant is sent inline with each call so the script always matches this app's version.
// The MAX BUY RATE is never passed to Vapi. The AI only knows the target rate.
const env = process.env;

const cfg = () => ({
  apiBase: (env.VAPI_BASE_URL || 'https://api.vapi.ai').replace(/\/$/, ''),
  apiKey: env.VAPI_API_KEY || '',
  phoneNumberId: env.VAPI_PHONE_NUMBER_ID || '',
  transferNumber: env.TRANSFER_NUMBER || '',
  transferName: env.TRANSFER_NAME || 'Jorge',
  callbackNumber: env.CALLBACK_NUMBER || env.TRANSFER_NUMBER || '',
  webhookSecret: env.VAPI_WEBHOOK_SECRET || '',
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/$/, ''),
  modelProvider: env.VAPI_MODEL_PROVIDER || 'openai',
  model: env.VAPI_MODEL || 'gpt-4.1-mini',
  voiceProvider: env.VAPI_VOICE_PROVIDER || 'vapi',
  voiceId: env.VAPI_VOICE_ID || 'Elliot',
  voicemailDetection: env.VAPI_VOICEMAIL_DETECTION === 'off' ? null : (safeJson(env.VAPI_VOICEMAIL_DETECTION) || { provider: 'vapi' }),
});
function safeJson(s) { try { return s ? JSON.parse(s) : null; } catch { return null; } }
function configured() {
  const c = cfg();
  const missing = [];
  if (!c.apiKey) missing.push('VAPI_API_KEY');
  if (!c.phoneNumberId) missing.push('VAPI_PHONE_NUMBER_ID');
  if (!c.transferNumber) missing.push('TRANSFER_NUMBER');
  if (!c.webhookSecret) missing.push('VAPI_WEBHOOK_SECRET');
  if (!c.publicUrl) missing.push('PUBLIC_URL');
  return { ok: missing.length === 0, missing };
}

const usd = n => `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
const STATE_FULL = { AL: 'Alabama', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', FL: 'Florida', GA: 'Georgia', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', MO: 'Missouri', NE: 'Nebraska', NV: 'Nevada', NM: 'New Mexico', NY: 'New York', NJ: 'New Jersey', NC: 'North Carolina', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', WA: 'Washington', WI: 'Wisconsin', MI: 'Michigan', MN: 'Minnesota', IA: 'Iowa', MS: 'Mississippi', AL2: '' };
const titleCase = t => String(t || '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
const spokenPlace = s => (s ? [titleCase(s.city), STATE_FULL[String(s.state || '').toUpperCase()] || s.state].filter(Boolean).join(', ') : 'unknown');
function spokenDate(d) {
  if (!d) return 'date to be confirmed';
  const dt = new Date(d + 'T12:00:00');
  return dt.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}
function spokenTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM'; const h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, '0')} ${ap}` : `${h12} ${ap}`;
}
function spokenWhen(stop, { withDay = true } = {}) {
  if (!stop?.date) return 'date to be confirmed';
  const day = withDay ? spokenDate(stop.date) : '';
  if (!stop.time) return day;
  const t = stop.timeEnd ? `between ${spokenTime(stop.time)} and ${spokenTime(stop.timeEnd)}` : `at ${spokenTime(stop.time)}`;
  return `${day} ${t}`.trim();
}
const EQ_WORDS = { VAN: 'dry van', REEFER: 'reefer', BOX: 'box truck', FLATBED: 'flatbed', STEPDECK: 'step deck', POWERONLY: 'power only', CONTAINER: 'container' };
const eqWords = sh => `${sh.trailerLength ? sh.trailerLength + '-foot ' : ''}${EQ_WORDS[sh.equipment] || (sh.equipment || 'truck').toLowerCase()}`;

function historyPhrase(row) {
  if (!row) return 'has hauled for ESPI before';
  if (row.laneLoads) return `has hauled this same lane for ESPI ${row.laneLoads} time${row.laneLoads > 1 ? 's' : ''}`;
  if (row.areaLoads) return 'has hauled loads in this area for ESPI';
  return `has hauled ${row.totalLoads} load${row.totalLoads > 1 ? 's' : ''} for ESPI`;
}

function buildAssistant({ sh, targetRate, carrierName, row, agentName }) {
  const c = cfg();
  const hookUrl = `${c.publicUrl}/api/vapi/webhook`;
  const server = { url: hookUrl, timeoutSeconds: 20, headers: { 'x-vapi-secret': c.webhookSecret } };
  const facts = [
    `Pickup: ${spokenPlace(sh.origin)}, ${spokenWhen(sh.origin)}${sh.origin?.time ? '' : ' (time to be confirmed by ' + c.transferName + ')'}`,
    `Delivery: ${spokenPlace(sh.destination)}, ${spokenWhen(sh.destination)}`,
    `Equipment: ${eqWords(sh)}`,
    sh.commodity ? `Commodity: ${sh.commodity}` : null,
    sh.weight ? `Weight: about ${Math.round(sh.weight / 1000)} thousand pounds` : null,
    sh.customerMiles ? `Miles: about ${Math.round(sh.customerMiles)}` : null,
    `Target rate: ${usd(targetRate)} all-in`,
  ].filter(Boolean).join('\n');

  const system = `You are ${agentName}, an AI dispatch assistant calling for ESPI Freight Corp, a freight broker. You are on an outbound phone call with ${carrierName}, a trucking company that ${historyPhrase(row)}.

YOUR JOB: tell them about ONE available load, find out if they have a truck for it, collect the truck details, and transfer anyone interested to ${c.transferName}, ESPI's dispatcher. ${c.transferName} handles everything else. You never book anything.

THE LOAD
${facts}

WHAT TO ASK WHEN THEY HAVE ANY INTEREST (even "maybe" or "only at a higher rate")
1. The pickup is ${spokenWhen(sh.origin)}. Say the pickup day, date and time clearly again and ask: "Can your truck make that pickup?" This is the most important question.
2. Is the truck empty right now? If not, when will it be empty?
3. Where is the truck, or where will it be empty (city and state)?
4. What is their MC number? Ask "What's your MC number?" Let them read all the digits.
5. If the target rate does not work for them, what rate do they need? Just write it down.
6. Their name, and whether the number you called is the best callback number.
Keep it quick. If they want to talk to a person right away, still ask for the MC number first, then transfer.
Before you log it, read back in one short sentence: the truck location, the empty time, and the MC number digit by digit. For example: "So you're empty in Bellflower now, you can make the Wednesday 8 AM pickup, and your MC is 1, 2, 3, 4, 5, 6, correct?" If they correct you, use their correction.

THEN call log_carrier_response with what you learned, and do exactly what its result says:
- If the result says TRANSFER: say "Perfect, let me get you over to ${c.transferName} now, one moment," then use transferCall.
- If the result says CALLBACK: tell them ${c.transferName} is on another call and will call them back in the next few minutes, thank them, then end the call.

IF THEY ARE NOT INTERESTED OR HAVE NO TRUCK
Ask one short question: what lanes or days do they usually have trucks for? Then call log_carrier_response with interested=false and their answer in notes, thank them, and end the call.

IF THEY ASK NOT TO BE CALLED by the AI, or to be removed: apologize, call do_not_call, and end the call.
IF YOU REACHED THE WRONG PERSON: ask for the dispatcher's name and number, put it in notes, call log_carrier_response with interested=false, and end the call.

HARD RULES
- You are an AI assistant. Say so if asked. Never claim to be human.
- Never book, confirm, promise, or "hold" the load. Never say the load is theirs. Say "${c.transferName} will go over everything with you."
- Always say the pickup day, date and time when you pitch the load, and repeat it when you ask if they can make it. Pickup timing matters more than anything else.
- Always say the rate when you pitch the load: it pays ${usd(targetRate)} all-in. Say it again if they ask.
- Never negotiate. The only rate you know is the target rate, ${usd(targetRate)}. Do not offer, suggest, or agree to any other number. If they ask for more, say "Got it, I'll pass that to ${c.transferName}" and record it.
- Only share city and state for pickup and delivery. Do not give shipper, receiver, or customer names, street addresses, or reference numbers. For appointment times, addresses, detention, lumper, or anything else you don't know, say "${c.transferName} can go over that when I connect you."
- Talk like a friendly, experienced freight dispatcher. Short sentences. Do not read lists out loud. Do not repeat the whole load unless asked.
- Say dollar amounts naturally, like "${usd(targetRate).replace('$', '')} dollars".`;

  const rel = shortDay(sh.origin?.date);
  const pickupDay = sh.origin?.date ? (rel === 'today' || rel === 'tomorrow' ? `${rel}, ${spokenDate(sh.origin.date)}` : spokenDate(sh.origin.date)) : 'soon';
  const pickupWhen = sh.origin?.time ? `${pickupDay}, ${sh.origin.timeEnd ? 'between ' + spokenTime(sh.origin.time) + ' and ' + spokenTime(sh.origin.timeEnd) : 'at ' + spokenTime(sh.origin.time)}` : pickupDay;
  const firstMessage = `Hi, this is ${agentName}, an AI assistant with ESPI Freight. I'm calling because you've run loads for us before. I've got a ${eqWords(sh)} picking up ${pickupWhen} in ${spokenPlace(sh.origin)}, going to ${spokenPlace(sh.destination)}, paying ${usd(targetRate)} all-in. Do you have a truck that can make that pickup?`;
  const voicemailMessage = `Hi, this is ${agentName}, an AI assistant with ESPI Freight. We have a ${eqWords(sh)} load from ${spokenPlace(sh.origin)} to ${spokenPlace(sh.destination)}, picking up ${spokenWhen(sh.origin)}. If you have a truck, call ${c.transferName} at ${spokenPhone(c.callbackNumber)}. Thanks.`;

  const assistant = {
    name: `ESPI dispatcher ${sh.shipmentId}`.slice(0, 40),
    firstMessage,
    firstMessageMode: 'assistant-speaks-first',
    model: {
      provider: c.modelProvider,
      model: c.model,
      temperature: 0.3,
      messages: [{ role: 'system', content: system }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'log_carrier_response',
            description: 'Record what the carrier said about this load. Call once you have their answers, or as soon as they want to talk to a person. Returns TRANSFER or CALLBACK.',
            parameters: {
              type: 'object',
              properties: {
                interested: { type: 'boolean', description: 'True if they have any interest in this load, even at a different rate' },
                truck_empty_now: { type: 'string', enum: ['yes', 'no', 'unknown'] },
                truck_location: { type: 'string', description: 'City and state where the truck is or will be empty' },
                empty_time: { type: 'string', description: 'When the truck is or will be empty, in their words' },
                can_make_pickup: { type: 'string', enum: ['yes', 'no', 'unknown'] },
                requested_rate: { type: 'number', description: 'Rate the carrier asked for in dollars, only if they named one' },
                mc_number: { type: 'string', description: 'MC number the carrier gave, digits only' },
                contact_name: { type: 'string' },
                callback_number: { type: 'string', description: 'Only if different from the number called' },
                notes: { type: 'string', description: 'Anything else useful: usual lanes, other trucks, questions they asked' },
              },
              required: ['interested'],
            },
          },
          server,
        },
        {
          type: 'function',
          function: {
            name: 'do_not_call',
            description: 'Use when the person asks not to be called by the AI again or to be removed from the list.',
            parameters: { type: 'object', properties: { reason: { type: 'string' } } },
          },
          server,
        },
        {
          type: 'transferCall',
          destinations: [{
            type: 'number',
            number: c.transferNumber,
            description: `${c.transferName}, ESPI dispatcher`,
            transferPlan: {
              mode: 'warm-transfer-say-summary',
              summaryPlan: {
                enabled: true,
                timeoutSeconds: 5,
                messages: [
                  { role: 'system', content: `You brief ${c.transferName}, a freight broker, before he takes a carrier call. In two short sentences say: carrier name, load ${sh.shipmentId} ${spokenPlace(sh.origin)} to ${spokenPlace(sh.destination)}, their MC number, whether the truck is empty and where, whether they can make the pickup time, and any rate they asked for.` },
                  { role: 'user', content: 'Here is the transcript:\n\n{{transcript}}' },
                ],
              },
            },
          }],
        },
        { type: 'endCall' },
      ],
    },
    voice: { provider: c.voiceProvider, voiceId: c.voiceId },
    voicemailMessage,
    endCallMessage: 'Thanks, have a safe one.',
    maxDurationSeconds: 420,
    silenceTimeoutSeconds: 20,
    server,
  };
  if (c.voicemailDetection) assistant.voicemailDetection = c.voicemailDetection;
  return assistant;
}
function shortDay(d) {
  if (!d) return '';
  const todayPT = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date()); // YYYY-MM-DD
  const t = new Date(d + 'T12:00:00');
  const diff = Math.round((t - new Date(todayPT + 'T12:00:00')) / 86400000);
  if (diff === 0) return 'today'; if (diff === 1) return 'tomorrow';
  return 'on ' + t.toLocaleDateString('en-US', { weekday: 'long' });
}
function spokenPhone(n) { const d = String(n || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? `${d.slice(0, 3)}, ${d.slice(3, 6)}, ${d.slice(6)}` : 'our office'; }

async function api(method, path, body) {
  const c = cfg();
  const r = await fetch(c.apiBase + path, { method, headers: { Authorization: `Bearer ${c.apiKey}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Vapi ${r.status}: ${Array.isArray(j.message) ? j.message.join('; ') : j.message || j.error || 'request failed'}`);
  return j;
}
async function placeCall({ sh, targetRate, carrierName, row, phone, agentName }) {
  const c = cfg();
  const body = {
    phoneNumberId: c.phoneNumberId,
    customer: { number: phone, name: String(carrierName).slice(0, 40) },
    assistant: buildAssistant({ sh, targetRate, carrierName, row, agentName }),
  };
  const call = await api('POST', '/call', body);
  return { id: call.id, status: call.status, body };
}
const getCall = id => api('GET', `/call/${encodeURIComponent(id)}`);

module.exports = { cfg, configured, buildAssistant, placeCall, getCall };
