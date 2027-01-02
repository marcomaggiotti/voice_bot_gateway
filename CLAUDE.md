# Voice gateway: notes for Claude

What the code does not say. Setup and endpoints are in README.md.

## The parts

- **This repo**: FastAPI gateway and React dashboard (`web/`, a separate Render static site).
- **drago_bot**: the voice assistant, on its own Raspberry Pi. Turns speech into text and speaks the
  answers itself, so it uses `POST /v1/ask` (text), never `/v1/voice`. English only.
- **sentinel_sensor_gear**: the sentinel, on another Pi (SDS011 air sensor, camera, network). It must not control the LED strips: the gateway decides, Drago's strip obeys.
- **A device is never forgotten because it is silent.** On 26 December 2026 the voice assistant crashed at
  every start; the gateway had only heard of it in memory, restarted, and nobody noticed that a Pi was
  missing. So `app/tools/registry.py` keeps the list of devices and their options in Cosmos DB,
  `devices.py` turns whatever an online device should do but does not into one of its `problems`, and
  `pi_watch.py` announces both. A new way to fail must end up there, not as a sensor that quietly vanishes.
- **The options of a device have the same names everywhere:** `FEATURES` in `registry.py` and in
  `web/src/sensors.ts`, `sentinel/features.py` in sentinel_sensor_gear, and `deploy/setup_device.py` in both
  Pi repos. The set-up commands (`app/tools/device_setup.py`, for the Devices page and for `curl …/setup/<name>/<options>`
  on a Pi) must match those installers. That address needs no key: it must never look anything up or name a stored value.
- **A network alert about the user's own device stays an alert** (the user's wish): `app/tools/net_source.py` only says whose it is, never lowers
  the level or leaves it out. Names, addresses and the like do not go to the AI agents.
- **Work of an agent goes on when the user leaves the page:** `useWork` in `web/src/kept.ts` keeps the question, that it runs, and the answer.
- **The gateway never connects to a device:** it is not in the home network. `login` of a device (address, user, port; no password) is only for the
  commands that the user copies.
- **An option that the user removed is gone**, also when the device still reports it: no problem, no program, no
  strip in the list, no outage. Drago reports an LED strip that was never connected for as long as its config has it on.
- **The Pioreactor is a device like the others** (the user's decision, 27 December 2026): no page, option or readings of
  its own here, nor in the sentinel. Its activities are never controlled from here.
- **The options of a sentinel can also be changed on the Pi's own page, and the last choice counts.** Both sides keep the
  time of it (`chosen_at` in `registry.py`, `features_at` in the Pi's status and in the command). Never send a list without
  its time: it would undo what the user changed on the Pi.
- **The device kit is the one template of all dashboards** (README, "One template for all devices"). It is
  written here and copied to `sentinel/devicekit` in sentinel_sensor_gear and `dashboard/devicekit` in
  drago_bot: after `npm run kit -- <both folders>` commit all three. Never edit a copy. The kit knows no
  sensor: names, thresholds and wording belong in the device's Python. That Python half must run on 3.7
  (Drago's Pi), and the devices get no Node and no internet.
- **What a device shares leaves the home.** Pages and cards need `share=True`, and nothing that was said or
  heard, nothing about the network and no picture may get it. `app/tools/device_views.py` keeps the copies in
  documents of their own, not in the status, which is read for every look at the list.
- **The user edits the agents of the home** (Agents page). `ALERTS`, `AIR` and `WEATHER` in the code are only their originals; what the
  user changed is in Cosmos DB and wins. The keys of agents and of `SOURCES` (`app/agent_sources.py`) are stored: do not rename
  them. A source only reads, and never gives out photos, signed links or the network monitor's data.
- **A photo without a result is unknown, not "no cat"** (`app/cat.py`): only what the user processed on the PC says anything. Keep the two apart
  in every number.
- Combined tasks of the cameras: `app/tools/combinations.py`. The Pi only answers its tasks; what they mean together is decided here. "Not known" is
  never "no". The names in `See` are the same on the Pi and in `web/src/combinations.ts`, and stored: do not rename them.
- **The charts of the Cat page are the user's** (`app/charts.py`, `web/src/charts/`). The names of styles and values are stored: do not rename
  them, and add a style in both places. In every style a place without a checked photo is empty and says so; there is never a second scale.
- **The name of an alert is `29122026_1233_MOVE2`** (the user's format): local date, local time, and a code of five characters from `code_of` in
  `app/tools/alerts.py`. Names are in files that the user saved, so a code keeps its meaning. What kind of alert it is in words is a tag, never the title.
- Which movements the user should check: `app/tools/checks.py`. The user's answer is a document of its own (`alert_check`), as the Pi writes the
  document of the movement again.
- **A stored photo opens in one place**, the gallery of its camera (the user's wish): link to it with `inGallery` of `web/src/pictures.ts`,
  never to the image itself or to a pop-up. `useKept` keeps what a page would lose on the way there and back.
- **detect_image_engine_local** runs on the user's PC and stores `<alert id>.result.json` next to a photo in Azure. Its fields are
  `StoredResult` in its `detect_local/web.py`, ours `PhotoResult` in `app/tools/alert_details.py`. The gateway never writes that file, and
  the agents do not get it: it says what goes on in the home. Only the Summary page sends the descriptions to OpenAI, without the photos,
  when the user presses its button (`app/photo_summary.py`). They are not logged, also not on the Activity page.
- **The tags of the Tagging page are for a model of another project** (the user's wish, 2 January 2027). Nothing here is trained with them, and
  `secure` changes no alert unless the user asks for that. That project reads the stored files (README, "Tags for a model"): add fields, do not rename any.
  In the code, `PictureTag` and `?tag=` are why a photo was taken; what the user says about it is `photo_tags.py`, `tagging.ts` and `?tagged=`.
- **Who a person is never leaves the browser** (the user's wish: names not in Azure). Stored and sent is only `person-N`, which `photo_tags.py` enforces;
  `web/src/people.ts` has the names. Names of pets and things are stored, but not logged, in no address (a filter is a `key`), and not given to an agent.
- **No new folder at the top of the media storage:** the detection program takes each one for a camera. So `behaviours.json` is in none.
- The Tagging page uses the gallery of the Camera page, with something of its own in some places (`Extra` in `Gallery.tsx`). Only its own links
  open there; a photo anywhere else still opens with `inGallery`.
- There can be several Pis with the same sensor. Every dashboard page about a sensor therefore gets the
  device picker (README, "Adding a page for a new sensor"), and nothing in the dashboard may depend on
  `AIR_DEVICE_ID`: it is only the default for calls that name no device.
- **qdrant_manager**: recipes and notes. **Aipollo** (podcast-search): Drago's "record" uploads go
  there, with their own key, not the gateway's.

## Render

- The gateway's real address has a suffix; the plain `voice-bot-gateway.onrender.com` is not it. A
  404 on every path usually means the wrong address or that the dashboard's was meant.
- Merging to `main` deploys the code only. New variables in `render.yaml` appear after a Blueprint
  sync, or are added by hand in the Environment tab: always tell the user which ones.
- **Never change environment variables, nor `render.yaml` or anything else that sets them, unless the
  user asks.** If a feature needs one, tell the user its name and value.
- A Blueprint sync writes every fixed `value:` of `render.yaml` over the one in Render, and merging a
  change to that file can start a sync. This probably reset `AIR_DEVICE_ID`, which the user had set.
- Free plan: the instance sleeps after 15 idle minutes, and the disk and memory are wiped (activity
  log, settings changed in the dashboard). Outgoing IP addresses are shared with strangers, so a free
  API can answer 429 although we made few requests. Weather therefore falls back from Open-Meteo to
  MET Norway; the place-name lookup has no fallback.
- **Outgoing traffic is limited: 5 GB a month on the Hobby plan,** then the service costs more or is
  suspended until the next month. Incoming is free; uploads to the media storage count. So nothing large
  may pass through the gateway: clips go straight between the Pi, the media storage and the browser, over
  links that `app/media.py` signs. And nothing may poll or stream without an end: `web/src/useLive.ts`
  stops when nobody is at the page.
- `ADMIN_API_KEY` opens the dashboard; while it is unset, `GATEWAY_API_KEY` does.

## Drago

- It reads `~/.config/drago/config.json` if that exists, else the repo's `config.json`. The Pi pulls
  `main` every 5 minutes, so edits to the repo copy there can be lost.
- `record` borrows the key settings of `ask_api` unless it has its own.
- A Bluetooth speaker swallows the first moments of each sound: short beeps need silence before them.

## Outside services

- OpenAI shuts down the current text-to-speech models on 2027-01-06. Only `/v1/voice` uses them.
- Disruptions need a key for opentransportdata.swiss's **GTFS-RT Service Alerts**; one for another of
  its plans (OJP 2.0, SIRI-SX) does not work. How the key is sent was never checked with the real API.

## Working here

- Transit, weather, OpenAI, Cosmos DB and Telegram usually cannot be reached from a cloud session:
  tests use fakes, and the user makes the real check. Say so.
- Never ask for keys in the chat.
