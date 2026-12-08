# ESPI AI Dispatcher

An AI voice dispatcher that phones carriers who have already hauled for ESPI. On each call it:

- gives the load details and the target rate,
- asks whether the truck is empty, where it is, and when it will be empty,
- logs the answers,
- **transfers anyone interested to Jorge**, with a spoken summary first.

It never books, never negotiates, and never hears the max buy rate. Every call result is tracked, so you can see interest and no-answers per carrier over time.

It works like the lane analytics app: the app runs on Render, n8n pushes Sunnybrook data into it, and calls go through **Vapi**.

## What happens when you click "Start AI calls"

1. **Call list.** The app builds the list from Sunnybrook load history. Carriers who have hauled for ESPI on this equipment are included, **active or inactive**. Inactive carriers are flagged to re-set-up in Highway before booking. The list is ordered:
   1. Hauled **this lane** (same city, zip3, or market at both ends: LA/IE, Central Valley, Laredo, RGV…)
   2. Hauled **from or to this area**
   3. Hauled the same **state-to-state** run
   4. Hauled **other lanes** for ESPI (can be turned off on the Rules page)

   Within each group, more loads ranks higher, then the most recent load.
2. **Never called:** DNU, archived, ESPI's own record, internal notes mentioning double broker or FreightGuard, carriers who asked the AI to stop, and carriers with no valid phone. The **Not called** tab shows the reason for each.
3. **Waves.** The AI dials 3 carriers at once in list order. The next 3 are dialed only when those calls finish.
4. **On each call** the AI:
   - says it is an AI assistant with ESPI Freight,
   - gives city/state, dates, equipment, commodity, weight and the **target rate**,
   - asks: empty now? where? when empty? can make the pickup? rate if different? contact name?
5. **Interested (at any rate):** the AI logs the answers, then warm-transfers to `TRANSFER_NUMBER`. You hear a short summary first. If you're marked *not taking transfers*, or already on another transfer, the AI tells the carrier you'll call back, and the lead shows up at the top of the app.
6. **Not interested:** the AI asks which lanes or days they usually run, logs it, and hangs up. **Voicemail:** it leaves a 15-second message with `CALLBACK_NUMBER`.
7. **Stops** after a transfer, so you aren't flooded. Click **Resume** if the load is still open.

### Built-in guardrails
- **Max buy rate is never sent to the AI** (the tests check this).
- The AI never gives street addresses, shipper or receiver names, the customer, or reference numbers.
- Closed or test loads (like 2386) can't be called. Use **Test call to my phone** to try the script on them.
- Calls only go out during the carrier's local hours (8am–6pm, Mon–Sat by default). Each carrier gets at most 2 AI calls a day.
- "Don't call me" is honored immediately and permanently, until you clear it on the Carriers page.
- A webhook secret stops anyone else from writing call results into the app.

## Setup

### 1. Vapi (about 20 minutes)
1. Sign up at vapi.ai and add a payment method.
2. **Phone number:** in Vapi, go to Phone Numbers. **Import a Twilio number** (recommended) or buy one in Vapi. Warm transfer with a summary runs on Twilio telephony.
   - Register the number for caller ID (CNAM/branded calling) as *ESPI Freight*, so carriers see who's calling.
3. Copy the phone number's **ID**. This is `VAPI_PHONE_NUMBER_ID`.
4. Under API Keys, copy the **private** key. This is `VAPI_API_KEY`.

You don't build an assistant in the Vapi dashboard. The app sends the script with every call, so it always matches the load.

### 2. Render
1. Push this folder to GitHub, then in Render choose **New → Blueprint** and pick the repo.
2. Set these environment variables:
   - `APP_PASSWORD`
   - `VAPI_API_KEY`, `VAPI_PHONE_NUMBER_ID`
   - `TRANSFER_NUMBER`: your cell or RingCentral number, written like `+13105551234`
   - `CALLBACK_NUMBER` (optional)
3. `VAPI_WEBHOOK_SECRET`, `INGEST_KEY` and `SESSION_SECRET` are generated for you. Render also gives the app its public URL automatically. If you use a custom domain, set `PUBLIC_URL`.

### 3. n8n
Import `n8n/ESPI_AI_Dispatcher_Sync.json` and follow its sticky note:
- Pick your Sunnybrook credential.
- Paste the shipment-history path from *My Sub-Workflow 1*.
- Add a Header Auth credential named `x-ingest-key` with the value from `INGEST_KEY`.
- Put your Render URL in the two **Push** nodes.

Run it once, then activate it (hourly).

### 4. Check, then test on yourself
1. **Data page:** the carrier count shows **complete**, and the shipment statuses look right. Make the "counts as hauled" list on the Rules page match those names.
2. Open any load, including 2386, and click **Test call to my phone**. Answer like a carrier, say you have an empty truck in Pomona, and let it transfer. Your `TRANSFER_NUMBER` should ring with a summary.
3. Do a few test calls with a teammate playing a tough carrier. Then run a real load with 3–6 carriers you know well before using full lists.

## Daily use
- Turn **Taking transfers** on (green, top right) when you're at your desk. Turn it off and interested carriers get a callback promise instead.
- **Loads** → open the load → check the call list (uncheck anyone you don't want called) → confirm the target rate → **Start AI calls**.
- Interested carriers show in the yellow bar at the top, ring your phone (transfer), and appear on the **Interested** page. They also trigger a browser notification if you allow it. Set a follow-up on each one.
- The **Carriers** page shows who answers, who's interested and who never picks up, across all loads.

## Cost (rough)
Vapi charges about $0.05/min for the platform. The model, voice and phone line add to that, so expect roughly $0.10–0.20 per connected minute all-in. A 90-second call is about 15–30¢, and calls that go to no answer or voicemail cost less. Each call's cost is shown on its transcript.

## Before going live: calling rules
The FCC treats AI-generated voices as "artificial voice" calls under the TCPA. These need the called party's **prior express consent**, and owner-operators often give a cell phone number.

Carriers who gave ESPI their number during setup to be contacted about loads are a reasonable basis for this kind of call, but **have your attorney confirm that for your situation**. Also add a line to your carrier setup packet consenting to automated and AI calls about available loads.

The app already handles the parts it can: it says it's an AI up front, it only calls carriers with an ESPI relationship, it honors "don't call me" immediately, it only calls during business hours, and it limits how often each carrier is called.

## Environment variables
| Var | Purpose |
|---|---|
| `VAPI_API_KEY`, `VAPI_PHONE_NUMBER_ID` | Vapi account and caller number |
| `TRANSFER_NUMBER`, `TRANSFER_NAME` | Where interested carriers are transferred, and the name the AI uses |
| `CALLBACK_NUMBER` | Number left in voicemails |
| `VAPI_WEBHOOK_SECRET` | Vapi sends this back on every webhook |
| `PUBLIC_URL` | Defaults to Render's URL |
| `VAPI_MODEL_PROVIDER`, `VAPI_MODEL`, `VAPI_VOICE_PROVIDER`, `VAPI_VOICE_ID` | Model and voice. Change these if Vapi rejects the defaults or you want a different voice |
| `VAPI_VOICEMAIL_DETECTION` | JSON, or `off` |
| `NOTIFY_WEBHOOK_URL` | Optional: POSTs each interested carrier to an n8n webhook (for example, to text you) |
| `APP_PASSWORD`, `INGEST_KEY`, `DATA_DIR`, `SUNNYBROOK_*` | Same as before |

## Tests
`npm test` runs the whole flow against a **mock Vapi** (no real calls). It checks:
- call-list ranking and every skip reason
- that the max rate, addresses and customer are never sent
- waves of 3
- transfer for the first interested carrier, and a callback for a second one at the same time
- stop after transfer, then resume
- do-not-call
- outcomes for voicemail, no answer and no truck
- the per-day call cap
- the webhook secret
- that no bank or tax data is stored

## Known limits
- Vapi request fields are based on Vapi's docs as of Dec 2026. If Vapi rejects a call, its exact error shows on the call row. The usual fix is the model or voice environment variables.
- When a warm transfer isn't answered, Vapi ends the call. The carrier's answers are already logged, so it shows as a lead to call back.
- Lane matching uses city, zip3 and a market map for ESPI's corridors in `lib/calllist.js`. Add markets there as you grow.
