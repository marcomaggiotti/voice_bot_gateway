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

The menu, the frame and the colours are those of the [device kit](#one-template-for-all-devices), which also draws the pages that the
Pis show at home.

Camera, Air, Temperature, Network and Microphones show one device at a time, chosen at the top of the page
among the devices that have that sensor. The choice is part of the page's address (`#camera/sentinel-pi`), and the other
pages open with it too if that device has their sensor. **All cameras** shows the live views together.

- **Overview:** the first page. What needs attention now (a device offline, a part of it that does not
  work, an air alarm, a sensor or power problem, a risky device on the network), a card with the latest state of each feature, and the last
  updates of all of them in one list. Each links to its page. **All checks** opens the list of
  everything that was checked, also what is fine, not set up or could not be checked, and the main options.
  It includes whether air readings still arrive, which an air agent that hangs cannot report itself. Knowledge has no card: asking for it
  would wake qdrant-manager on every visit.
  The Camera card shows the last movement, who or what was recognised, and whether you should check it: a person, a movement nobody
  could look at, or one at night in which nothing was recognised. *All fine* or *Intrusion* stores your answer (it only marks the
  movement: no message, no lights). The same buttons are beside the opened photo. What was recognised comes from the detection program on the
  PC if it processed the photo, and otherwise from the Pi (a sentinel of 31 December 2026 or later).
- **Devices:** the Raspberry Pis at home and the options of each. Choose one to see its status: last
  report, temperature, power, disk, memory, Wi-Fi, address, readings waiting to upload, each program,
  and what does not work, with the command that shows why. A Pi that reports is listed by itself,
  whatever `AIR_DEVICE_ID` is, and stays on the list when it goes silent. Its tabs lead to the pages about its sensors and to
  the pages that the device describes itself, such as Alerts and Agents. Below: when the devices were
  offline or a part did not work. See [Devices and their options](#devices-and-their-options).
- **Sensors:** every sensor of every device in one column. The title is its ID; then come its brand, specification, the
  device it is linked to and the data it delivers. A sensor that reports no ID asks for one. **Edit** changes ID, brand and
  model; what is left empty is again what the sensor reports. This is kept in the list of devices and only for the
  dashboard: the Pi still recognises its air sensor by the ID that this has itself. Each sensor opens its own page: how it is
  connected, set up and doing, and its specification (`web/src/specs.ts`, by the model). The options of a device lead
  there too. The pages about one kind of sensor are in the bar at the top.
- **Activity:** what Drago's radio is playing, its music style and the colours the LED strip fades
  through (with a preview). Request counts, errors, answer times and OpenAI token use. Every question
  the bot received, with the agent that answered, the answer, timings, web searches, and each tool
  call with its arguments and result. It refreshes every 5 seconds.
- **Transit:** live departures from the home stop, and current disruptions and accidents.
- **Air:** PM2.5 / PM10 from the Raspberry Pi's SDS011 (6 h to 30 days, or any range of up to
  31 days), the current values with their European AQI band, and a µg/m³ filter: the readings
  within a range (e.g. PM2.5 above 25), how many and for how long. **Table, statistics and export** under the chart: rows for each reading, 5 or 15
  minutes, an hour or a day, from one date and time to another; more columns (median, percentile, moving average, change); statistics of the
  rows that you select, or of all (such as trend, percentiles, share above the WHO value, daily rhythm); and both as CSV files. A red point marks where a line goes far above the
  rest of the period. Below: the problems of the sensor (unplugged, swapped, silent; 6 on a page). At
  the top: the Pi's status (each agent: air sensor, camera, network sentinel) and the data collection frequency. The
  [air agent](#the-alerts-agent) answers questions about the readings on the Agents page and compares them with the weather outside.
- **Agents:** the [agents of the home](#changing-and-adding-agents): change their roles, add your own and choose what each can read.
- **Temperature:** a sentinel's temperature sensor over 24 h, 7 or 30 days, with the lowest, highest
  and average value, and the humidity and air pressure if the sensor measures them.
- **Summary:** what the cameras saw in a period that you choose (24 h, 7 or 30 days, or from one date and time to another, at most 90 days):
  an AI reads all the descriptions of its photos and writes what they say together, the main moments with their photos, and what was unusual.
  Below are all the descriptions it used. Photos that your detection program has not processed have none, and are left out. The
  descriptions go to OpenAI, with their time and camera, only when you press the button; the photos do not. It looks at the newest 1500 photos at most.
- **Cat:** how often the cat moved, per day and per hour of the day, for today, 7, 30 or 90 days, with its rush hours, the average, and
  every time as a link to its photo (`app/cat.py`). It counts the movement photos in which your detection program found a `cat`:
  - A photo that you did not process there is shown as "not checked", never as "no cat". `detect-local run` does not store what it
    finds, so process the photos in the gallery of `detect-local web`.
  - The camera takes at most one movement photo in the minutes that you set on its page, so several movements close together count once.
  - When only the description mentions a cat, the photo is listed, but not counted: the text can also be "no cat".
  - **Report:** the charts on this page are yours: **Add a chart**, **Edit**, move and **Remove** (with Undo). There are 26 styles, from columns
    and lines to a clock of the 24 hours, a map of the week and pictograms of cats (`web/src/charts/catalogue.ts`). Each compares the cat or all
    movements by day, day of the week, hour, part of the day, camera, or what was in the photo; as a total or an average per day. The gateway
    keeps them, so every browser shows the same ones. They also work before any photo was checked, with all movements.
  - Below are the statistics: mean per day with its 95% interval, standard deviation, median, and a Rayleigh test of whether the times gather
    around one time of the day. **Print or save as PDF** makes a report of it, and **Data (CSV)** has every movement, for a spreadsheet.
- **Tagging:** the gallery of a camera once more, to say what is in its photos: examples for a model that knows what is normal there.
  Another program of yours learns from them ([Tags for a model](#tags-for-a-model)). Here they are only collected: no alert depends on them.
  - **Photos:** a click opens a photo, turned upright. What your detection program found is outlined: click it, in the photo or in the
    list, and type a name. **Draw a box** around what it missed, also in a photo that it did not process. Then choose what happens, from a list of your
    own ("walking past", "cat eating"), whether that is **Secure** or **Not secure**, and write a note. Each change is saved at once.
    Keys: ← → for the other photos, S and N, 1 to 9 for the list, B draws a box, T turns the photo.
  - **Many at once:** select photos, then **Secure**, **Not secure**, or what happens in them. One that you marked the other way before
    stays as it is until you ask for it. The filters are: not tagged yet, tagged, secure, not secure, or with one name. What you tag
    stays in the list until you choose the filter again.
  - **Look-alikes:** puts together what the detection program found in the photos of a period, to name a whole group; click what does not belong
    there. It compares colours, shape and place in the small photos, in your browser, and knows nobody: two cats of the same colour can be in one
    group, and the same cat by day and at night is in two. It takes the newest 1500 photos at most.
  - **What is tagged:** how many examples each name has, and at which hours it was there; what was unusual for the time of day (something that is
    in 20 photos or more, but in at most 5% of them around that hour); other names; your list of what can happen; and all tags as a file.
  - **Who somebody is stays in your browser.** The gateway and the storage only get `person-1`, `person-2`. Another browser shows "Person 1" and asks
    who it is. Write no names into the notes and into your list, as these are stored, and tell the people whom you tag.
- **Alerts:** everything that raised an alert at home, from all devices in one list: movements with their
  photo, air alarms, trouble with an air sensor, devices that were offline or partly not working, and
  what the network monitor found (medium and above), of the last 24 hours, 7 or 30 days, or from one date to another, and at a time of the day, such as 22:00 to 06:00 on each night; 8 on a page. Below it: the PM2.5 / PM10 alarm limits and the list of alarms and
  photographed peaks of the last 30 days (10 on a page). A click on one opens its photo with
  [everything known about that moment](#one-alert-in-detail). An [agent](#the-alerts-agent) reports on the period
  and answers questions; for an air alarm it asks the air agent, and that the weather agent. Below, for each camera: movement alerts on or off, how much of the picture must
  move (with how many of the last pictures reach that), the pause between alerts and the sensitivity;
  the alarm lights (whether, how long and when they flash, a 10-second test, and a warning when no LED
  strip is connected). Changes are saved as they are made.
- **Camera:** the Pi's camera, with day / night mode. Also the live view on request
  (a frame a second while the page is open).
  - **Peaks in the Air chart:** each peak of PM2.5 or PM10 from 25 µg/m³ on shows a small photo of that time, or a circle if there
    is none or no room for it. A click on it, or near it, shows the photos of that time, and a click on a photo opens it in the gallery. The
    Pi takes a photo at each peak without sending a message; *Photo of a peak from* on the Alerts page changes the limit or
    turns it off. For peaks from before the Pi had this there is only a photo if something moved at that time.
  - **Descriptions:** under each picture stands `description: available` or `description: none`. A click opens the text in place.
  - **Names:** each alert is named by its local date, time and type, such as `29122026_1233_MOVE2`, also in the files that you download.
    `PM100` is PM10, `PM025` PM2.5 and `PM010` PM1 (which the SDS011 does not measure). `MOVE1` to `MOVE3` are a small (below 5% of the picture),
    medium and large (from 20%) movement by day, `MOVE4` to `MOVE6` the same at night, `MOVE0` one of unknown size; 7 to 9 are free. `SENS1` is an
    unplugged air sensor, `SENS2` a swapped, `SENS3` a silent one, `SENS4` one with impossible and `SENS5` one with unchanging values; `DEVI1` is a
    device offline, `DEVI2` a part of it not working, `NETW0` the network. What it is in words is the tag beside the name.
  - **How much moves:** on the live view, the percentage of the picture that moves right now, the last minute of it, and the line from which there
    is an alert. The Pi measures it, about five times a second, and sends the highest with each picture; also while movement alerts are off.
    A sudden change of the light has no number.
  - **Pictures:** all in one gallery, whatever they were taken for. A tag says why: a movement, an
    air alarm (PM2.5 / PM10) or a problem of the air sensor. The last 6 show at once, the others on the
    next pages; *Pictures per page* makes it 12, 24 or 48, which this browser remembers. Filter them by tag and by date. A click opens the large view, with all that is
    known (see [One alert in detail](#one-alert-in-detail)); its arrows go through all pictures of the search. The
    clip of a movement plays there and can be downloaded.
  - **Every photo leads to the gallery:** a click on one on the Overview, Alerts, Summary or Air page opens it there, on its page
    among the others. Each picture has an address (`#camera/<device>/<alert id>`), so a bookmark or a reload finds it again. The
    browser's Back button returns to the page you came from, with its report, summary and period.
  - **Select pictures** (with Shift: all up to there), also on several pages and with several
    filters, to download them, together in a ZIP file, or to make a PDF with 2, 6 or 12 on a page
    and the date, tag and values of each. The browser makes these files, of up to 1000 pictures.
  - **All cameras:** the live views together in a grid, of all cameras or of those you choose there. A click on one opens
    it. The grid has two columns or more, also with a single camera; a free place in it adds the next one.
  - **Combined tasks**, under all cameras: give each camera something to look out for (a person, a cat, a bag, whether it is dark,
    movement, a covered view...), and choose what it means together: all at the same time, one of them, or one after the other. Each
    task can ask for a number, a part of the picture, a duration, or that something is *not* there. Twelve ideas are there to start from,
    such as *A cat at night* or *Light left on*. When it comes true, there is an alert (`..._COMB0`) with the cameras side by side in one
    photo, and if you want a Telegram message and the alarm lights. The cameras recognise things themselves, on their Pi: only one small
    picture for each change of an answer is sent, and kept in memory until an alert needs it. Needs a sentinel of 30 December 2026 or
    later. While a combination is on, its cameras report every minute, so a free Render instance does not sleep.
- **Network:** the Pi's network sentinel. Devices on the network, their open ports and risk, the
  findings for each (risky services, known advisories such as the 2026 Tapo camera flaws), and the
  last 7 days of events: new devices, ports that opened, devices scanning the network, ARP spoofing.
  A device or alert there that is one of your own (Devices page) has its name, model and options. It is recognised by its hardware address,
  or else by the IP address that it reports. **The alert stays an alert, with the same level:** a hacked device is the one that scans the
  others. The opened alert shows how to check it. If other hardware uses the address of your device, it says that instead.
  Only networks the Pi has cloud sync turned on for appear here (`sentinel-net cloud on` on the Pi).
- **Microphones:** what a device's microphones do, such as the voice assistant's. Status: the level of
  each microphone, faulty ones, beamforming, alert mode. Activity: the commands and alerts, newest
  first. Statistics over 24 h, 7 or 30 days: commands understood or not, by kind and time of day, how
  long there was sound and how loud. The device never sends sound or spoken words.
- **Ask:** send the bot a question as text.
- **Knowledge:** the qdrant-manager collections and how many chunks each holds.
- **Embeddings:** what those collections store: search the texts by meaning or by exact words, and
  see the embedding (the numbers) of each. If qdrant-manager has a `QM_API_KEY`, the gateway needs
  the same value in `QDRANT_MANAGER_API_KEY`; without it neither this page nor the assistant's
  recipe and document search works.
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

Set `COSMOS_ENDPOINT` and `COSMOS_KEY` in Render (Azure portal → Cosmos DB account → Keys).
Use the **read-write** (primary) key: the dashboard's Camera tab and alarm settings send requests
to the Pi by writing them into Cosmos DB. With the read-only key, everything else still works.
Set `AIR_PUBLIC=true` to open the page and the JSON to anyone with the URL. Results are cached for 30
seconds.

`AIR_DEVICE_ID` is the Pi (its `SENTINEL_DEVICE_ID`) that these two show unless `?device=<name>` asks
for another one, and the only one that `AIR_PUBLIC` opens. The dashboard finds the Pis by itself.

## One alert in detail

A click on an alert opens its photo in the gallery (one without a photo opens on the page). Beside it, for the time when it began:

- **In the photo:** the description, the answer to your prompt, the objects with their outlines, and the action with
  its reason. They come from `detect-local web`, the gallery of the program that looks at the photos on your own PC (repo
  `detect_image_engine_local`). For each photo that you process there, it stores `<device>/alerts/<alert id>.result.json`
  next to the photo. The gateway only reads that file, from the same storage as the photos, so both must use the same container
  (`sentinel-alerts` by default). The photo is turned as that program turned it: the outlines only fit then.
- **Inside:** PM2.5 and PM10 of the same device, with a chart from an hour before to an hour after, and the room's temperature
  if it has that sensor.
- **Weather outside:** temperature, humidity, rain, wind, air pressure and fine dust in that hour, for the home location of the
  Settings page. From the models of Open-Meteo, up to 91 days back.

## Tags for a model

What you say about a photo on the **Tagging** page is stored next to it in the media storage, for the program that trains or compares with it. That
program is another project: this one trains nothing and reads no model. `<device>/alerts/<alert id>.tags.json`, beside the `.jpg` of the same name:

```json
{
  "format": 1,
  "photo": "garden_pi/alerts/motion-20261229-123300.jpg", "camera": "garden_pi",
  "taken": "2026-12-29T12:33:00+00:00", "trigger": "movement", "mode": "day", "tagged": "2027-01-02T14:47:37+00:00",
  "things": [
    {"name": "Minou", "kind": "pet", "box": [0.41, 0.62, 0.58, 0.83], "outline": [[0.41, 0.7], [0.44, 0.62], [0.58, 0.83]], "drawn": false},
    {"name": "person-1", "kind": "person", "box": [0.6, 0.1, 0.8, 0.98], "outline": [], "drawn": true}
  ],
  "behaviours": ["cat eating"], "secure": true, "note": "", "rotate": 180
}
```

| Field | What it is |
| --- | --- |
| `things` | who and what is in the photo. `kind` is `person`, `pet` or `other`. A person is `person-1`, `person-2`…, or `person` if nobody said who |
| `box`, `outline` | left, top, right, bottom, and the points around it, as parts (0 to 1) of the photo **after** it was turned clockwise by `rotate` degrees (0, 90, 180 or 270). Without an outline that list is empty |
| `drawn` | the box was drawn by hand, as the detection program had not found it |
| `behaviours` | what happens, in the words of your list |
| `secure` | `true`: normal in front of this camera; `false`: not normal; `null`: you did not say it |
| `trigger` | why the photo was taken: `movement`, `air` (an air alarm or peak) or `sensor` (a problem of the air sensor) |
| `mode` | `day` or `night` (without colours), `null` if unknown |

- A photo without this file is not tagged, which says nothing about it. In a tagged one, something without a name can still be there.
- Each change writes the file again. It is deleted when nothing is said about the photo any more.
- `behaviours.json`, at the top of the container and not in a folder, is your list for all cameras: `{"format": 1, "changed", "behaviours": [{"name", "secure"}]}`.
  `secure` is what a photo with it is unless you said something else. A photo can have one that is not in the list any more.
- **Save all tags as a file** on the page gives those of one camera at once: `{"format": 1, "exported", "behaviours", "photos": [...], "people": {"person-1": "Anna"}}`.
  The photos are as above, but without the outlines. Who the people are is only in that file, as far as this browser knows it.

The gateway keeps a copy in Cosmos DB, to find and count the tags (`app/tools/photo_tags.py`). It does not expire, unlike the alerts themselves.

## Sentinel alerts: photos, clips and live view

When the Pi's camera sees a movement, or a PM2.5 / PM10 alarm starts, it sends the photo of that
instant (and a thumbnail) to the gateway, which stores it in the **media storage**; the alert itself is in Cosmos DB. The
dashboard's Camera page lists them and shows the photos through short-lived signed links.

1. In Render, copy the generated `SENTINEL_DEVICE_KEY` into the Pi's `/etc/sentinel/sentinel.env`
   as `GATEWAY_DEVICE_KEY`, with `GATEWAY_URL` set to this gateway's URL.
2. Set up the media storage. `MEDIA_STORAGE` picks it; several, comma-separated (e.g.
   `azure,r2`), keep a copy in each and the first one serves the dashboard.

| `MEDIA_STORAGE` | Settings | Where to get them |
|---|---|---|
| `azure` (default) | `AZURE_STORAGE_CONNECTION_STRING`, `AZURE_STORAGE_CONTAINER` (default `sentinel-alerts`, created on first use) | Azure portal → Storage accounts → Create (Standard, LRS is enough) → Security + networking → Access keys → Connection string |
| `s3` | `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (`S3_ENDPOINT` for another S3-compatible service) | AWS console → S3 → Create bucket (keep "Block all public access" on); IAM user with `s3:PutObject`, `s3:GetObject` and `s3:DeleteObject` on the bucket |
| `r2` | `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Cloudflare dashboard → R2 → Create bucket; R2 → Manage API tokens → "Object Read & Write" for that bucket |
| `local` | `MEDIA_LOCAL_DIR` | Development only: Render's disk is wiped on every deploy |

The buckets stay private: photos are only served through the gateway, clips through links that it
signs. The gateway signs its requests itself (Shared Key for Azure, Signature Version 4 for S3 and R2), so it needs no cloud
SDK. To delete old photos automatically, add a lifecycle rule on the prefix `<device name>/alerts/`
(Azure: Storage account → Lifecycle management; S3: bucket → Management → Lifecycle rules;
R2: bucket → Settings → Object lifecycle rules).

**Clips** can be 30 MB each, so they never pass through the gateway, whose traffic is limited (below).
It only signs links: with one, the Pi uploads a clip straight to the media storage; with another,
valid for up to two hours, the browser plays it from there. The storage must therefore be reachable
from the internet, which is the default. `MEDIA_STORAGE=local` takes no clips. When the Pi deletes a
clip (after 30 days, or beyond 4 GB: its `ALERTS_KEEP_DAYS` and `ALERTS_MAX_MB`), the copy in the
storage goes too; the photo stays. Clips from before the Pi had this version are only on the Pi, until
`sudo sentinel alerts clips` there uploads them.

**Live view.** The gateway cannot reach the Pi behind the home router, and a free instance must be
allowed to sleep, so the dashboard asks for it through Cosmos DB: it writes "live until <time>",
the Pi checks every 5 seconds and then sends a frame a second for as long as the Camera page stays
open. Frames are kept in memory only. Settings changed in the dashboard travel the same way.

**Traffic.** Render's Hobby plan includes 5 GB of outgoing traffic a month (as of December 2026) and
then charges for more, or suspends the service until the next month when there is no payment method
([its documentation](https://render.com/docs/outbound-bandwidth)). What the gateway receives is free;
what it sends to browsers and to the media storage counts. Roughly: the live view of one camera 120 MB
an hour, all cameras together 240 MB, however many there are (two pictures a second in all); a photo in
full size 0.2 MB. The live view therefore pauses while its page is hidden, and stops after 15 minutes
without anybody at the page.

## Devices and their options

**Add a device** on the Devices page asks for a name, how you reach the new Raspberry Pi at home (its IP address or name, the
user name and the SSH port, never the password) and what it should have. It also shows whether the gateway has what this device needs
to communicate: its address, the database and the keys. For a device that is on the list already, **Log in at home** on its page has the same fields.

The address is only for the commands that you copy, such as `ssh pi@192.168.1.50`. The gateway is on the internet and cannot
connect into your home network: every device calls the gateway, so the router needs no open port. **How to set
up…** then opens every command that sets it up. As soon as the Pi reports, its pages fill. Later, the same steps are
under **FAQ** at the end of the device's page, for example for a new SD card.

The Pi can also print these steps itself. That needs no key and nothing installed:

```bash
curl https://<your gateway>/setup/attic_pi/camera,air
```

`/setup` alone lists what a Pi can have. If the sentinel or the voice assistant already runs on the Pi and you add
the other one, put `/second` at the end. The text is made from the address alone, so it tells nobody which devices you
have. The address of Cosmos DB is left out: the installer asks for it.

Click a device to see its options. The ✕ removes one, and **Add an option** adds one:

| Option | Program | Change it later |
|---|---|---|
| Camera, air sensor, temperature sensor, network monitor | the sentinel ([sentinel_sensor_gear](https://github.com/marcomaggiotti/sentinel_sensor_gear)) | on the Devices page, or on the **Sensors** tab of the Pi's own page: the Pi starts or stops that part within seconds. Both show the same list, and the last change counts |
| Microphones, LED strip | the voice assistant ([drago_bot](https://github.com/marcomaggiotti/drago_bot)) | on the Pi. Here the options only say what it should have |

A removed option is no longer shown, checked or announced, whatever the device still reports about it. The voice assistant
goes on looking for a removed LED strip until you switch the strip off on its own Lights page.

One Pi can have both programs. The list is kept in Cosmos DB, so it survives a restart of the gateway.
A device stays on it until you remove it, which is possible once it no longer reports. Its readings and
pictures stay stored.

## One template for all devices

Every Pi has a small page of its own for the home network, and all of them look and work alike. The template is the
**device kit**, in two halves:

- `web/src/kit`, in React: the menu, the frame, the cards and the charts. This dashboard uses it too.
- `app/devicekit`, a folder that every device gets a copy of: the kit, built (about 55 KB to download, no build step on
  the Pi), and `__init__.py`, with which the device describes its pages in Python. Its text at the top lists the cards.

The kit knows nothing about sensors. A device says "a tile, 41 %, too dry", and the kit draws it. So a new sensor needs a
few lines of Python on the device, and nothing here or in the kit.

**Here, away from home.** The gateway can't reach the Pis. So each sends a copy of some of its pages every five minutes, and
they appear as tabs of the device on the Devices page. Only pages and cards marked `share=True` leave the device: buttons,
pictures and links into the home are taken out, and settings are shown as text.

**After a change in the kit**, build it and copy it to the devices. A test in each repo fails if a copy was changed by hand
or, here, if it is out of date:

```bash
cd web && npm install && npm run kit -- ../../sentinel_sensor_gear/sentinel ../../drago_bot/dashboard
```

**A new device** gets a copy of the folder `app/devicekit` next to its own program. This is a complete one:

```python
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from devicekit import asset, card, menu, page


def soil():
    moisture = 41  # read your sensor here
    badge = {"text": "Too dry", "tone": "warning"} if moisture < 45 else {"text": "Fine", "tone": "good"}
    return page([card("tiles", "Now", share=True, items=[{"label": "Moisture", "value": moisture, "unit": "%", "badge": badge}])])


PAGES = {"soil": soil}
MENU = menu("Greenhouse", [{"id": "soil", "title": "Soil", "icon": "flask", "share": True}])


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path.startswith("/api/ui"):
            described = PAGES.get(path[len("/api/ui/"):], lambda: MENU)()
            status, headers, body = 200, {"Content-Type": "application/json"}, json.dumps(described).encode()
        else:
            status, headers, body = asset(path.split("/")[-1] or "index.html", self.headers.get("If-None-Match"))
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


ThreadingHTTPServer(("", 8080), Handler).serve_forever()
```

To appear here, it sends `PUT /v1/devices/<name>/status` every minute with the header `X-API-Key`, and in the first report and
then every five minutes also its pages:
`{"health": {"ip": "192.168.1.50"}, "agents": [], "view": snapshot(MENU, lambda name: PAGES[name](), port=8080)}`
(`snapshot` is in `devicekit` too).

## When a device is offline, or a part of it does not work

**Refresh**, on the page of a device under Devices, asks it to report now: a sentinel answers within seconds, the voice
assistant reports every minute anyway. **Check the connection every** 15 seconds to 5 minutes does the same by itself
while the page is open; the browser keeps that choice. Pictures that arrive show that a Pi is on, too.

Every device reports once a minute: a sentinel through Cosmos DB, the voice assistant to the gateway
itself, from a program that also runs when the assistant does not start. The gateway watches every
device on the list, and notices what lasts for `PI_OFFLINE_MINUTES` (10):

- **Nothing arrives:** the device is offline.
- **It reports, but a part of it does not work:** the voice assistant crashes, the camera fails, the
  temperature sensor is gone. The sentinel itself sends the alerts about the air sensor, and an LED strip
  that is not connected is only shown on the dashboard.

It then records that and sends a Telegram message, and another when all is well again. For a device that
was offline, that one says whether the Pi had restarted (no power, or frozen) or kept running (only its
connection was gone). If the other devices are silent too, the first message says that your home's power
or internet may be down. The Devices page lists the last 90 days and can send a test message. "Tell me
when it is offline" turns this off for one device.

Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in Render, with the same values as on the Pi.
Without them, there is no message: the dashboard shows it.

On Render's free plan the gateway must be awake to notice: the voice assistant's reports keep it so. If
they stop at the same moment, the gateway stays awake for 15 more minutes, enough for the first
message; the one saying that a sentinel is back then waits until something wakes the gateway.

## Music colours for the LED strip

The voice assistant (drago_bot) tells the gateway what its radio plays: the station, its category
and the song title from the stream. The gateway answers with the music style and a sequence of at
least three colours. The strip shows each colour for a few seconds and fades into the next, slowly
for calm music (ambient: 8 s each, 6 s fades) and fast for dance and metal (about 1.5 s each).

| Style | Colours, in order |
|---|---|
| Jazz | midnight blue, amber, wine |
| Blues | deep blue, indigo, steel teal |
| Soul, funk & R&B | purple, magenta, gold |
| Rock | red, orange, spotlight |
| Metal & punk | blood red, ultraviolet, white |
| Pop | pink, aqua, yellow, violet |
| Indie & alternative | coral, teal, mustard, lavender |
| Electronic & dance | electric blue, magenta, cyan, violet |
| 80s & synth-pop | hot pink, purple, cyan, sunset orange |
| Hip-hop & rap | gold, purple, red |
| Reggae | red, gold, green |
| Latin | red, orange, magenta, yellow |
| Classical & opera | warm white, gold, crimson |
| Ambient & chill | teal, soft blue, lavender |
| Folk, country & acoustic | amber, leaf green, honey |
| Christmas | red, green, gold, warm white |
| News & talk | warm white, pale blue, peach |
| Anything else | blue, purple, teal |

How the style is found, in this order:

1. the station's **category** in Drago's Radio tab, when it names a style (`jazz`, `news`, `80s`, `classical`, ...)
2. words in the **station's name** ("Radio Swiss Jazz", "groove salad")
3. a **Christmas song** title ("Last Christmas")
4. the **AI model** (`ROUTER_MODEL`), from the artist and song: one small request per new song,
   remembered afterwards. `MUSIC_AI=false` turns this off; those songs then get the last row's colours.

So a station with a category always gets that style's colours, and a station that plays everything
gets colours for each song. `GET /v1/music/styles` lists the words each style is recognised by.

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

## Alarm lights: white and red on a movement

When the Pi's camera sees a movement, LED strips that check in with the gateway flash white and
red, half a second each, at full brightness, for the "Flash for" time (3 minutes by
default; a new movement keeps them going).

```
Pi camera: movement --photo upload--> gateway (decides) <--GET /v1/lights (long polling)-- Drago --Bluetooth--> LED strip
```

The gateway cannot reach Drago behind the home router, so Drago keeps a request open: the
gateway answers it as soon as the alarm starts, and otherwise after 25 seconds, when Drago asks
again. The strip starts flashing within a few seconds of the movement.

**The Pi has no access to the lights.** It only uploads the movement's photo, with the time and
day / night mode. The gateway decides, with settings it keeps itself (Cosmos DB document
`<AIR_DEVICE_ID>-lights`, not sent to any Pi). `SENTINEL_DEVICE_KEY` cannot command, stop or read the
lights. A movement reported more than 2 minutes late does not start the alarm.

1. The Pi needs `GATEWAY_URL` and `GATEWAY_DEVICE_KEY`, as for the photos. Nothing else.
2. Drago (repo drago_bot) checks in with the gateway address and key it uses for questions.
   `"alarm_lights": false` in its `gateway` settings turns this off.
3. The dashboard's Camera tab shows whether the alarm runs, and which strips checked in; **Test
   for 10 s** and **Stop** work from there.

The Camera tab's settings decide: "Flash the LED strips on a movement", "Flash for" and
"Only at night". "Lights off" on Drago (by voice or in its Lights tab) stops the alarm on that
strip until the next movement.

**Render free plan:** Drago's open request counts as traffic, so the gateway no longer sleeps.
A service that never sleeps uses about 744 of the 750 free instance hours a month that a Render
workspace gets, so another free web service in the same workspace would run out of hours before
the month ends. Use `plan: starter` for the gateway, or turn the alarm lights off on Drago.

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
| PUT | `/v1/music/now-playing` | `{"player": "drago", "playing": true, "paused": false, "station": "jazz", "category": null, "title": "Miles Davis - So What"}` | the music `style`: `id`, `label`, `colors` (at least 3: `name`, `rgb`), `hold` and `fade` seconds; `null` while nothing plays |
| GET | `/v1/music/now-playing?player=drago` | none | the same, plus the last 10 songs (`history`). A player that hasn't reported for 3 minutes counts as stopped |
| GET | `/v1/music/styles` | none | every style, its colours and the words it is recognised by |
| GET | `/v1/air?hours=24` | none | PM2.5 / PM10 from Cosmos DB: `latest`, `summary`, `points`. `start`/`end` (unix time) instead of `hours`; `metric=pm25\|pm10&min=&max=` adds `filter`: the readings in that µg/m³ range, their count and duration |
| GET | `/v1/admin/air/peaks?over=25&hours=24` | none | the peaks in the chart of `/v1/air` for the same period: `ts`, `value`, `metric`, and up to 4 `photos` of that time. First those that the Pi took because of the dust, then those of movements (admin key) |
| GET | `/v1/admin/air/table?step=15&hours=24` | none | the readings as rows of `step` minutes (0 each reading, 5, 15, 60, 1440 a day in `&tz=`), each with `n` and mean, min, max, median, p95 and sd; also `&start=&end=`; at most 3000 rows (admin key) |
| GET | `/air` | none | the air quality chart page |
| PUT | `/v1/devices/<name>/status` | `{"health": {...}, "agents": [{"agent": "microphones", "state": "running"}], "strip": "drago"}` | a device's own report, every minute, and every five with a `view`: a copy of its [own pages](#one-template-for-all-devices). Sentinels write both to Cosmos DB instead |
| PUT | `/v1/admin/devices/<name>/sensors/<option>` | `{"id": "CAM-01", "brand": "...", "model": "..."}` | what you call a sensor of it; what is empty is what the sensor reports (admin key) |
| POST | `/v1/admin/devices/<name>/check` | none | asks a sentinel to report now, which gives a newer `reported` in the list below; `asked` is false for a device that cannot be asked (admin key) |
| GET | `/v1/admin/devices` | none | every device: whether it is online, its health and programs, `features` (its options) and `problems` (admin key) |
| POST | `/v1/admin/devices` | `{"name": "attic_pi", "features": ["camera", "temperature"], "watch": true, "login": {"address": "192.168.1.50", "user": "pi", "port": 22}}`; without `login` too | adds a device. Like the next one, it returns the new list (admin key) |
| GET | `/v1/admin/devices/<name>/setup` | none | the steps that set up each of its programs (admin key) |
| GET | `/setup/<name>/<options>` | none | the same steps as text, for the Pi's terminal, e.g. `/setup/attic_pi/camera,air` (no key) |
| PUT, DELETE | `/v1/admin/devices/<name>` | PUT: `{"features": [...], "watch": false, "login": {...}}`, one or more | changes or removes a device (admin key) |
| GET | `/v1/admin/devices/<name>/view` | none | the pages that the device describes itself: `views`, one for each of its programs, with `ts`, `port` and `pages` (admin key) |
| GET | `/v1/admin/devices/outages?days=90` | none | when a device was offline, or which `parts` of it did not work: start, end, cause (admin key) |
| POST | `/v1/admin/devices/outages/test` | none | sends a Telegram test message (admin key) |
| GET | `/v1/admin/temperature?hours=24` | none | temperature, humidity and air pressure: `latest`, `summary`, `points` (admin key) |
| GET | `/v1/admin/sentinel` | none | the Pi's status, network summaries and events (admin key). This and the ones below about a sentinel, the temperature and `/v1/air` are about `AIR_DEVICE_ID` unless `?device=<name>` names another Pi |
| GET | `/v1/admin/alerts?days=7` | none | all alerts of all devices, newest first (`&start=&end=` in unix time instead of `days`: those that began in between, at most a year; `&after=22:00&before=06:00&tz=Europe/Zurich`: only at this time of the day; `&kind=movement`, `air`, `sensor`, `device` or `network`; pages with `&limit=&offset=`), the `counts` of each kind, and the agent's last `report` with `stale` (admin key) |
| GET | `/v1/admin/alerts/details?device=&alert_id=` | none | one alert, with its photo's description, the fine dust around it, the temperature in the room and the weather outside. Each part is `{"data", "error"}`, so one can be missing without the others (admin key) |
| POST | `/v1/admin/alerts/report` | `{"days": 7, "tz": "Europe/Zurich"}` | the agent reports, if something happened since the last report or with `"again": true` (admin key) |
| POST | `/v1/admin/alerts/ask` | `{"text": "..."}` | a question to the alerts agent (admin key) |
| POST | `/v1/admin/air/ask?device=<name>` | `{"text": "..."}` | the air agent's `answer`, and in `talk` what the agents asked each other (admin key) |
| GET, POST | `/v1/admin/agents` | `{"title", "about", "role", "data": ["air"], "services": ["weather"], "asks": ["alerts"]}` | the agents of the home and what they can read; POST adds one (admin key) |
| PUT, DELETE | `/v1/admin/agents/<key>` | as above, and `report` for `alerts` | changes one; DELETE removes it, or brings back the original of the three (admin key) |
| POST | `/v1/admin/agents/<key>/ask` | `{"text": "..."}` | its `answer` and the `talk` (admin key) |
| POST | `/v1/admin/photos/summary` | `{"start": 1798000000, "end": 1798086400, "tz": "Europe/Zurich", "device": null}` | all descriptions of the photos of a period (`photos`), and the `summary` that the AI wrote of them, or null without any. `device`: only that camera (admin key) |
| GET | `/v1/admin/cat?start=&end=&tz=&device=` | none | the movement photos with a cat in a period of at most 90 days: `total`, `days`, `hours`, `rush_hours`, `seen` (the photos) and how many photos were `checked` (admin key) |
| GET | `/v1/admin/tagging?tz=` | none | what is tagged in the photos of a camera: `names` with their examples and hours, your list (`behaviours`, and its `version`), how many are `secure` (admin key) |
| GET, PUT | `/v1/admin/tagging/photos/<alert id>` | `{"things": [], "behaviours": [], "secure": true, "note": "", "rotate": 180}` | the [tags](#tags-for-a-model) of a photo; GET also gives what the detection program found in it (admin key) |
| POST | `/v1/admin/tagging/photos` | `{"photos": {"<alert id>": {"secure": true, "only_unsaid": true}}}` | adds to the tags of up to 50 photos. `kept`: so many were marked the other way and stay so, with `only_unsaid` (admin key) |
| PUT | `/v1/admin/tagging/behaviours` | `{"behaviours": [{"name", "secure"}], "version": 3}` | your list of what can happen. Refused with an older `version` (admin key) |
| POST | `/v1/admin/tagging/people` | none | the next free `person-1`, `person-2`… (admin key) |
| POST | `/v1/admin/tagging/rename` | `{"what": "pet", "old": "cat", "new": "Minou"}` | in the photos of all cameras, some at a time: send it again while some are `left` (admin key) |
| GET | `/v1/admin/tagging/found?hours=168` | none | all that the detection program found in the photos of a period (admin key) |
| GET | `/v1/admin/tagging/export` | none | all tags of a camera, without the outlines (admin key) |
| GET, PUT | `/v1/admin/charts/cat` | `{"charts": [...], "version": 3}` | the charts on the Cat page; null: those it starts with. A PUT with an older `version` is refused (admin key) |
| GET | `/v1/admin/sentinel/pictures/<alert id>/place` | none | where a picture is in the gallery, with the same `?tag=` and period: `{"ts", "newer"}`, null if it is not in it (admin key) |
| GET | `/v1/admin/sentinel/descriptions?ids=<alert id>&ids=…` | none | what the detection program wrote about up to 60 photos: `{"text", "error"}`, or null for one without a description (admin key) |
| GET | `/v1/admin/sentinel/pictures?hours=168` | none | all pictures of the camera, newest first, each with its `tag`: `movement`, `air` or `sensor` (`&tag=` for one of them), and the `counts` of each. `&tagged=` is `none`, `any`, `secure`, `insecure`, or the `key` of a name of `/v1/admin/tagging`. A movement whose clip is in the media storage has a signed `clip_url` and `clip_download_url`. The rest as the next one (admin key) |
| GET | `/v1/admin/sentinel/alerts?hours=168` | none | movement alerts, newest first, with signed `thumb_url` / `image_url`, and their `total`. `start`/`end` (unix time) instead of `hours`; `limit` and `offset` for pages (admin key) |
| GET | `/v1/admin/sentinel/checks` | none | the last movement, who moved, and the movements of the last 24 hours to check (admin key) |
| GET, PUT | `/v1/admin/sentinel/alerts/<id>/check` | `{"verdict": "intrusion"}`, `"fine"` or `null` | what you say about a movement (admin key) |
| GET | `/v1/admin/sentinel/alarms?days=30` | none | PM2.5 / PM10 alarms: start, end, peak; `&peaks=true`: also the photographed peaks below the alarm (admin key) |
| GET | `/v1/admin/sentinel/sensor-alerts?days=30` | none | the air sensor unplugged, swapped, silent...: start, end, photo (admin key) |
| GET, PUT | `/v1/admin/sentinel/settings` | `{"armed": false, "pm25_alarm": 25, ...}` | the Pi's settings and changes it has not applied yet (admin key) |
| POST | `/v1/admin/sentinel/live` | `{"seconds": 90}` (0 stops) | asks the Pi for the live view (admin key) |
| GET | `/v1/admin/sentinel/live/frame?after=<seq>` | none | the latest frame, or 204 if none newer (admin key) |
| PUT | `/v1/sentinel/alerts/{id}/image?variant=full\|thumb` | JPEG | the Pi's alert photo (`X-Device-Key`). With the headers `X-Event-Time` and `X-Camera-Mode`, a movement's photo may start the alarm lights |
| POST, DELETE | `/v1/sentinel/alerts/{id}/clip` | none | POST: the links with which the Pi uploads a movement's clip to the media storage, `{"uploads": [{"url", "headers"}]}`, valid for 30 minutes; 501 if the storage takes none. DELETE: removes it from there (`X-Device-Key`) |
| GET, PUT | `/v1/admin/combinations` | `{"items": [...], "version": 3}` | the combined tasks of the cameras, and whether they are true now (admin key) |
| POST | `/v1/sentinel/seen` | `{"tasks": {"cat:1:": {"on": true, "seconds": 3}}, "error": null, "photo": null}` | what a camera answers to its tasks (`X-Device-Key`) |
| PUT | `/v1/sentinel/live` | JPEG | the Pi's live frame (`X-Device-Key`) |
| POST | `/v1/admin/lights` | `{"seconds": 10}`, or `{"alarm": false}` | tests or stops the alarm lights (admin key) |
| GET | `/v1/lights?after=<seq>&wait=25&strip=drago` | none | the alarm lights: `seq`, `alarm` (`colors`, `flash`, `seconds_left`, `alert_id`, `source`) or `null`, the `last` alarm and the `strips` that checked in. With `after` and `wait` it answers as soon as `seq` changes, or after `wait` seconds (at most 30) |

`session_id` keeps a short memory per device, so follow-ups like "and tomorrow?" work.

## Adding a page for a new sensor

Often no page is needed here: what a device describes and shares itself appears on its own tab, see
[One template for all devices](#one-template-for-all-devices). A page of this dashboard is for more, such as readings of 30 days or
settings that can be changed from anywhere.

Any device can bring a new sensor, and its page then lets you choose among the devices that have it.
The voice assistant's microphones are an example: `web/src/Microphones.tsx` and
`app/tools/microphones.py`.

1. The device lists the program that reads the sensor in `agents`, every minute: a sentinel in its
   `pi_status` document, any other device with `PUT /v1/devices/<name>/status`, e.g.
   `{"agent": "microphones", "state": "running", "detail": "4 microphones, beamforming on"}`.
2. `FEATURES` in `app/tools/registry.py` says which program reads the sensor, and `FEATURES` in
   `web/src/sensors.ts` what the dashboard calls it. It is then also an option of a device. A
   sentinel must know the option too, under the same name (`sentinel/features.py` there).
3. The page's endpoints take `s: OfDevice` (`app/main.py`) instead of the app's settings.
   `s.air_device_id` is then the chosen device, and `app/tools/air.py`'s `query` reads its data. For readings
   that a sentinel stores every five minutes, `app/tools/history.py` has the rest (`temperature.py` is an example).
4. The page is added to `PAGES` in `web/src/App.tsx` with `sensor: "microphones"`. That puts it in the bar at the top, puts the
   device picker above it and makes its `session` ask about the chosen device. `all` adds a view of
   all of them together, like "All cameras".

## The alerts agent

Three agents made with [LangChain](https://docs.langchain.com) (`create_agent`) talk to each other. Each has tools of its own, which only
read, so they can suggest a setting but not change one. This is how they come with the gateway; the
[Agents page](#changing-and-adding-agents) changes them and adds others:

| Agent | Asked by | What it does |
|---|---|---|
| Alerts agent (`app/alert_agent.py`) | you, on the Alerts page | finds and counts alerts, looks at the devices, and asks the air agent about the air |
| Air agent (`app/air_agents.py`) | the alerts agent, or you on the Agents page | reads the air sensors, asks the weather agent about the same time, and compares |
| Weather agent (`app/air_agents.py`) | the air agent | reads temperature, wind, rain, humidity, pressure and the fine dust outside |

They ask in words and answer in words. The weather agent also attaches the hours that it read, and the comparison is computed from them, not
estimated by the model (`app/tools/outdoors.py`): the averages inside and outside, their ratio, the correlation of the PM2.5 inside with each
value outside (from 12 hours on), and the weather in the hours with the most dust. Under each answer, **What the agents said to each
other** shows their questions and answers. All three run in the gateway (`app/langchain_agents.py` has what they share).

- **The weather** is that of your home town (**Settings**, or `BOT_HOME_LOCATION`), from [Open-Meteo](https://open-meteo.com/) and, for the fine dust, CAMS:
  91 days back and 6 ahead, without a key. It is calculated by weather models, not measured at your house. Open-Meteo limits the requests of an
  IP address, and those of Render are shared: if it refuses, the agents say so and answer from the sensor alone.
- **Their model** is that of the other agents (`OPENAI_API_KEY`, `AGENT_MODEL`, `REASONING_EFFORT`). A question that goes through all three
  takes about seven calls of it, so it takes longer and costs more than one about the alerts alone.
- **The report** is written only when you ask for it, with **What happened today at home?** (or in the 7 or 30 days chosen above it).
  If nothing happened since the last one, you get that one at once, without asking OpenAI; **Look again** writes a new one. It is kept in memory until the gateway restarts. With an air alarm in the period, it asks the air agent.
- **What goes to OpenAI:** the alerts as text, the readings and the weather. No photos, no links, no IP or MAC addresses, not the home town (but the home stop, for an agent with public transport), and
  none of the network monitor's messages, which can have names of devices.
- Each run is on the Activity page, with the tools that all of them used and their tokens. Without `OPENAI_API_KEY`, or when
  OpenAI does not answer, the pages work as usual.

### Changing and adding agents

On the **Agents** page of the dashboard:

- **Change** an agent: its name, its role, what the others can ask it, and for the alerts agent how it writes its report. **Back to the
  original** undoes that. A change is used from the next question.
- **Add** one of your own (up to 12): choose what it reads and which agents it can ask, and try it on its page. To let another
  agent use it, switch it on under **Other agents that it can ask** there. Agents cannot ask each other in a circle.

| Data storage | From |
|---|---|
| Alerts, devices, air readings, temperature readings, microphone activity | Azure Cosmos DB |
| Notes and documents, recipes | Qdrant (qdrant-manager) |

| Service | From |
|---|---|
| Weather at home (past and next days), weather anywhere | Open-Meteo, MET Norway |
| Public transport | transport.opendata.ch, opentransportdata.swiss |
| Web search | OpenAI |

The network monitor's data is not offered, because it would go to OpenAI. Everything is stored in Cosmos DB, in the document `agents` of the partition
`.gateway` (`app/home_agents.py`), so it survives a restart. Another storage or service needs code: write its tools in
`app/agent_sources.py` and add it to `SOURCES`; the page then offers it.

## Adding an agent to the voice assistant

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
