import { ReactNode, useMemo, useState } from "react";
import { Tab, ViewProps, href } from "./App";
import {
  Air, AlarmLights, BioData, Device, DeviceList, MicData, MotionAlert, NowPlaying, OutageList, Overview as Assistant, PmAlarm, RequestLog, SensorAlert,
  Sentinel, SentinelSettings, Session, TemperatureData, TransitBoard, gatewayUrl,
} from "./api";
import { level } from "./Air";
import { bioPath, bioState, bioValues, densityText, growthText, mainSensor } from "./Bioreactor";
import Icon, { IconName } from "./Icon";
import { describe, micPath, micState } from "./Microphones";
import { SevBadge } from "./Network";
import { Dots } from "./NowPlaying";
import Sparkline from "./Sparkline";
import { duration, fixed, usePoll, when } from "./hooks";
import { FEATURES, NEW_DEVICE, Sensor, partName, partsText, preferred, withSensor } from "./sensors";
import { Check, Issue, Option, inShort, issuesOf, optionsOf, runChecks, stateOf } from "./checks";
import { latestUpdates } from "./updates";

const MINUTE = 60_000;
const FEED_LENGTH = 12;
const FOREVER = 4_000_000_000; // the gateway's largest "end"

const dayStart = () => new Date().setHours(0, 0, 0, 0) / 1000;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The device that a sensor's card is about: the one its page opens with. */
type Source = { sensor: Sensor; device?: Device; none: boolean; session: Session; path: (p: string) => string | null };

function useSource(sensor: Sensor, { session, devices }: ViewProps): Source {
  const options = withSensor(devices.data, sensor);
  const device = options ? preferred(options) : undefined;
  const scoped = useMemo(() => ({ ...session, device: device?.name }), [session, device?.name]);
  const none = options?.length === 0;
  const known = devices.data != null || devices.error != null; // without the list, the gateway's default device
  return { sensor, device, none, session: scoped, path: (p) => (known && !none ? p : null) };
}

/** The landing page: what needs attention, each feature's latest state, and what happened last. */
export default function Overview(props: ViewProps) {
  const { session, onAuthError, devices } = props;
  const camera = useSource("camera", props), airSensor = useSource("air", props), monitor = useSource("network", props);
  const mics = useSource("microphones", props), thermometer = useSource("temperature", props);
  const reactor = useSource("bioreactor", props);
  const poll = <T,>(path: string, every = MINUTE) => usePoll<T>(session, path, every, onAuthError);
  const pollOf = <T,>(from: Source, path: string, every = MINUTE) => usePoll<T>(from.session, from.path(path), every, onAuthError);
  const settings = pollOf<SentinelSettings>(camera, "/v1/admin/sentinel/settings", 30_000);
  const motions = pollOf<{ alerts: MotionAlert[]; total: number }>(camera, "/v1/admin/sentinel/alerts?hours=168&limit=50");
  const motionsToday = pollOf<{ total: number }>(camera, `/v1/admin/sentinel/alerts?start=${dayStart()}&end=${FOREVER}&limit=1`);
  const outages = poll<OutageList>("/v1/admin/devices/outages?days=90");
  const air = pollOf<Air>(airSensor, "/v1/air?hours=24");
  const alarms = pollOf<{ alarms: PmAlarm[] }>(airSensor, "/v1/admin/sentinel/alarms?days=30");
  const sensor = pollOf<{ alerts: SensorAlert[] }>(airSensor, "/v1/admin/sentinel/sensor-alerts?days=30");
  const sentinel = pollOf<Sentinel>(monitor, "/v1/admin/sentinel");
  const heard = pollOf<MicData>(mics, micPath(24));
  const warmth = usePoll<TemperatureData>(thermometer.session, thermometer.device ? "/v1/admin/temperature?hours=24" : null, MINUTE, onAuthError);
  const grown = usePoll<BioData>(reactor.session, reactor.device ? bioPath(24) : null, MINUTE, onAuthError);
  const lights = poll<AlarmLights>("/v1/lights", 10_000);
  const music = poll<NowPlaying>("/v1/music/now-playing", 10_000);
  const assistant = poll<Assistant>("/v1/admin/overview", 30_000);
  const requests = poll<RequestLog[]>("/v1/admin/requests?limit=10", 30_000);
  const transit = poll<TransitBoard>("/v1/admin/transit");

  const now = Date.now() / 1000;
  const alarmList = alarms.data?.alarms ?? [];
  const sensorList = sensor.data?.alerts ?? [];
  const checks = runChecks(now, {
    devices: devices.data?.devices ?? null, networks: sentinel.data?.networks ?? null, lights: lights.data,
    airDevice: airSensor.device?.name, alarms: alarms.data?.alarms ?? null, sensor: sensor.data?.alerts ?? null,
    gatewayTelegram: outages.data?.telegram ?? null,
  });
  const options = optionsOf(settings.data, airSensor.device, camera.device?.name);
  const updates = latestUpdates({
    motions: motions.data?.alerts ?? [], alarms: alarmList, sensor: sensorList, outages: outages.data?.outages ?? [],
    events: sentinel.data?.events ?? [], requests: requests.data ?? [],
    mics: { device: mics.device?.name ?? "", events: heard.data?.events ?? [] },
  }, FEED_LENGTH);
  const waiting = (c: Poll<unknown>, from?: Source) => !c.data && !c.error && !from?.none;
  const failed = devices.data?.error != null || [devices, sentinel, alarms, sensor, lights].some((c) => c.error);
  const loading = waiting(devices) || waiting(sentinel, monitor) || waiting(alarms, airSensor) || waiting(sensor, airSensor) || waiting(lights);
  const feeds = [motions, alarms, sensor, outages, sentinel, requests, heard];
  const sources = [camera, airSensor, monitor];
  const withStrip = !devices.data || !!lights.data?.strips.length || devices.data.devices.some((d) => d.features.includes("ledstrip"));
  const others = (devices.data?.devices ?? []).filter((d) => d.ts && !d.retired
    && sources.some((s) => d.sensors.includes(s.sensor) && s.device?.name !== d.name));

  return (
    <div className="stack">
      <Status checks={checks} options={options} loading={loading} failed={failed} />
      {others.length > 0 && (
        <p className="muted small">
          The alarms, movements and networks here are those of the devices named on the cards. To see the ones
          of {others.map((d) => d.name).join(", ")}, choose it on the Camera, Air or Network page.
        </p>
      )}
      <div className="overview">
        <div className="features">
          <CameraCard from={camera} settings={settings} motions={motions} today={motionsToday.data?.total ?? null} />
          <AirCard from={airSensor} air={air} alarms={alarmList} />
          {thermometer.device && <TemperatureCard from={thermometer} warmth={warmth} />}
          {reactor.device && <PioreactorCard from={reactor} grown={grown} />}
          <DevicesCard devices={devices} outages={outages.data} />
          <NetworkCard from={monitor} sentinel={sentinel} />
          <MicrophonesCard from={mics} heard={heard} />
          {withStrip && <LightsCard lights={lights} settings={settings.data} />}
          <MusicCard music={music} />
          <AssistantCard assistant={assistant} last={requests.data?.[0] ?? null} />
          <TransitCard transit={transit} />
        </div>
        <section className="card feed">
          <h2>Latest updates</h2>
          {updates.length === 0 && (
            <p className="muted">{loading || waiting(requests) ? "Loading…" : "Nothing has happened yet."}</p>
          )}
          <ul>
            {updates.map((u) => (
              <li key={u.id}>
                <a href={href(u.tab, u.device)}>
                  <span className={`feed-icon ${u.level ?? ""}`}><Icon name={u.icon} /></span>
                  <span className="feed-text">
                    <strong>{u.title}</strong>
                    {u.detail && <span className="feed-detail">{u.detail}</span>}
                    <span className="muted small">{when(u.ts)}</span>
                  </span>
                  {u.thumb && <img src={gatewayUrl(session, u.thumb)} alt="" loading="lazy" onError={hide} />}
                </a>
              </li>
            ))}
          </ul>
          {feeds.some((f) => f.error) && <p className="error small">Some updates could not be loaded, so the list is incomplete.</p>}
        </section>
      </div>
    </div>
  );
}

const hide = (e: { currentTarget: HTMLImageElement }) => { e.currentTarget.style.visibility = "hidden"; };

const STATES: Record<Check["state"], { cls: string; text: string }> = {
  good: { cls: "good", text: "OK" }, off: { cls: "info", text: "Off" }, unknown: { cls: "info", text: "Unknown" },
  medium: { cls: "medium", text: "Attention" }, high: { cls: "high", text: "Problem" }, critical: { cls: "critical", text: "Problem" },
};

/** The headline, what needs attention, and on request everything that was checked. */
function Status({ checks, options, loading, failed }: { checks: Check[]; options: Option[]; loading: boolean; failed: boolean }) {
  const [open, setOpen] = useState(false);
  const issues: Issue[] = issuesOf(checks);
  const cls = issues.length ? issues[0].level : loading || failed ? "unknown" : "good";
  const title = issues.length ? `${plural(issues.length, "thing needs", "things need")} your attention`
    : loading ? "Checking your home…" : failed ? "Not everything could be checked" : "Everything is working";
  return (
    <section className={`status-line ${cls}`}>
      <div className="status-head">
        <h2 role="status">{title}</h2>
        <button className="ghost" aria-expanded={open} aria-controls="all-checks" onClick={() => setOpen(!open)}>
          All checks <span className="chevron" aria-hidden="true" />
        </button>
      </div>
      {issues.length > 0 ? (
        <ul className="issues">{issues.map((i) => <li key={i.id}><a href={href(i.tab, i.device)}><span className={`badge sev ${i.level}`}>{i.text}</span></a></li>)}</ul>
      ) : (
        <p className="muted small">
          {loading ? "The gateway can take up to a minute to wake up." : failed ? "The cards below show what is missing."
            : "Your devices are reporting, and there are no active alarms or risky devices."}
        </p>
      )}
      {issues.length > 0 && failed && <p className="muted small">Not everything could be checked: see the cards below.</p>}
      <div id="all-checks" className="all-checks" hidden={!open}>
        {open && <AllChecks checks={checks} options={options} />}
      </div>
    </section>
  );
}

function AllChecks({ checks, options }: { checks: Check[]; options: Option[] }) {
  const groups = [...new Set(checks.map((c) => c.group))];
  return (
    <>
      {groups.map((group) => (
        <div key={group}>
          <h3>{group}</h3>
          <ul>
            {checks.filter((c) => c.group === group).map((c) => (
              <li key={c.id}>
                <a href={href(c.tab, c.device)}>{c.name}</a>
                <span className={`badge sev ${STATES[c.state].cls}`}>{STATES[c.state].text}</span>
                <span className="muted small">{c.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {options.length > 0 && (
        <div>
          <h3>Options</h3>
          <ul>
            {options.map((o) => (
              <li key={o.name} className="value"><a href={href(o.tab, o.device)}>{o.name}</a><span className="small">{o.value}</span></li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------- cards

type Poll<T> = { data: T | null; error: string | null };

function Feature({ icon, title, tab, from, badge, updated, poll, children }: {
  icon: IconName; title: string; tab: Tab; from?: Source; badge?: ReactNode; updated?: string | null; poll: Poll<unknown>;
  children: ReactNode;
}) {
  return (
    <article className="card feature">
      <header>
        <span className="feature-icon"><Icon name={icon} /></span>
        <h3><a href={href(tab)}>{title}</a>{from?.device && <span className="muted small">{from.device.name}</span>}</h3>
        {poll.data != null && badge}
      </header>
      <div className="feature-body">
        {from?.none ? <p className="muted">No device with {FEATURES[from.sensor].one} yet.</p>
          : poll.data != null ? children : poll.error ? <p className="error small">{poll.error}</p> : <p className="muted small">Loading…</p>}
      </div>
      <footer className="muted small">
        {poll.data != null && poll.error ? "Could not refresh. " : ""}{poll.data != null ? updated : ""}
      </footer>
    </article>
  );
}

const Badge = ({ cls, children }: { cls: string; children: ReactNode }) => <span className={`badge sev ${cls}`}>{children}</span>;
const Figure = ({ value, unit }: { value: ReactNode; unit?: string }) =>
  <div className="figure">{value}{unit && <span className="unit"> {unit}</span>}</div>;

function CameraCard({ from, settings, motions, today }: {
  from: Source; settings: Poll<SentinelSettings>; motions: Poll<{ alerts: MotionAlert[]; total: number }>; today: number | null;
}) {
  const last = motions.data?.alerts[0];
  const armed = settings.data?.settings.armed;
  const offline = settings.data != null && settings.data.status_ts != null && !settings.data.online;
  return (
    <Feature icon="camera" title="Camera" tab="Camera" from={from} poll={motions}
             badge={offline ? <Badge cls="critical">Offline</Badge>
               : armed != null && <Badge cls={armed ? "good" : "info"}>{armed ? "Alerts on" : "Alerts off"}</Badge>}
             updated={last ? `Last movement ${when(last.ts)}` : null}>
      <div className="with-photo">
        <div>
          <Figure value={today ?? "—"} unit="today" />
          <p className="muted small">{plural(motions.data?.total ?? 0, "movement")} in the last 7 days</p>
        </div>
        {last?.thumb_url && <img src={gatewayUrl(from.session, last.thumb_url)} alt="The last movement" onError={hide} />}
      </div>
    </Feature>
  );
}

function AirCard({ from, air, alarms }: { from: Source; air: Poll<Air>; alarms: PmAlarm[] }) {
  const d = air.data;
  const latest = d?.latest;
  const l = level("pm25", latest?.pm25);
  const active = alarms.some((a) => a.active);
  return (
    <Feature icon="air" title="Air quality" tab="Air" from={from} poll={air}
             badge={active ? <Badge cls="high">Alarm</Badge> : l && <Badge cls={l.cls}>{l.label}</Badge>}
             updated={latest ? `Measured ${when(latest.ts)}` : null}>
      {latest ? (
        <>
          <div className="figures">
            <Figure value={latest.pm25.toFixed(1)} unit="PM2.5" />
            <Figure value={latest.pm10.toFixed(1)} unit="PM10 µg/m³" />
          </div>
          <Sparkline points={d.points.map((p) => ({ ts: p.ts, value: p.pm25 }))} since={d.since} until={d.until}
                     unit="µg/m³" label="PM2.5 in the last 24 hours" />
          <p className="muted small">PM2.5, last 24 h{d.summary.pm25 && ` · average ${d.summary.pm25.avg.toFixed(1)} · highest ${d.summary.pm25.max.toFixed(1)}`}</p>
        </>
      ) : <p className="muted">No readings in the last 24 hours.</p>}
    </Feature>
  );
}

function TemperatureCard({ from, warmth }: { from: Source; warmth: Poll<TemperatureData> }) {
  const d = warmth.data;
  const latest = d?.latest;
  const range = d?.summary.temperature;
  return (
    <Feature icon="temperature" title="Temperature" tab="Temperature" from={from} poll={warmth}
             updated={latest ? `Measured ${when(latest.ts)}` : null}>
      {latest?.temperature != null ? (
        <>
          <div className="figures">
            <Figure value={latest.temperature.toFixed(1)} unit="°C" />
            {latest.humidity != null && <Figure value={Math.round(latest.humidity)} unit="% humidity" />}
          </div>
          <Sparkline points={d!.points.flatMap((p) => (p.temperature == null ? [] : [{ ts: p.ts, value: p.temperature }]))} since={d!.since} until={d!.until}
                     unit="°C" label="Temperature in the last 24 hours" span={2} />
          {range && <p className="muted small">Last 24 h: {range.min.toFixed(1)} to {range.max.toFixed(1)} °C</p>}
        </>
      ) : <p className="muted">No readings in the last 24 hours.</p>}
    </Feature>
  );
}

function PioreactorCard({ from, grown }: { from: Source; grown: Poll<BioData> }) {
  const d = grown.data;
  const state = bioState(from.device);
  const now = d && bioValues(from.device, d.latest);
  const lastPoints = d?.points.filter((p) => p.experiment === d.experiments[0]?.name) ?? [];
  const sensor = mainSensor(lastPoints) ?? mainSensor(now ? [now] : []);
  const density = sensor && now?.od?.[sensor];
  const line = lastPoints.flatMap((p) => { const v = sensor && p.od?.[sensor]; return typeof v === "number" ? [{ ts: p.ts, value: v }] : []; });
  const highest = Math.max(0, ...line.map((p) => p.value));
  const facts = [now?.temperature != null && `${now.temperature.toFixed(1)} °C`, now?.rpm != null && `stirring at ${now.rpm.toFixed(0)} rpm`];
  return (
    <Feature icon="flask" title="Pioreactor" tab="Pioreactor" from={from} poll={grown} badge={<Badge cls={state.cls}>{state.text}</Badge>}
             updated={now ? `Measured ${when(now.ts)}` : null}>
      {now ? (
        <>
          {now.experiment && <p className="headline">{now.experiment}</p>}
          {typeof density === "number" && <Figure value={densityText(density)} unit="optical density" />}
          <Sparkline points={line} since={d!.since} until={d!.until} unit="" digits={3} span={highest * 0.2} label="Optical density in the last 24 hours" />
          {now.growth_rate != null && <p className="small">Growth {fixed(now.growth_rate, 3)} per hour, {growthText(now.growth_rate)}</p>}
          {facts.some(Boolean) && <p className="muted small">{facts.filter(Boolean).join(" · ").replace(/^s/, "S")}</p>}
        </>
      ) : <p className="muted">Nothing was measured in the last 24 hours.</p>}
    </Feature>
  );
}

/** Every device with its state, also one that never reported. */
function DevicesCard({ devices, outages }: { devices: Poll<DeviceList>; outages: OutageList | null }) {
  const mine = (devices.data?.devices ?? []).filter((d) => !d.retired);
  const heard = mine.filter((d) => d.ts || d.strip);
  const online = heard.filter((d) => d.online);
  const missed = heard.filter((d) => !d.online && d.watch);
  const troubled = mine.some((d) => ["medium", "high"].includes(stateOf(d).cls));
  const last = outages?.outages[0];
  return (
    <Feature icon="pi" title="Devices" tab="Devices" poll={devices}
             badge={!heard.length ? <Badge cls="info">No report</Badge>
               : missed.length ? <Badge cls="critical">{missed.length} offline</Badge>
               : troubled ? <Badge cls="medium">Problem</Badge> : <Badge cls="good">Online</Badge>}>
      <Figure value={online.length} unit={`of ${plural(heard.length, "device")} online`} />
      <ul className="device-list">
        {mine.map((d) => (
          <li key={d.name}>
            <a href={href("Devices", d.name)}><span className={`dot ${DOT[stateOf(d).cls]}`} />{d.name}</a>
            <span className="muted small">{deviceFacts(d)}</span>
          </li>
        ))}
        <li><a href={href("Devices", NEW_DEVICE)} className="more"><Icon name="add" />Add a device</a></li>
      </ul>
      {devices.data?.error && <p className="error small">{devices.data.error}</p>}
      {last && !last.active && last.end && (
        <p className="muted small">
          {last.parts ? `Last fault: ${partsText(last.parts).toLowerCase()} of ${last.deviceId}` : `Last offline: ${last.deviceId}`}, {when(last.start)}, for {duration((last.end - last.start) / 60)}
        </p>
      )}
      {outages && !outages.telegram && <p className="muted small">No message if one goes offline: Telegram is not set up on the gateway.</p>}
    </Feature>
  );
}

const DOT: Record<ReturnType<typeof stateOf>["cls"], string> = { good: "good", medium: "warning", high: "warning", critical: "critical", info: "" };

function deviceFacts(d: Device): string {
  const { online, ts, health: h } = d;
  if (!online) return ts ? `last seen ${when(ts)}` : stateOf(d).text.toLowerCase();
  const fault = d.problems.find((p) => p.kind === "fault");
  if (fault) return `${partName(fault.part)}: ${inShort(fault)}`;
  const facts = [
    h?.boot && `on for ${duration((Date.now() / 1000 - h.boot) / 60)}`,
    h?.temperature != null && `${h.temperature} °C`,
    h?.disk_free_percent != null && `${h.disk_free_percent}% disk free`,
    h?.wifi_dbm != null && h.wifi_dbm < -75 && "weak Wi-Fi",
  ];
  return facts.filter(Boolean).join(" · ") || "online";
}

function NetworkCard({ from, sentinel }: { from: Source; sentinel: Poll<Sentinel> }) {
  const net = sentinel.data?.networks[0];
  const worst = (["critical", "high", "medium", "low"] as const).find((s) => net?.devices.some((d) => d.worst === s)) ?? null;
  const risky = net?.devices.filter((d) => d.worst && d.worst !== "info").length ?? 0;
  return (
    <Feature icon="network" title="Network" tab="Network" from={from} poll={sentinel} badge={net && <SevBadge sev={worst} ok="No risks" />}
             updated={net?.network.last_discovery ? `Checked ${when(net.network.last_discovery)}` : null}>
      {net ? (
        <>
          <Figure value={net.devices.length} unit={net.devices.length === 1 ? "device" : "devices"} />
          <p className="small">{risky ? `${plural(risky, "device")} with findings` : "No findings"}</p>
          <p className="muted small">{net.network.name || net.network.cidr}</p>
        </>
      ) : <p className="muted">No results here yet. Turn on cloud sync on the Pi to see them.</p>}
    </Feature>
  );
}

function MicrophonesCard({ from, heard }: { from: Source; heard: Poll<MicData> }) {
  const d = heard.data;
  const s = d && micState(d);
  const last = d?.events[0];
  const told = last && describe(last);
  return (
    <Feature icon="microphone" title="Microphones" tab="Microphones" from={from} poll={heard} badge={s && <Badge cls={s.cls}>{s.text}</Badge>}
             updated={last ? `Last activity ${when(last.t)}` : null}>
      <Figure value={d?.summary.commands ?? 0} unit={`${d?.summary.commands === 1 ? "command" : "commands"} in 24 h`} />
      {told ? <p className="small">{told.title}{told.detail && <span className="muted"> · {told.detail}</span>}</p>
        : <p className="muted small">No commands or alerts in the last 24 hours.</p>}
      {d?.summary.listened ? <p className="muted small">Sound {Math.round((100 * d.summary.sound) / d.summary.listened)}% of the time</p> : null}
    </Feature>
  );
}

function LightsCard({ lights, settings }: { lights: Poll<AlarmLights>; settings: SentinelSettings | null }) {
  const d = lights.data;
  const connected = d?.strips.filter((s) => !s.away).length ?? 0;
  const enabled = settings?.settings.lights_on_motion;
  const started = d?.last?.started;
  return (
    <Feature icon="lights" title="Alarm lights" tab="Camera" poll={lights}
             badge={d?.alarm ? <Badge cls="critical">Flashing</Badge> : connected ? <Badge cls="good">Ready</Badge> : <Badge cls="medium">Not connected</Badge>}
             updated={started ? `Last flashed ${when(new Date(started).getTime() / 1000)}` : d ? "Not flashed since the gateway started" : null}>
      <Figure value={connected} unit={connected === 1 ? "LED strip connected" : "LED strips connected"} />
      {enabled != null && <p className="small">{enabled ? "Flash white and red on a movement" : "Turned off for movements"}</p>}
    </Feature>
  );
}

function MusicCard({ music }: { music: Poll<NowPlaying> }) {
  const d = music.data;
  const last = d?.history[0];
  return (
    <Feature icon="music" title="Music" tab="Activity" poll={music}
             badge={d?.playing && !d.stale ? <Badge cls="good">Playing</Badge> : <Badge cls="info">{d?.paused ? "Paused" : "Stopped"}</Badge>}
             updated={d?.updated ? `Drago reported ${when(d.updated)}` : null}>
      {d?.style ? (
        <>
          <p className="headline">{d.title || d.station || "Unknown song"}</p>
          <p className="small music-tag"><Dots style={d.style} /> {d.style.label}{d.station && d.title ? ` · ${d.station}` : ""}</p>
        </>
      ) : last ? (
        <>
          <p className="headline">{last.title || last.station}</p>
          <p className="muted small">Last played {when(last.at)}</p>
        </>
      ) : <p className="muted">Nothing played since the gateway started.</p>}
    </Feature>
  );
}

function AssistantCard({ assistant, last }: { assistant: Poll<Assistant>; last: RequestLog | null }) {
  const stats = assistant.data?.stats;
  return (
    <Feature icon="ask" title="Assistant" tab="Activity" poll={assistant}
             badge={stats && (stats.errors ? <Badge cls="high">{plural(stats.errors, "error")}</Badge> : <Badge cls="good">Ready</Badge>)}
             updated={last ? `Last question ${when(new Date(last.at).getTime() / 1000)}` : stats ? `Started ${when(new Date(stats.since).getTime() / 1000)}` : null}>
      <Figure value={stats?.requests ?? 0} unit={stats?.requests === 1 ? "question" : "questions"} />
      {last ? (
        <>
          <p className="headline small">{last.question || "(nothing heard)"}</p>
          <p className="muted small clamp">{last.error ?? last.answer}</p>
        </>
      ) : <p className="muted small">None since the gateway started.</p>}
    </Feature>
  );
}

function TransitCard({ transit }: { transit: Poll<TransitBoard> }) {
  const board = transit.data?.board;
  const news = transit.data?.disruptions;
  return (
    <Feature icon="transit" title="Transit" tab="Transit" poll={transit}
             badge={news && !news.error && (news.alerts.length ? <Badge cls="medium">{plural(news.alerts.length, "disruption")}</Badge> : <Badge cls="good">No disruptions</Badge>)}
             updated={board?.station || null}>
      {!board?.station ? <p className="muted">No home stop set. Choose one under Settings.</p>
        : board.error ? <p className="error small">{board.error}</p>
        : board.departures.length === 0 ? <p className="muted">No departures right now.</p>
        : (
          <ul className="departures">
            {board.departures.slice(0, 3).map((d, i) => (
              <li key={i}>
                <span className="line-badge">{d.line}</span>
                <span className="to">{d.to}</span>
                <span className="num">{d.in_minutes == null ? d.planned ?? "—" : d.in_minutes === 0 ? "now" : `${d.in_minutes} min`}</span>
              </li>
            ))}
          </ul>
        )}
    </Feature>
  );
}
