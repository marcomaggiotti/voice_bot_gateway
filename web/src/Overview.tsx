import type { ReactNode } from "react";
import { Tab, ViewProps, href } from "./App";
import {
  Air, AlarmLights, MotionAlert, NowPlaying, Outage, Overview as Assistant, PmAlarm, RequestLog, SensorAlert, Sentinel,
  SentinelSettings, TransitBoard, gatewayUrl, noReport,
} from "./api";
import { level } from "./Air";
import Icon, { IconName } from "./Icon";
import { SevBadge } from "./Network";
import { Dots } from "./NowPlaying";
import Sparkline from "./Sparkline";
import { duration, usePoll } from "./hooks";
import { findIssues, latestUpdates, piIssues } from "./updates";

const MINUTE = 60_000;
const FEED_LENGTH = 12;
const FOREVER = 4_000_000_000; // the gateway's largest "end"

const dayStart = () => new Date().setHours(0, 0, 0, 0) / 1000;
/** "5 min ago" today, the date and time for anything older. */
function when(ts: number): string {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The landing page: what needs attention, each feature's latest state, and what happened last. */
export default function Overview({ session, onAuthError }: ViewProps) {
  const poll = <T,>(path: string, every = MINUTE) => usePoll<T>(session, path, every, onAuthError);
  const settings = poll<SentinelSettings>("/v1/admin/sentinel/settings", 30_000);
  const sentinel = poll<Sentinel>("/v1/admin/sentinel");
  const motions = poll<{ alerts: MotionAlert[]; total: number }>("/v1/admin/sentinel/alerts?hours=168&limit=50");
  const motionsToday = poll<{ total: number }>(`/v1/admin/sentinel/alerts?start=${dayStart()}&end=${FOREVER}&limit=1`);
  const air = poll<Air>("/v1/air?hours=24");
  const alarms = poll<{ alarms: PmAlarm[] }>("/v1/admin/sentinel/alarms?days=30");
  const sensor = poll<{ alerts: SensorAlert[] }>("/v1/admin/sentinel/sensor-alerts?days=30");
  const outages = poll<{ outages: Outage[]; telegram: boolean }>("/v1/admin/sentinel/outages?days=90");
  const lights = poll<AlarmLights>("/v1/lights", 10_000);
  const music = poll<NowPlaying>("/v1/music/now-playing", 10_000);
  const assistant = poll<Assistant>("/v1/admin/overview", 30_000);
  const requests = poll<RequestLog[]>("/v1/admin/requests?limit=10", 30_000);
  const transit = poll<TransitBoard>("/v1/admin/transit");

  const now = Date.now() / 1000;
  const alarmList = alarms.data?.alarms ?? [];
  const sensorList = sensor.data?.alerts ?? [];
  const issues = findIssues(now, {
    settings: settings.data, sentinel: sentinel.data, alarms: alarmList, sensor: sensorList, lights: lights.data,
  });
  const updates = latestUpdates({
    motions: motions.data?.alerts ?? [], alarms: alarmList, sensor: sensorList, outages: outages.data?.outages ?? [],
    events: sentinel.data?.events ?? [], requests: requests.data ?? [],
  }, FEED_LENGTH);
  const checks = [settings, sentinel, alarms, sensor, lights];
  const feeds = [motions, alarms, sensor, outages, sentinel, requests];

  return (
    <div className="stack">
      <Status issues={issues} loading={checks.some((c) => !c.data && !c.error)} failed={checks.some((c) => c.error)} />
      <div className="overview">
        <div className="features">
          <CameraCard session={session} settings={settings} motions={motions} today={motionsToday.data?.total ?? null} />
          <AirCard air={air} alarms={alarmList} />
          <PiCard settings={settings} sentinel={sentinel.data} outages={outages.data} />
          <NetworkCard sentinel={sentinel} />
          <LightsCard lights={lights} settings={settings.data} />
          <MusicCard music={music} />
          <AssistantCard assistant={assistant} last={requests.data?.[0] ?? null} />
          <TransitCard transit={transit} />
        </div>
        <section className="card feed">
          <h2>Latest updates</h2>
          {updates.length === 0 && (
            <p className="muted">{feeds.some((f) => !f.data && !f.error) ? "Loading…" : "Nothing has happened yet."}</p>
          )}
          <ul>
            {updates.map((u) => (
              <li key={u.id}>
                <a href={href(u.tab)}>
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

function Status({ issues, loading, failed }: { issues: ReturnType<typeof findIssues>; loading: boolean; failed: boolean }) {
  const cls = issues.length ? issues[0].level : loading || failed ? "unknown" : "good";
  const title = issues.length ? `${plural(issues.length, "thing needs", "things need")} your attention`
    : loading ? "Checking your home…" : failed ? "Not everything could be checked" : "Everything is working";
  return (
    <section className={`status-line ${cls}`} role="status">
      <h2>{title}</h2>
      {issues.length > 0 ? (
        <ul>{issues.map((i) => <li key={i.id}><a href={href(i.tab)}><span className={`badge sev ${i.level}`}>{i.text}</span></a></li>)}</ul>
      ) : (
        <p className="muted small">
          {loading ? "The gateway can take up to a minute to wake up." : failed ? "The cards below show what is missing."
            : "The Pi is reporting, and there are no active alarms or risky devices."}
        </p>
      )}
      {issues.length > 0 && failed && <p className="muted small">Not everything could be checked: see the cards below.</p>}
    </section>
  );
}

// ------------------------------------------------------------------------------- cards

type Poll<T> = { data: T | null; error: string | null };

function Feature({ icon, title, tab, badge, updated, poll, children }: {
  icon: IconName; title: string; tab: Tab; badge?: ReactNode; updated?: string | null; poll: Poll<unknown>; children: ReactNode;
}) {
  return (
    <article className="card feature">
      <header>
        <span className="feature-icon"><Icon name={icon} /></span>
        <h3><a href={href(tab)}>{title}</a></h3>
        {poll.data != null && badge}
      </header>
      <div className="feature-body">
        {poll.data != null ? children : poll.error ? <p className="error small">{poll.error}</p> : <p className="muted small">Loading…</p>}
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

function CameraCard({ session, settings, motions, today }: {
  session: ViewProps["session"]; settings: Poll<SentinelSettings>; motions: Poll<{ alerts: MotionAlert[]; total: number }>; today: number | null;
}) {
  const last = motions.data?.alerts[0];
  const armed = settings.data?.settings.armed;
  const offline = settings.data != null && settings.data.status_ts != null && !settings.data.online;
  return (
    <Feature icon="camera" title="Camera" tab="Camera" poll={motions}
             badge={offline ? <Badge cls="critical">Offline</Badge>
               : armed != null && <Badge cls={armed ? "good" : "info"}>{armed ? "Armed" : "Alerts off"}</Badge>}
             updated={last ? `Last movement ${when(last.ts)}` : null}>
      <div className="with-photo">
        <div>
          <Figure value={today ?? "—"} unit="today" />
          <p className="muted small">{plural(motions.data?.total ?? 0, "movement")} in the last 7 days</p>
        </div>
        {last?.thumb_url && <img src={gatewayUrl(session, last.thumb_url)} alt="The last movement" onError={hide} />}
      </div>
    </Feature>
  );
}

function AirCard({ air, alarms }: { air: Poll<Air>; alarms: PmAlarm[] }) {
  const d = air.data;
  const latest = d?.latest;
  const l = level("pm25", latest?.pm25);
  const active = alarms.some((a) => a.active);
  return (
    <Feature icon="air" title="Air quality" tab="Air" poll={air}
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

function PiCard({ settings, sentinel, outages }: {
  settings: Poll<SentinelSettings>; sentinel: Sentinel | null; outages: { outages: Outage[]; telegram: boolean } | null;
}) {
  const s = settings.data;
  const h = sentinel?.status?.health;
  const never = s != null && s.status_ts == null;
  const last = outages?.outages[0];
  const now = Date.now() / 1000;
  const facts = s?.online && h ? [
    h.temperature != null && `${h.temperature} °C`,
    h.disk_free_percent != null && `${h.disk_free_percent}% disk free`,
    h.wifi_dbm != null && `Wi-Fi ${h.wifi_dbm < -75 ? "weak" : "good"}`,
  ].filter(Boolean) : [];
  return (
    <Feature icon="pi" title="Sentinel Pi" tab="Devices" poll={settings}
             badge={never ? <Badge cls="info">No report</Badge>
               : s?.online ? <Badge cls={piIssues(h).length ? "medium" : "good"}>Online</Badge> : <Badge cls="critical">Offline</Badge>}
             updated={s?.status_ts ? `Reported ${when(s.status_ts)}` : null}>
      {never ? <p className="muted small">{noReport(s.device_id)}</p>
        : !s?.online ? <Figure value={duration((now - (s?.status_ts ?? now)) / 60)} unit="without a report" />
        : h?.boot ? <Figure value={duration((now - h.boot) / 60)} unit="without a restart" />
        : <Figure value="Running" />}
      {facts.length > 0 && <p className="small">{facts.join(" · ")}</p>}
      {last && !last.active && last.end && <p className="muted small">Last offline {when(last.start)}, for {duration((last.end - last.start) / 60)}</p>}
      {outages && !outages.telegram && <p className="muted small">No message if it goes offline: Telegram is not set up on the gateway.</p>}
    </Feature>
  );
}

function NetworkCard({ sentinel }: { sentinel: Poll<Sentinel> }) {
  const net = sentinel.data?.networks[0];
  const worst = (["critical", "high", "medium", "low"] as const).find((s) => net?.devices.some((d) => d.worst === s)) ?? null;
  const risky = net?.devices.filter((d) => d.worst && d.worst !== "info").length ?? 0;
  return (
    <Feature icon="network" title="Network" tab="Network" poll={sentinel} badge={net && <SevBadge sev={worst} ok="No risks" />}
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
