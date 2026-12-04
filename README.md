# voice_bot_gateway

The cloud side of a Raspberry Pi voice bot. The Pi records a question and sends it here.
The gateway transcribes it, hands it to the right agent and sends back a spoken answer.

```
Raspberry Pi ──audio──▶ /v1/voice ──▶ speech-to-text (OpenAI)
                                       │
                                       ▼
                               router (small model)
             ┌──────────────┬──────────┴───┬──────────────┐
          weather        cooking          web          general
        Open-Meteo   qdrant-manager   OpenAI web     qdrant-manager
                     "recipes" + web    search      "documents"
                                       │
                                       ▼
Raspberry Pi ◀──wav── text-to-speech (OpenAI)
```

## Deploy on Render

1. Push this repo. In Render choose **New → Blueprint** and pick the repo. Render reads `render.yaml`.
2. When prompted, enter `OPENAI_API_KEY` and `BOT_HOME_LOCATION` (for example `Milan`).
3. When the deploy finishes, open the service's **Environment** tab and copy `GATEWAY_API_KEY`.
   Render generated it.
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

Every `/v1` call needs the header `X-API-Key: <GATEWAY_API_KEY>`.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/health` | none | `{"status":"ok"}` (no key needed) |
| POST | `/v1/voice` | multipart: `audio` file, optional `session_id` and `language` | audio (`audio/wav`) plus the headers `X-Transcript`, `X-Answer` and `X-Agent` (percent-encoded). Add `?reply=json` for JSON with base64 audio |
| POST | `/v1/ask` | `{"text": "...", "session_id": "kitchen", "agent": null}` | `{"agent", "answer"}` |
| POST | `/v1/reset` | form `session_id` | clears that conversation |
| GET | `/v1/agents` | none | agents the router can choose |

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
