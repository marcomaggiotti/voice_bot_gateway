import { ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import type { Access } from "./App";
import {
  AlarmLights, AuthError, CameraMode, MotionAlert, PiSettings, SentinelSettings, Sensitivity, call, noReport, saveSentinelSettings,
} from "./api";
import { ago, usePoll } from "./hooks";

const isoOf = (ts: number) => new Date(ts * 1000).toISOString();

// ------------------------------------------------------------------ settings that save themselves

const SAVE_AFTER_MS = 700; // a slider that is being moved is sent once, when it rests
const SAVED_SHOWN_MS = 4000;

export type PiControls = {
  view: SentinelSettings | null;
  value: <K extends keyof PiSettings>(key: K) => PiSettings[K] | undefined;
  change: (changes: Partial<PiSettings>) => void;
  state: "idle" | "saving" | "saved";
  error: string | null;
};

/** The Pi's settings. A change shows at once and is saved a moment later; one that is refused is undone. */
export function usePiSettings({ session, onAuthError }: Access, view: SentinelSettings | null, reload: () => Promise<void>): PiControls {
  const [draft, setDraft] = useState<Partial<PiSettings>>({});
  const [state, setState] = useState<PiControls["state"]>("idle");
  const [error, setError] = useState<string | null>(null);
  const unsent = useRef<Partial<PiSettings>>({});
  const timer = useRef<number | undefined>(undefined);
  const auth = useRef(onAuthError);
  auth.current = onAuthError;

  const send = useCallback(async () => {
    window.clearTimeout(timer.current);
    const changes = unsent.current;
    if (!Object.keys(changes).length) return;
    unsent.current = {};
    let failed: string | null = null;
    try {
      await saveSentinelSettings(session, changes);
      await reload();
    } catch (e) {
      if (e instanceof AuthError) { auth.current(); return; }
      failed = (e as Error).message;
    }
    // What was changed again in the meantime is still to be sent.
    setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !(k in changes) || k in unsent.current)));
    setError(failed);
    setState(Object.keys(unsent.current).length ? "saving" : failed ? "idle" : "saved");
  }, [session, reload]);

  const change = useCallback((changes: Partial<PiSettings>) => {
    unsent.current = { ...unsent.current, ...changes };
    setDraft((d) => ({ ...d, ...changes }));
    setState("saving");
    setError(null);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(send, SAVE_AFTER_MS);
  }, [send]);

  useEffect(() => () => { void send(); }, [send]); // leaving the page right after a change
  useEffect(() => {
    if (state !== "saved") return;
    const id = window.setTimeout(() => setState("idle"), SAVED_SHOWN_MS);
    return () => window.clearTimeout(id);
  }, [state]);

  const current: Partial<PiSettings> = { ...(view?.settings ?? {}), ...(view?.pending ?? {}), ...draft };
  return { view, value: (key) => current[key] as never, change, state, error };
}

const FIELD_NAMES: Record<string, string> = {
  armed: "alerts on or off", motion_sensitivity: "sensitivity", motion_min_percent: "how much must move", motion_every_minutes: "the pause",
  camera_mode: "day or night", pm25_alarm: "PM2.5 alarm", pm10_alarm: "PM10 alarm", publish_seconds: "collection frequency",
  working_period_min: "sensor schedule",
};

/** Whether the last change has arrived. The Pi asks for its settings every few seconds. */
function SaveState({ pi }: { pi: PiControls }) {
  const { view, state, error } = pi;
  const pending = Object.keys(view?.pending ?? {}).map((k) => FIELD_NAMES[k] ?? k).join(", ");
  const text = error ? null : state === "saving" ? "Saving…"
    : pending ? (view?.online ? `Saved. Waiting for the Pi to apply: ${pending}.` : `Saved. The Pi applies this when it is back online: ${pending}.`)
    : state === "saved" ? "Saved." : "Changes are saved automatically.";
  return (
    <p className="small save-state" role="status">
      {error ? <span className="error">Not saved, so the old value is back: {error}</span> : <span className="muted">{text}</span>}
    </p>
  );
}

// ------------------------------------------------------------------------------- form parts

function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="switch" disabled={disabled} onClick={() => onChange(!on)}>
      <span className="switch-label">{label}</span>
      <span className="muted small">{on ? "On" : "Off"}</span>
      <span className="switch-track" aria-hidden="true"><span /></span>
    </button>
  );
}

function Setting({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div className="setting" role="group" aria-labelledby={id}>
      <span className="label" id={id}>{label}</span>
      {children}
      {hint && <span className="muted small">{hint}</span>}
    </div>
  );
}

type Option<T> = { value: T; label: string };

function Choice<T extends string | number | boolean>({ options, value, disabled, onChange, children }: {
  options: Option<T>[]; value: T | undefined; disabled?: boolean; onChange: (value: T) => void; children?: ReactNode;
}) {
  return (
    <div className="options">
      {options.map((o) => (
        <button type="button" key={String(o.value)} className={o.value === value ? "option active" : "option"}
                aria-pressed={o.value === value} disabled={disabled} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
      {children}
    </div>
  );
}

/** A number that counts once it is complete: on Enter, or on leaving the field. */
function NumberBox({ label, unit, value, min, max, step = 1, disabled, focus, onChange }: {
  label: string; unit: string; value: number; min: number; max: number; step?: number; disabled?: boolean; focus?: boolean; onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null); // while typing
  const n = Number(text);
  const bad = text !== null && (text.trim() === "" || !(n >= min && n <= max));
  const commit = () => {
    if (text !== null && !bad) {
      const rounded = Number((Math.round(n / step) * step).toFixed(1));
      if (rounded !== value) onChange(Math.max(min, rounded));
    }
    setText(null);
  };
  return (
    <span className="number-box">
      <input type="number" inputMode="decimal" aria-label={label} aria-invalid={bad} title={`${min} to ${max}`} min={min} max={max} step={step}
             disabled={disabled} autoFocus={focus} value={text ?? value} onChange={(e) => setText(e.target.value)} onBlur={commit}
             onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
      <span className="muted">{unit}</span>
      {bad && <span className="error small">{min} to {max}</span>}
    </span>
  );
}

/** The usual values as buttons, and any other one behind "Other". */
function Amount({ label, options, value, unit, min, max, disabled, onChange }: {
  label: string; options: Option<number>[]; value: number; unit: string; min: number; max: number; disabled?: boolean; onChange: (value: number) => void;
}) {
  const [asked, setAsked] = useState(false);
  const other = asked || !options.some((o) => o.value === value);
  return (
    <Choice options={options} value={other ? undefined : value} disabled={disabled} onChange={(v) => { setAsked(false); onChange(v); }}>
      {other ? <NumberBox label={label} unit={unit} value={value} min={min} max={max} disabled={disabled} focus={asked} onChange={onChange} />
        : <button type="button" className="option" disabled={disabled} onClick={() => setAsked(true)}>Other…</button>}
    </Choice>
  );
}

// ------------------------------------------------------------------------- movement alerts

// Small numbers matter most, so the slider has more room for them.
const PERCENTS = [0.2, 0.4, 0.6, 0.8, 1, 1.5, 2, 3, 4, 5, 7, 10, 12, 15, 20, 25, 30, 35, 40, 45];
// What the Pi uses when no percentage is set (sentinel/motion.py).
const AUTOMATIC: Record<Sensitivity, number> = { low: 3, medium: 1.2, high: 0.4 };
const SENSITIVITY: Option<Sensitivity>[] = [
  { value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" },
];
const NOTICES: Record<Sensitivity, string> = {
  low: "Notices only clear changes, such as a person close by.",
  medium: "Notices a person crossing the room.",
  high: "Also notices faint changes: far away, or in poor light.",
};
const PAUSES: Option<number>[] = [
  { value: 0, label: "None" }, { value: 1, label: "1 min" }, { value: 5, label: "5 min" }, { value: 10, label: "10 min" },
  { value: 30, label: "30 min" }, { value: 60, label: "1 h" },
];
const RECENT = 50;

export function MovementAlerts({ session, onAuthError, pi, lights, error }: Access & { pi: PiControls; lights: Lights; error: string | null }) {
  const { view, value, change } = pi;
  const on = value("armed") ?? false;
  const sensitivity = value("motion_sensitivity") ?? "medium";
  const chosen = value("motion_min_percent");
  const percent = chosen ?? AUTOMATIC[sensitivity];
  const pause = value("motion_every_minutes") ?? 10;
  const ch = view?.channels ?? {};
  const flash = value("lights_on_motion") ?? true;
  const unplugged = lights.data != null && !lights.data.strips.some((s) => !s.away);
  const lastMotion = view?.camera?.last_motion;
  const recent = usePoll<{ alerts: MotionAlert[] }>(session, `/v1/admin/sentinel/alerts?hours=720&limit=${RECENT}`, 60_000, onAuthError);
  const scores = (recent.data?.alerts ?? []).flatMap((a) => (a.score == null ? [] : [a.score]));

  return (
    <section className="card panel">
      <h2>
        Movement alerts
        {view && (view.online ? <span className="badge sev good">Pi online</span>
          : <span className="badge sev critical">{view.status_ts ? "Pi offline" : "No report"}</span>)}
        {view?.status_ts && !view.online && <span className="muted small">last report {ago(isoOf(view.status_ts))}</span>}
      </h2>
      {error && <p className="error">{error}</p>}
      {view && !view.status_ts && <p className="muted small">{noReport(view.device_id)}</p>}
      {ch.motion_detection === false && <p className="notice">Motion detection is turned off on the Pi itself (MOTION_DETECTION), so there are no alerts.</p>}

      <Switch label="Alert me on movement" on={on} disabled={!view} onChange={(armed) => change({ armed })} />

      {!view ? !error && <p className="muted small">Loading…</p> : !on ? (
        <p className="muted small">Movement is ignored: no pictures, messages or lights.</p>
      ) : (
        <>
          <ul className="actions" aria-label="What happens on a movement">
            <Action ok={ch.gateway !== false}>{ch.gateway === false ? "Photo stays on the Pi" : "Photo in the gallery"}</Action>
            <Action ok={!!ch.telegram}>{ch.telegram ? "Telegram message" : "Telegram not set up"}</Action>
            <Action ok={flash && !unplugged}>{!flash ? "Lights off" : unplugged ? "Lights not connected" : "Lights flash"}</Action>
          </ul>
          <Setting label="How much of the picture must move" hint={<Preview percent={percent} scores={scores} />}>
            <div className="slider">
              <input type="range" aria-label="How much of the picture must move" aria-valuetext={`${percent}%`} min={0} max={PERCENTS.length - 1}
                     step={1} value={nearest(percent)} onChange={(e) => change({ motion_min_percent: PERCENTS[Number(e.target.value)] })} />
              <NumberBox label="Percentage of the picture" unit="%" value={percent} min={0.1} max={45} step={0.1}
                         onChange={(n) => change({ motion_min_percent: n })} />
              <span className="slider-ends muted small" aria-hidden="true"><span>more pictures</span><span>fewer pictures</span></span>
            </div>
          </Setting>
          <Setting label="Pause between two alerts" hint={pause ? "Movements during the pause are ignored." : "Every movement gives an alert."}>
            <Amount label="Pause in minutes" unit="min" options={PAUSES} value={pause} min={0} max={1440} onChange={(n) => change({ motion_every_minutes: n })} />
          </Setting>
          <Setting label="Sensitivity" hint={NOTICES[sensitivity]}>
            <Choice options={SENSITIVITY} value={sensitivity} onChange={(s) => change({ motion_sensitivity: s })} />
          </Setting>
          {chosen != null && (
            <button type="button" className="link small" onClick={() => change({ motion_min_percent: null })}>
              Let the sensitivity decide how much must move ({AUTOMATIC[sensitivity]}%)
            </button>
          )}
        </>
      )}
      {view && <SaveState pi={pi} />}
      {lastMotion != null && <p className="muted small">Last movement {ago(String(lastMotion))}</p>}
    </section>
  );
}

const Action = ({ ok, children }: { ok: boolean; children: ReactNode }) =>
  <li className={ok ? "ok" : ""}><span aria-hidden="true">{ok ? "✓" : "–"}</span> {children}</li>;

const nearest = (percent: number) =>
  PERCENTS.reduce((best, p, i) => (Math.abs(p - percent) < Math.abs(PERCENTS[best] - percent) ? i : best), 0);

/** What the percentage means, shown on the pictures taken so far. */
function Preview({ percent, scores }: { percent: number; scores: number[] }) {
  if (scores.length < 3) return <>The percentage is shown under each picture in the gallery.</>;
  const kept = scores.filter((s) => s >= percent).length;
  if (kept === scores.length) return <>All of your last {scores.length} pictures reach {percent}%. Smaller movements would add more.</>;
  return <><strong>{kept} of your last {scores.length} pictures</strong> reach {percent}%.</>;
}

// ------------------------------------------------------------------------------ day / night

const MODES: Option<CameraMode>[] = [{ value: "auto", label: "Auto" }, { value: "day", label: "Day" }, { value: "night", label: "Night" }];

export function DayNight({ pi }: { pi: PiControls }) {
  const cam = pi.view?.camera;
  const mode = pi.value("camera_mode");
  const now = cam?.mode != null ? `Now in ${String(cam.mode)} mode` : null;
  return (
    <Setting label="Day or night picture"
             hint={now && `${now}${cam?.lux != null ? `, ${Number(cam.lux).toFixed(0)} lux` : ""}.${mode === "auto" ? " It changes with the light." : ""}`}>
      <Choice options={MODES} value={mode} disabled={!pi.view} onChange={(m) => pi.change({ camera_mode: m })} />
    </Setting>
  );
}

// ----------------------------------------------------------------------------- alarm lights

const TEST_SECONDS = 10;
const SOURCES: Record<string, string> = { sentinel: "a movement", dashboard: "a test from this dashboard" };
const STRIP_NAMES: Record<string, string> = { drago: "Drago's LED strip" };
const stripName = (name: string) => STRIP_NAMES[name] ?? name;
const FLASH_FOR: Option<number>[] = [
  { value: 5, label: "5 s" }, { value: 10, label: "10 s" }, { value: 30, label: "30 s" }, { value: 60, label: "1 min" }, { value: 180, label: "3 min" },
];
const FLASH_WHEN: Option<boolean>[] = [{ value: false, label: "Day and night" }, { value: true, label: "Only at night" }];
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The alarm lights as the gateway tells them, with the seconds left counted down here. */
export function useLights({ session, onAuthError }: Access) {
  const poll = usePoll<AlarmLights>(session, "/v1/lights", 5000, onAuthError);
  const [state, setState] = useState<{ data: AlarmLights; at: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const show = (data: AlarmLights) => { setState({ data, at: Date.now() }); setNow(Date.now()); };
  useEffect(() => { if (poll.data) show(poll.data); }, [poll.data]);
  const alarm = state?.data.alarm;
  useEffect(() => {
    if (!alarm) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [alarm]);

  async function send(body: { alarm: boolean; seconds?: number }) {
    setBusy(true);
    setMessage(null);
    try {
      show(await call<AlarmLights>(session, "/v1/admin/lights", { method: "POST", body: JSON.stringify(body) }));
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const left = alarm ? Math.max(0, alarm.seconds_left - (now - (state?.at ?? now)) / 1000) : 0;
  return { data: state?.data ?? null, left, busy, send, error: message ?? poll.error };
}

export type Lights = ReturnType<typeof useLights>;

export function AlarmLightsCard({ pi, lights }: { pi: PiControls; lights: Lights }) {
  const { data, left, busy, send, error } = lights;
  const { view, value, change } = pi;
  const on = value("lights_on_motion") ?? true;
  const flashing = left > 0;
  const strips = data?.strips ?? [];
  const ready = strips.filter((s) => !s.away);
  const last = data?.last;
  return (
    <section className="card panel">
      <h2>
        Alarm lights
        {data && (flashing ? <span className="badge sev critical">Flashing</span>
          : ready.length ? <span className="badge sev good">Ready</span> : <span className="badge sev medium">Not connected</span>)}
      </h2>
      {error && <p className="error">{error}</p>}
      {data && !ready.length && (
        <p className="notice">
          {strips.length
            ? <>{strips.map((s) => stripName(s.name)).join(", ")} last asked the gateway {ago(strips[0].seen)}, so <strong>nothing will flash</strong>.
                Check that it is on and connected.</>
            : <>No LED strip has asked the gateway since it started, so <strong>nothing will flash</strong>.</>}
        </p>
      )}
      <Switch label="Flash white and red on movement" on={on} disabled={!view} onChange={(v) => change({ lights_on_motion: v })} />
      {view && on && (
        <>
          <Setting label="Flash for">
            <Amount label="Seconds to flash" unit="s" options={FLASH_FOR} value={value("lights_seconds") ?? 180} min={5} max={7200}
                    onChange={(n) => change({ lights_seconds: n })} />
          </Setting>
          <Setting label="When">
            <Choice options={FLASH_WHEN} value={value("lights_only_at_night") ?? false} onChange={(v) => change({ lights_only_at_night: v })} />
          </Setting>
        </>
      )}
      <div className="lights-test">
        <span className={`alarm-lamp${flashing ? " on" : ""}`} aria-hidden="true" />
        {flashing && data?.alarm ? (
          <>
            <span role="status">Another <strong>{mmss(left)}</strong>, after {SOURCES[data.alarm.source ?? ""] ?? "a request"}</span>
            <button disabled={busy} onClick={() => send({ alarm: false })}>Stop now</button>
          </>
        ) : (
          <>
            <span className="muted small">{last?.started ? `Last flashed ${ago(last.started)}, after ${SOURCES[last.source ?? ""] ?? "a request"}` : "Not flashed since the gateway started"}</span>
            <button className="ghost" disabled={busy || !data} onClick={() => send({ alarm: true, seconds: TEST_SECONDS })}>
              {busy ? "Sending…" : `Test for ${TEST_SECONDS} s`}
            </button>
          </>
        )}
      </div>
      {ready.length > 0 && <p className="muted small">Connected: {ready.map((s) => stripName(s.name)).join(", ")}</p>}
    </section>
  );
}
