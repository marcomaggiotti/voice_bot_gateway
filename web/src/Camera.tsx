import { useCallback, useEffect, useRef, useState } from "react";
import type { ViewProps } from "./App";
import {
  AlarmLights, AuthError, CameraMode, MotionAlert, Outage, PmAlarm, PiSettings, SentinelSettings, Sensitivity, SensorAlert, Session, call, callRaw,
  gatewayUrl, noReport, saveSentinelSettings,
} from "./api";
import { ago, duration, usePoll } from "./hooks";

const RANGES = [{ hours: 24, label: "24 h" }, { hours: 168, label: "7 days" }, { hours: 720, label: "30 days" }];
// Each request keeps the live view on for LIVE_SECONDS and is renewed every LIVE_RENEW_MS while
// the tab is open and visible, so a closed tab stops the camera within LIVE_SECONDS.
const LIVE_SECONDS = 90;
const LIVE_RENEW_MS = 30000;
const MODES: { value: CameraMode; label: string }[] = [
  { value: "auto", label: "Auto" }, { value: "day", label: "Day" }, { value: "night", label: "Night" },
];
const SENSITIVITY: { value: Sensitivity; label: string }[] = [
  { value: "low", label: "Low: large movements close by" },
  { value: "medium", label: "Medium: a person crossing the room" },
  { value: "high", label: "High: small or distant movements" },
];
// What the Pi uses when no percentage is set (sentinel/motion.py).
const DEFAULT_PERCENT: Record<Sensitivity, number> = { low: 3, medium: 1.2, high: 0.4 };
const FIELD_NAMES: Record<string, string> = {
  armed: "alerts on/off", motion_sensitivity: "sensitivity", motion_min_percent: "minimum movement", motion_every_minutes: "pause between alerts", lights_on_motion: "lights", lights_seconds: "lights duration",
  lights_only_at_night: "lights only at night", camera_mode: "day/night mode", pm25_alarm: "PM2.5 alarm",
  pm10_alarm: "PM10 alarm", publish_seconds: "collection frequency", working_period_min: "sensor schedule",
};

const isoOf = (ts: number) => new Date(ts * 1000).toISOString();
const PAGE_SIZE = 24;
/** Midnight of a date field's day ("2026-12-19"), in this browser's time zone, as unix time. */
const midnight = (day: string, plusDays = 0) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d + plusDays).getTime() / 1000;
};
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const stamp = (ts: number) => new Date(ts * 1000).toLocaleString(undefined,
  { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const shortStamp = (ts: number) => new Date(ts * 1000).toLocaleString(undefined,
  { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function Camera({ session, onAuthError }: ViewProps) {
  const view = usePoll<SentinelSettings>(session, "/v1/admin/sentinel/settings", 10000, onAuthError);

  return (
    <div className="stack">
      <div className="split">
        <Live session={session} onAuthError={onAuthError} online={view.data?.status_ts != null ? view.data.online : null} />
        <div className="stack">
          <Controls session={session} onAuthError={onAuthError} view={view.data} error={view.error} reload={view.reload} />
          <AlarmCard session={session} onAuthError={onAuthError} />
        </div>
      </div>
      <Gallery session={session} onAuthError={onAuthError} />
      <AirAlarmList session={session} onAuthError={onAuthError} />
      <SensorAlertList session={session} onAuthError={onAuthError} />
      <OutageList session={session} onAuthError={onAuthError} />
    </div>
  );
}

// ------------------------------------------------------------------------- live view

function Live({ session, onAuthError, online }: { session: Session; onAuthError: () => void; online: boolean | null }) {
  const [on, setOn] = useState(false);
  const [frame, setFrame] = useState<{ url: string; taken: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [, setTick] = useState(0);
  const seq = useRef(0);
  const shown = useRef<string | null>(null); // object URL on screen, freed when replaced or on leaving
  const auth = useRef(onAuthError);
  auth.current = onAuthError;

  const request = useCallback(async (seconds: number) => {
    try {
      await call(session, "/v1/admin/sentinel/live", { method: "POST", body: JSON.stringify({ seconds }) });
      setError(null);
    } catch (e) {
      if (e instanceof AuthError) auth.current();
      else setError((e as Error).message);
    }
  }, [session]);

  // Ask the Pi for frames while the live view is on and this page is visible.
  useEffect(() => {
    if (!on) return;
    const renew = () => { if (document.visibilityState === "visible") request(LIVE_SECONDS); };
    renew();
    const id = setInterval(renew, LIVE_RENEW_MS);
    document.addEventListener("visibilitychange", renew);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", renew);
      request(0);
    };
  }, [on, request]);

  // Fetch the newest frame about once a second (one request at a time).
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let timer: number | undefined;
    const next = async () => {
      try {
        const res = await callRaw(session, `/v1/admin/sentinel/live/frame?after=${seq.current}`);
        if (res.status === 200 && alive) {
          seq.current = Number(res.headers.get("X-Frame-Seq") || 0);
          const taken = Number(res.headers.get("X-Frame-Time") || 0);
          const blob = await res.blob();
          if (alive) {
            const url = URL.createObjectURL(blob);
            if (shown.current) URL.revokeObjectURL(shown.current);
            shown.current = url;
            setFrame({ url, taken });
          }
        }
      } catch (e) {
        if (e instanceof AuthError) { auth.current(); return; }
      }
      setTick((t) => t + 1);
      if (alive) timer = window.setTimeout(next, 1000);
    };
    next();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [on, session]);

  useEffect(() => () => { if (shown.current) URL.revokeObjectURL(shown.current); }, []);

  const age = frame ? Date.now() / 1000 - frame.taken : null;
  const fresh = age != null && age < 10 && frame!.taken >= startedAt - 5;
  let note: string;
  if (!on) note = frame ? `Stopped. Last frame taken ${ago(isoOf(frame.taken))}.` : "The camera is not streaming.";
  else if (fresh) note = "Live: a new frame every second.";
  else if (online === false) note = "The Pi is offline. The live view starts when it is back.";
  else note = "Waiting for the Pi. It checks for requests every 5 seconds; a gateway or Pi waking from sleep can take a minute.";

  return (
    <section className="card">
      <h2>Live view <span className="muted small">only while this tab is open</span></h2>
      <div className="live">
        {frame ? <img src={frame.url} alt="Live view from the Raspberry Pi camera" className={on && !fresh ? "dim" : ""} />
               : <span className="muted small">{on ? "Waiting for the first frame…" : "No live view"}</span>}
        {frame && <span className="stamp">{new Date(frame.taken * 1000).toLocaleTimeString()}</span>}
      </div>
      <div className="row live-actions">
        {on ? <button className="ghost" onClick={() => setOn(false)}>Stop</button>
            : <button onClick={() => { setStartedAt(Date.now() / 1000); setOn(true); }}>Show live view</button>}
        <span className="muted small" role="status">{note}</span>
      </div>
      {error && <p className="error small">{error}</p>}
    </section>
  );
}

// ---------------------------------------------------------------- alert settings

function Controls({ session, onAuthError, view, error, reload }: {
  session: Session; onAuthError: () => void; view: SentinelSettings | null; error: string | null; reload: () => void;
}) {
  const [draft, setDraft] = useState<Partial<PiSettings>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const current: Partial<PiSettings> = { ...(view?.settings ?? {}), ...(view?.pending ?? {}) };
  const value = <K extends keyof PiSettings>(k: K): PiSettings[K] | undefined =>
    (k in draft ? draft[k] : current[k]) as PiSettings[K] | undefined;
  const edit = (changes: Partial<PiSettings>) => setDraft((d) => ({ ...d, ...changes }));

  async function save(changes: Partial<PiSettings>) {
    if (!Object.keys(changes).length) return;
    setSaving(true);
    setMessage(null);
    try {
      await saveSentinelSettings(session, changes);
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !(k in changes))));
      reload();
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setMessage((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const pending = Object.keys(view?.pending ?? {});
  const ch = view?.channels ?? {};
  const cam = view?.camera;
  const armed = value("armed");
  const formFields = ["motion_sensitivity", "motion_min_percent", "motion_every_minutes", "lights_on_motion", "lights_seconds", "lights_only_at_night"] as const;
  const dirty = formFields.some((k) => k in draft);

  return (
    <section className="card controls">
      <h2>
        Movement alerts
        {view && (view.online
          ? <span className="badge sev good">Pi online</span>
          : <span className="badge sev critical">{view.status_ts ? "Pi offline" : "No report"}</span>)}
        {view?.status_ts && <span className="muted small">reported {ago(isoOf(view.status_ts))}</span>}
      </h2>
      {error && <p className="error">{error}</p>}
      {view && !view.status_ts && <p className="muted small">{noReport(view.device_id)}</p>}

      <div className="field">
        <span className="label">Alerts</span>
        <div className="seg" role="group" aria-label="Movement alerts">
          <button className={armed === true ? "active" : ""} aria-pressed={armed === true} disabled={saving || !view}
                  onClick={() => save({ armed: true })}>Armed</button>
          <button className={armed === false ? "active" : ""} aria-pressed={armed === false} disabled={saving || !view}
                  onClick={() => save({ armed: false })}>Off</button>
        </div>
        <span className="muted small">
          {armed === false ? "Movement is ignored; the camera still takes its photos."
            : "A movement saves a photo and a clip, sends Telegram and shows up below. The gateway then flashes the LED strips, if turned on."}
        </span>
      </div>

      <div className="field">
        <span className="label">Day / night</span>
        <div className="seg" role="group" aria-label="Camera mode">
          {MODES.map((m) => (
            <button key={m.value} className={value("camera_mode") === m.value ? "active" : ""}
                    aria-pressed={value("camera_mode") === m.value} disabled={saving || !view}
                    onClick={() => save({ camera_mode: m.value })}>{m.label}</button>
          ))}
        </div>
        {cam?.mode != null && <span className="muted small">Now in {String(cam.mode)} mode{cam.lux != null ? `, ${Number(cam.lux).toFixed(0)} lux` : ""}.</span>}
      </div>

      <form className="controls" onSubmit={(e) => { e.preventDefault(); save(Object.fromEntries(formFields.filter((k) => k in draft).map((k) => [k, draft[k]]))); }}>
        <label>
          Sensitivity
          <select value={value("motion_sensitivity") ?? "medium"} disabled={!view}
                  onChange={(e) => edit({ motion_sensitivity: e.target.value as Sensitivity })}>
            {SENSITIVITY.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </label>
        <label>
          Take a picture when at least this much of it moves (%)
          <input type="number" min={0.1} max={45} step={0.1} disabled={!view} value={value("motion_min_percent") ?? ""}
                 placeholder={String(DEFAULT_PERCENT[value("motion_sensitivity") ?? "medium"])}
                 onChange={(e) => edit({ motion_min_percent: e.target.value === "" ? null : Number(e.target.value) })} />
          <span className="muted small">Raise it to get fewer pictures. It is the number shown under each one.
            Empty: the sensitivity decides.</span>
        </label>
        <label>
          Take at most one picture every (minutes)
          <input type="number" min={0} max={1440} step={1} required disabled={!view} value={value("motion_every_minutes") ?? 10}
                 onChange={(e) => edit({ motion_every_minutes: Number(e.target.value) })} />
          <span className="muted small">Movements in between are ignored: no picture, message or lights. 0: no pause.</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={value("lights_on_motion") ?? true} disabled={!view}
                 onChange={(e) => edit({ lights_on_motion: e.target.checked })} />
          Flash the LED strips on a movement
        </label>
        <div className="row inline-fields">
          <label>
            Flash for (seconds)
            <input type="number" min={5} max={7200} step={1} value={value("lights_seconds") ?? 180} disabled={!view}
                   onChange={(e) => edit({ lights_seconds: Number(e.target.value) })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={value("lights_only_at_night") ?? false} disabled={!view}
                   onChange={(e) => edit({ lights_only_at_night: e.target.checked })} />
            Only at night
          </label>
        </div>
        <div className="row">
          <button type="submit" disabled={!dirty || saving}>{saving ? "Sending…" : "Save"}</button>
          {dirty && <button type="button" className="ghost" onClick={() => setDraft({})}>Undo</button>}
        </div>
      </form>

      {message && <p className="error small">{message}</p>}
      {pending.length > 0 && (
        <p className="muted small" role="status">
          {view?.online ? "Waiting for the Pi to apply: " : "The Pi is offline. It applies these when it is back: "}
          {pending.map((k) => FIELD_NAMES[k] ?? k).join(", ")}
          {view?.pending_since ? ` (sent ${ago(isoOf(view.pending_since))})` : ""}.
        </p>
      )}
      {view && (
        <p className="muted small">
          Telegram {ch.telegram ? "set up" : "not set up"} ·{" "}
          photos to the gateway {ch.gateway ? "on" : "not set up"}
          {ch.motion_detection === false && " · motion detection is off on the Pi (MOTION_DETECTION)"}
          {cam?.last_motion ? ` · last movement ${ago(String(cam.last_motion))}` : ""}
        </p>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------- alarm lights

const ALARM_TEST_SECONDS = 10;
const SOURCES: Record<string, string> = { sentinel: "a movement", dashboard: "a test from this dashboard" };
const STRIP_NAMES: Record<string, string> = { drago: "Drago's LED strip" };
const clockOf = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function AlarmCard({ session, onAuthError }: { session: Session; onAuthError: () => void }) {
  const poll = usePoll<AlarmLights>(session, "/v1/lights", 5000, onAuthError);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [state, setState] = useState<{ data: AlarmLights; at: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (poll.data) setState({ data: poll.data, at: Date.now() }); }, [poll.data]);
  const data = state?.data ?? null;
  const left = data?.alarm ? Math.max(0, data.alarm.seconds_left - (now - (state?.at ?? now)) / 1000) : 0;
  const active = left > 0;
  useEffect(() => {
    if (!data?.alarm) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [data?.alarm]);

  async function send(body: { alarm: boolean; seconds?: number }) {
    setBusy(true);
    setMessage(null);
    try {
      const view = await call<AlarmLights>(session, "/v1/admin/lights", { method: "POST", body: JSON.stringify(body) });
      setState({ data: view, at: Date.now() });
      setNow(Date.now());
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const strips = data?.strips ?? [];
  const listening = strips.filter((s) => !s.away);
  const last = data?.last;
  return (
    <section className="card controls">
      <h2>
        Alarm lights
        {data && (active ? <span className="badge sev critical">Flashing</span> : <span className="badge sev good">Off</span>)}
      </h2>
      {(poll.error || message) && <p className="error">{message ?? poll.error}</p>}
      <div className="alarm-row">
        <span className={`alarm-lamp${active ? " on" : ""}`} aria-hidden="true" />
        <p>
          {active && data?.alarm
            ? <>Flashing white and red for another <strong>{mmss(left)}</strong>, after {SOURCES[data.alarm.source ?? ""] ?? "a request"}
                {data.alarm.started ? ` at ${clockOf(data.alarm.started)}` : ""}.</>
            : <>On a movement, the LED strips that check in with the gateway flash white and red.
                {last?.started ? ` Last alarm at ${clockOf(last.started)}, after ${SOURCES[last.source ?? ""] ?? "a request"}${last.stopped_by ? ", stopped by hand" : ""}.` : ""}</>}
        </p>
      </div>
      <div className="row">
        <button disabled={busy || !data} onClick={() => send({ alarm: true, seconds: ALARM_TEST_SECONDS })}>
          {busy ? "Sending…" : `Test for ${ALARM_TEST_SECONDS} s`}
        </button>
        <button className="ghost" disabled={busy || !active} onClick={() => send({ alarm: false })}>Stop</button>
      </div>
      {data && (
        <p className="muted small">
          {listening.length
            ? listening.map((s) => `${STRIP_NAMES[s.name] ?? s.name} checked in ${ago(s.seen)}`).join(" · ")
            : strips.length
              ? `${strips.map((s) => STRIP_NAMES[s.name] ?? s.name).join(", ")} last checked in ${ago(strips[0].seen)}: it may be off or offline.`
              : "No LED strip has checked in since the gateway started. Drago needs its latest update."}
        </p>
      )}
    </section>
  );
}

// -------------------------------------------------------------------------- gallery

function Gallery({ session, onAuthError }: { session: Session; onAuthError: () => void }) {
  const [hours, setHours] = useState(168);
  // Set while searching by date; an empty "to" means that one day.
  const [dates, setDates] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [page, setPage] = useState(0);
  const last = dates.to || dates.from;
  const typing = [dates.from, dates.to].some((d) => d && d < "2020");  // the year is half typed
  const badDates = typing || (!!dates.from && last < dates.from);
  const period = dates.from ? `start=${midnight(dates.from)}&end=${midnight(last, 1)}` : `hours=${hours}`;
  const poll = usePoll<{ alerts: MotionAlert[]; total: number }>(session,
    badDates ? null : `/v1/admin/sentinel/alerts?${period}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`, 30000, onAuthError);
  // The open photo is tracked by id, so a new alert arriving does not swap it for another.
  const [openId, setOpenId] = useState<string | null>(null);
  const { error, stale } = poll;
  const alerts = poll.data?.alerts ?? null;
  const list = alerts ?? [];
  const open = openId ? list.findIndex((a) => a.alert_id === openId) : -1;
  const total = poll.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useEffect(() => { if (poll.data && !stale && page >= pages) setPage(pages - 1); }, [poll.data, stale, page, pages]);

  const dayName = (day: string) => new Date(midnight(day) * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const label = !dates.from ? `in the last ${RANGES.find((r) => r.hours === hours)!.label}`
    : last === dates.from ? `on ${dayName(dates.from)}` : `from ${dayName(dates.from)} to ${dayName(last)}`;
  function choose(next: { hours?: number; from?: string; to?: string }) {
    if (next.hours) setHours(next.hours);
    setDates(next.hours ? { from: "", to: "" } : { from: next.from ?? dates.from, to: next.to ?? dates.to });
    setPage(0);
    setOpenId(null);
  }

  return (
    <section className="card">
      <h2>Movement alerts <span className="muted small">{alerts && !stale ? `${total} ${label}` : badDates ? "" : "loading…"}</span></h2>
      <div className="row ranges gallery-search">
        <div className="row" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r.hours} className={!dates.from && r.hours === hours ? "tab active" : "tab"}
                    onClick={() => choose({ hours: r.hours })}>{r.label}</button>
          ))}
        </div>
        <label>From <input type="date" value={dates.from} max={today()} onChange={(e) => choose(e.target.value ? { from: e.target.value } : { from: "", to: "" })} /></label>
        <label>To <input type="date" value={dates.to} min={dates.from} max={today()} disabled={!dates.from}
                         onChange={(e) => choose({ to: e.target.value })} /></label>
        {dates.from && <button className="ghost" onClick={() => choose({ from: "", to: "" })}>Clear dates</button>}
      </div>
      {badDates && !typing && <p className="error">"To" is before "From".</p>}
      {error && <p className="error">{error}</p>}
      {alerts && list.length === 0 && <p className="muted">No movement in this period.</p>}
      <ul className={stale ? "gallery refreshing" : "gallery"}>
        {list.map((a) => (
          <li key={a.alert_id}>
            <button className="shot" onClick={() => setOpenId(a.alert_id)} aria-label={`Open the photo of ${stamp(a.ts)}`}>
              <Photo src={a.thumb_url ? gatewayUrl(session, a.thumb_url) : null} />
              <span><strong>{shortStamp(a.ts)}</strong></span>
              <span className="muted small">{describe(a)}</span>
            </button>
          </li>
        ))}
      </ul>
      {total > PAGE_SIZE && (
        <nav className="row pager" aria-label="Pages of movement alerts">
          <button className="ghost" disabled={page === 0} onClick={() => setPage(0)}>First</button>
          <button className="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</button>
          <span className="muted small" role="status">Page {page + 1} of {pages}</span>
          <button className="ghost" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Older</button>
          <button className="ghost" disabled={page >= pages - 1} onClick={() => setPage(pages - 1)}>Last</button>
        </nav>
      )}
      {open >= 0 && (
        <Lightbox session={session} alerts={list} index={open} onIndex={(i) => setOpenId(list[i].alert_id)}
                  onClose={() => setOpenId(null)} />
      )}
    </section>
  );
}

// ------------------------------------------------------------------------- air alarms

const PM_NAMES: Record<string, string> = { pm25: "PM2.5", pm10: "PM10" };
const µg = (v: number | null | undefined) => (v == null ? "—" : `${v.toFixed(1)} µg/m³`);

/** The PM alarms, each with the photo the camera took when it started. */
function AirAlarmList({ session, onAuthError }: { session: Session; onAuthError: () => void }) {
  const list = usePoll<{ alarms: PmAlarm[] }>(session, "/v1/admin/sentinel/alarms?days=30", 60000, onAuthError);
  const alarms = list.data?.alarms ?? [];
  const now = Date.now() / 1000;
  return (
    <section className="card">
      <h2>Air alarms <span className="muted small">{list.data ? `${alarms.length} in the last 30 days` : "loading…"}</span></h2>
      {list.error && <p className="error">{list.error}</p>}
      {list.data && alarms.length === 0 && (
        <p className="muted">No PM alarms in the last 30 days. Set the thresholds in the Air tab.</p>
      )}
      <ul className="alarm-list">
        {alarms.map((a) => {
          const name = a.label ?? PM_NAMES[a.metric] ?? a.metric;
          return (
            <li key={a.id}>
              {a.image_url
                ? <a className="alarm-photo" href={gatewayUrl(session, a.image_url)} target="_blank" rel="noopener"
                     aria-label={`Photo at the start of the ${name} alarm`}>
                    <Photo src={a.thumb_url ? gatewayUrl(session, a.thumb_url) : null} />
                  </a>
                : <span className="alarm-photo"><span className="nophoto">No photo</span></span>}
              <div>
                <strong>{name} alarm</strong>{" "}
                {a.active ? <span className="badge sev high">ongoing, now {µg(a.value)}</span>
                  : <span className="badge sev good">ended</span>}
                <div className="small">{stamp(a.start)}{a.end && !a.active ? ` → ${shortStamp(a.end)}` : ""}
                  {" · "}{duration(((a.active ? now : a.end ?? now) - a.start) / 60)}</div>
                <div className="muted small">Peak {µg(a.peak)} · alarm at {µg(a.threshold)}
                  {a.photo_mode ? ` · ${a.photo_mode} photo` : ""}</div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SensorAlertList({ session, onAuthError }: { session: Session; onAuthError: () => void }) {
  const list = usePoll<{ alerts: SensorAlert[] }>(session, "/v1/admin/sentinel/sensor-alerts?days=30", 60000, onAuthError);
  const alerts = list.data?.alerts ?? [];
  const now = Date.now() / 1000;
  return (
    <section className="card">
      <h2>Air sensor problems <span className="muted small">{list.data ? `${alerts.length} in the last 30 days` : "loading…"}</span></h2>
      {list.error && <p className="error">{list.error}</p>}
      {list.data && alerts.length === 0 && <p className="muted">None: not unplugged, swapped or silent.</p>}
      <ul className="alarm-list">
        {alerts.map((a) => (
          <li key={a.id}>
            {a.image_url
              ? <a className="alarm-photo" href={gatewayUrl(session, a.image_url)} target="_blank" rel="noopener"
                   aria-label={`Photo taken when the air sensor was ${a.problem}`}>
                  <Photo src={a.thumb_url ? gatewayUrl(session, a.thumb_url) : null} />
                </a>
              : <span className="alarm-photo"><span className="nophoto">No photo</span></span>}
            <div>
              <strong>{a.label}</strong>{" "}
              {a.active ? <span className="badge sev critical">ongoing</span> : <span className="badge sev good">ended</span>}
              <div className="small">{stamp(a.start)}{a.end && !a.active ? ` → ${shortStamp(a.end)}` : ""}
                {" · "}{duration(((a.active ? now : a.end ?? now) - a.start) / 60)}</div>
              {a.detail && <div className="muted small">{a.detail}</div>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const CAUSES = {
  restarted: "The Pi had restarted: it was off, without power or frozen.",
  connection: "The Pi had kept running: only its connection was gone.",
};

function OutageList({ session, onAuthError }: { session: Session; onAuthError: () => void }) {
  const list = usePoll<{ outages: Outage[]; telegram: boolean; offline_minutes: number }>(
    session, "/v1/admin/sentinel/outages?days=90", 60000, onAuthError);
  const [test, setTest] = useState<{ text: string; failed?: boolean } | null>(null);
  const outages = list.data?.outages ?? [];
  const now = Date.now() / 1000;

  async function sendTest() {
    setTest({ text: "Sending…" });
    try {
      await call(session, "/v1/admin/sentinel/outages/test", { method: "POST" });
      setTest({ text: "Sent: check Telegram." });
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setTest({ text: (e as Error).message, failed: true });
    }
  }

  return (
    <section className="card">
      <h2>Pi offline <span className="muted small">{list.data ? `${outages.length} in the last 90 days` : "loading…"}</span></h2>
      {list.error && <p className="error">{list.error}</p>}
      {list.data && (list.data.telegram
        ? <div className="row pager-start">
            <span className="small">You get a Telegram message after {list.data.offline_minutes} minutes without the Pi.</span>
            <button className="ghost" onClick={sendTest}>Send a test</button>
          </div>
        : <p className="small"><span className="badge sev high">No message</span> Telegram is not set up on the gateway:
            add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in Render.</p>)}
      {test && <p className={test.failed ? "error small" : "muted small"} role="status">{test.text}</p>}
      {list.data && outages.length === 0 && <p className="muted">No outage recorded.</p>}
      <ul className="alarm-list no-photo">
        {outages.map((o) => (
          <li key={o.id}>
            <div>
              <strong>{duration(((o.active ? now : o.end ?? now) - o.start) / 60)}</strong>{" "}
              {o.active ? <span className="badge sev critical">offline now</span> : <span className="badge sev good">back</span>}
              <div className="small">{stamp(o.start)}{o.end ? ` → ${shortStamp(o.end)}` : ""}</div>
              {o.cause && <div className="muted small">{CAUSES[o.cause]}</div>}
              {o.home === "silent" && <div className="muted small">Drago was silent too: probably the home's power or internet.</div>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function describe(a: MotionAlert): string {
  const bits = [a.mode === "night" ? "night" : "day"];
  if (a.score != null) bits.push(`${a.score}% of the picture moved`);
  if (a.duration) bits.push(`${Math.round(a.duration)} s`);
  return bits.join(" · ");
}

/** A photo that may not be uploaded yet: the alert reaches Cosmos DB and the photo the gateway separately. */
function Photo({ src, full = false }: { src: string | null; full?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) {
    return <span className="nophoto">{src ? "Photo not uploaded yet" : "No photo"}</span>;
  }
  return <img src={src} alt={full ? "Photo of the movement" : ""} loading={full ? "eager" : "lazy"}
              onError={() => setFailed(src)} />;
}

function Lightbox({ session, alerts, index, onIndex, onClose }: {
  session: Session; alerts: MotionAlert[]; index: number; onIndex: (i: number) => void; onClose: () => void;
}) {
  const a = alerts[index];
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (e.key === "ArrowRight" && index < alerts.length - 1) onIndex(index + 1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [index, alerts.length, onClose, onIndex]);

  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="Movement photo"
         onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <figure>
        <Photo src={a.image_url ? gatewayUrl(session, a.image_url) : null} full />
        <figcaption>
          <strong>{stamp(a.ts)}</strong>
          <span>{describe(a)}</span>
          <span>{a.clip ? "Clip recorded on the Pi (sent to Telegram)" : a.recording ? "Clip being recorded" : ""}</span>
          <span className="nav">
            <button className="ghost" disabled={index === 0} onClick={() => onIndex(index - 1)} aria-label="Newer">←</button>
            <button className="ghost" disabled={index === alerts.length - 1} onClick={() => onIndex(index + 1)} aria-label="Older">→</button>
            <button ref={closeRef} onClick={onClose}>Close</button>
          </span>
        </figcaption>
      </figure>
    </div>
  );
}
