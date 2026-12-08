# voice_bot_gateway

The cloud side of a Raspberry Pi voice bot. The Pi records a question and sends it here.
The gateway transcribes it, hands it to the right agent and sends back a spoken answer.

```
Raspberry Pi ──audio──▶ /v1/voice ──▶ speech-to-text (OpenAI)
                                       │
                                       ▼
                                     router (small model)
             ┌──────────────┬──────────────┬───┴──────────┬──────────────┐
          weather        transit         cooking          web          general
        Open-Meteo   Zurich timetable  qdrant-manager  OpenAI web   qdrant-manager
                     + disruptions     "recipes"+web    search      "documents"
                                       │
                                       ▼
Raspberry Pi ◀──wav── text-to-speech (OpenAI)
```

## Web dashboard

`web/` is a React app, deployed by the same Blueprint as the static site `voice-bot-dashboard`.
It asks for the gateway URL and the `ADMIN_API_KEY` when it opens, and keeps them only for that browser tab.

- **Activity:** request counts, errors, answer times and OpenAI token use. Every question the bot
  received, with the agent that answered, the answer, timings, web searches, and each tool call
  with its arguments and result. It refreshes every 5 seconds.
- **Transit:** live departures from the home stop, and current disruptions and accidents.
- **Air:** PM2.5 / PM10 from the Raspberry Pi's SDS011 (6 h to 30 days), the current values with
  their European AQI band, and the Pi's status: each agent (air sensor, camera, network sentinel)
  and the data collection frequency.
- **Network:** the Pi's network sentinel. Devices on the network, their open ports and risk, the
  findings for each (risky services, known advisories such as the 2026 Tapo camera flaws), and the
  last 7 days of events: new devices, ports that opened, devices scanning the network, ARP spoofing.
  Only networks the Pi has cloud sync turned on for appear here (`sentinel-net cloud on` on the Pi).
- **Ask:** send the bot a question as text.
- **Knowledge:** the qdrant-manager collections and how many chunks each holds.
- **Settings:** choose the home tram stop from a search list, and set the home town used for weather.

The request log and dashboard setting changes are kept in memory. They reset when the gateway
restarts or redeploys, which on the free plan includes waking from sleep. Set `BOT_HOME_STOP` and
`BOT_HOME_LOCATION` in Render for values that must survive that.

Run it locally against a gateway:

```bash
cd web && npm install && VITE_GATEWAY_URL=http://localhost:8000 npm run dev
```

## Air quality chart

The Raspberry Pi in [sentinel_sensor_gear](https://github.com/marcomaggiotti/sentinel_sensor_gear)
stores one averaged SDS011 reading (PM2.5, PM10) per minute in Azure Cosmos DB. The gateway reads
them back:

- **`/air`**: a chart page (6 h, 24 h, 7 days, 30 days) with the current values, their European AQI
  band, the WHO 24-hour guidelines, a hover readout and a table view. It asks for an API key
  (`GATEWAY_API_KEY` or `ADMIN_API_KEY`) and keeps it only for that browser tab.
- **`GET /v1/air?hours=24`**: the same data as JSON, averaged to at most 360 points.

Set `COSMOS_ENDPOINT` and `COSMOS_KEY` in Render. Use the account's **read-only** key
(Azure portal → Cosmos DB account → Keys → Read-only Keys): the gateway never writes.
`AIR_DEVICE_ID` must match `SENTINEL_DEVICE_ID` on the Pi. Set `AIR_PUBLIC=true` to open the page
and the JSON to anyone with the URL. Results are cached for 30 seconds.

## Zurich public transport

The `transit` agent answers "when is the next tram?", "next 11 from Bellevue", "how do I get to
Oerlikon?" and "are there any accidents or disruptions?".

- Departures and connections come from transport.opendata.ch, which is free and needs no key.
  When no stop is named, the agent uses the home stop.
- Disruptions and accidents come from the GTFS-RT service alerts at opentransportdata.swiss, which
  needs a free key. Register there, subscribe to the service alerts, and put the key in
  `OPENTRANSPORTDATA_API_KEY`. Without a key, the agent searches the web instead (VBZ, ZVV, city police).

## Deploy on Render

1. Push this repo. In Render choose **New → Blueprint** and pick the repo. Render reads `render.yaml`.
2. When prompted, enter `OPENAI_API_KEY` and `BOT_HOME_LOCATION` (for example `Milan`).
   You can also enter `BOT_HOME_STOP` (for example `Zürich, Paradeplatz`) and
   `OPENTRANSPORTDATA_API_KEY`, or leave them empty.
3. When the deploy finishes, open the gateway's **Environment** tab and copy `GATEWAY_API_KEY` (for
   the Pi) and `ADMIN_API_KEY` (for the dashboard). Render generated both.
4. On the Pi:

```bash
pip install requests
export GATEWAY_URL=https://voice-bot-gateway.onrender.com
export GATEWAY_API_KEY=<copied value>
python3 clients/pi_client.py
```

The knowledge base is your qdrant-manager at `QDRANT_MANAGER_URL`. Ingest recipes into the
`recipes` collection and notes into `documents` (both names are configurable). If a collection
is missing or the service is down, the agents answer from their own knowledge instead.

## API

Every `/v1` call needs the header `X-API-Key: <GATEWAY_API_KEY>`. `ADMIN_API_KEY` works too.
The `/v1/admin/*` endpoints used by the dashboard accept only `ADMIN_API_KEY`.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/health` | none | `{"status":"ok"}` (no key needed) |
| POST | `/v1/voice` | multipart: `audio` file, optional `session_id` and `language` | audio (`audio/wav`) plus the headers `X-Transcript`, `X-Answer` and `X-Agent` (percent-encoded). Add `?reply=json` for JSON with base64 audio |
| POST | `/v1/ask` | `{"text": "...", "session_id": "kitchen", "agent": null}` | `{"agent", "answer"}` |
| POST | `/v1/reset` | form `session_id` | clears that conversation |
| GET | `/v1/agents` | none | agents the router can choose |
| GET | `/v1/air?hours=24` | none | PM2.5 / PM10 from Cosmos DB: `latest`, `summary`, `points` |
| GET | `/air` | none | the air quality chart page |
| GET | `/v1/admin/sentinel` | none | the Pi's status, network summaries and events (admin key) |

`session_id` keeps a short memory per device, so follow-ups like "and tomorrow?" work.

## Adding an agent

Add one `Agent(...)` in `app/agents.py` → `build_agents`. Give it a name, a one-line
description (the router reads it), instructions, and any `FunctionTool`s it needs.

## Local development

```bash
pip install -r requirements-dev.txt
pytest
OPENAI_API_KEY=sk-... uvicorn app.main:app --reload
```

All settings are environment variables. See `app/config.py` and `render.yaml`.

## Notes

- **Text-to-speech deadline:** OpenAI has announced it will shut down the Speech API models
  (`gpt-4o-mini-tts`, `tts-1`) on **2027-01-06**. Before that date, change `TTS_MODEL` to the
  replacement, or set `TTS_PROVIDER=none` and speak the answers on the Pi (for example with piper).
- **Cold starts:** free Render instances sleep after 15 idle minutes. Both this service and
  qdrant-manager can take 30 to 60 seconds to wake up. Use `plan: starter` for a bot that answers
  straight away.
