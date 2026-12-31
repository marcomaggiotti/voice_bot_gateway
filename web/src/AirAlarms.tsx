// The alarms and peaks of the fine dust, and from which values on there is one.
import { FormEvent, ReactNode, useMemo, useState } from "react";
import type { Access } from "./App";
import { NAMES, fmt, parseNumber } from "./Air";
import { AuthError, Device, Metric, PmAlarm, SentinelSettings, gatewayUrl, saveSentinelSettings } from "./api";
import { duration, usePoll } from "./hooks";
import Pager from "./Pager";
import { inGallery, nameOf } from "./pictures";
import { preferred } from "./sensors";

/** Of one of the devices with an air sensor. */
export default function AirAlarms({ session, onAuthError, sensors }: Access & { sensors: Device[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  const name = (sensors.find((d) => d.name === picked) ?? preferred(sensors))?.name;
  const scoped = useMemo(() => ({ ...session, device: name }), [session, name]);
  if (!name) return null;
  const choice = sensors.length > 1 && (
    <select aria-label="Air sensor of" value={name} onChange={(e) => setPicked(e.target.value)}>
      {sensors.map((d) => <option key={d.name}>{d.name}</option>)}
    </select>
  );
  return <Alarms key={name} session={scoped} onAuthError={onAuthError} choice={choice} />;
}

const LIMITS = ["pm25_alarm", "pm10_alarm", "pm_photo"] as const;
type Limit = (typeof LIMITS)[number];
const LIMIT_NAMES: Record<Limit, string> = { pm25_alarm: "PM2.5 alarm at", pm10_alarm: "PM10 alarm at", pm_photo: "Photo of a peak from" };

const ALARMS_PER_PAGE = 10;
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** Alarm thresholds (sent to the Pi, which raises the alarms) and the list of alarms. */
function Alarms({ session, onAuthError, choice }: Access & { choice: ReactNode }) {
  const { data: view, error, reload } = usePoll<SentinelSettings>(session, "/v1/admin/sentinel/settings", 30_000, onAuthError);
  const list = usePoll<{ alarms: PmAlarm[] }>(session, "/v1/admin/sentinel/alarms?days=30&peaks=true", 60000, onAuthError);
  const [draft, setDraft] = useState<Partial<Record<Limit, string>>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const effective = { ...(view?.settings ?? {}), ...(view?.pending ?? {}) };
  const limits = LIMITS.filter((m) => m !== "pm_photo" || effective.pm_photo !== undefined); // an older Pi has no such limit
  const current = Object.fromEntries(LIMITS.map((m) => [m, effective[m] ?? null])) as Record<Limit, number | null>;
  const shown = (m: Limit) => draft[m] ?? (current[m] == null ? "" : String(current[m]));
  const pending = Object.keys(view?.pending ?? {}).filter((k) => (LIMITS as readonly string[]).includes(k));

  async function save(e: FormEvent) {
    e.preventDefault();
    const changes: Record<string, number | null> = {};
    for (const m of LIMITS) {
      if (draft[m] === undefined) continue;
      const v = parseNumber(draft[m]!);
      if (v != null && !(v >= 1 && v <= 2000)) return setMessage(`${LIMIT_NAMES[m]}: choose 1 to 2000 µg/m³, or leave it empty for none.`);
      changes[m] = v == null ? null : Math.round(v * 10) / 10;
    }
    if (!Object.keys(changes).length) return;
    setSaving(true);
    setMessage(null);
    try {
      await saveSentinelSettings(session, changes);
      setDraft({});
      reload();
    } catch (err) {
      if (err instanceof AuthError) onAuthError();
      else setMessage((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const alarms = list.data?.alarms ?? [], peaks = alarms.filter((a) => a.type === "pm_peak").length;
  const [chosen, setPage] = useState(0);
  const pages = Math.ceil(alarms.length / ALARMS_PER_PAGE);
  const page = Math.max(0, Math.min(chosen, pages - 1)); // the list can get shorter
  const now = Date.now() / 1000;
  return (
    <section className="card">
      <h2>PM alarms and peaks <span className="muted small">{list.data ? `${count(alarms.length - peaks, "alarm")} and ${count(peaks, "peak")} in the last 30 days` : list.error ? "" : "loading…"}</span></h2>
      {choice}
      <form className="filters" onSubmit={save}>
        {limits.map((m) => (
          <label key={m}>
            {LIMIT_NAMES[m]} (µg/m³)
            <input type="number" min={1} max={2000} step="any" placeholder="off" value={shown(m)} disabled={!view}
                   onChange={(e) => setDraft((d) => ({ ...d, [m]: e.target.value }))} />
          </label>
        ))}
        <button type="submit" disabled={saving || !Object.keys(draft).length}>{saving ? "Sending…" : "Save"}</button>
        {Object.keys(draft).length > 0 && <button type="button" className="ghost" onClick={() => setDraft({})}>Undo</button>}
      </form>
      <p className="muted small">
        An alarm starts when a reading reaches the value and ends when it falls below 90% of it. Empty means no alarm.
        {effective.pm_photo !== undefined && " From the photo limit on, the camera takes a photo at each peak of PM2.5 or PM10, at most every 10 minutes. A peak below the alarm value is no alarm: no message is sent."}
        {" "}For reference, the WHO 24-hour guidelines are PM2.5 15 and PM10 45 µg/m³.
      </p>
      {(error || message || list.error) && <p className="error small">{message ?? error ?? list.error}</p>}
      {pending.length > 0 && (
        <p className="muted small" role="status">
          {view?.online ? "Waiting for the Pi to apply the new alarm values." : "The Pi is offline. It applies the new alarm values when it is back."}
        </p>
      )}
      {list.data && alarms.length === 0 && <p className="muted">No alarms or peaks in the last 30 days.</p>}
      {alarms.length > 0 && (
        <div className="table-scroll whole">
          <table>
            <thead>
              <tr><th>Name</th><th>What</th><th>Started</th><th>Ended</th><th className="num">Limit</th><th className="num">Peak</th><th className="num">Lasted</th><th>Photo</th></tr>
            </thead>
            <tbody>
              {alarms.slice(page * ALARMS_PER_PAGE, (page + 1) * ALARMS_PER_PAGE).map((a) => (
                <tr key={a.id}>
                  <td>{nameOf({ ts: a.start, code: a.code, title: "—" })}</td>
                  <td><span className={a.type === "pm_peak" ? "badge sev" : "badge sev high"}>{a.label ?? NAMES[a.metric] ?? a.metric} {a.type === "pm_peak" ? "peak" : "alarm"}</span></td>
                  <td>{new Date(a.start * 1000).toLocaleString()}</td>
                  <td>{a.active ? <span className={a.type === "pm_peak" ? "badge sev" : "badge sev high"}>ongoing, now {fmt(a.value)}</span> : a.end ? new Date(a.end * 1000).toLocaleString() : "—"}</td>
                  <td className="num">{fmt(a.threshold)}</td>
                  <td className="num">{fmt(a.peak)}</td>
                  <td className="num">{duration(((a.active ? now : a.end ?? now) - a.start) / 60)}</td>
                  <td>{a.image_url && a.thumb_url
                    ? <a href={inGallery(session.device, a.alert_id)}>
                        <img className="alarm-thumb" src={gatewayUrl(session, a.thumb_url)} alt={`Photo at the start of the ${NAMES[a.metric] ?? a.metric} ${a.type === "pm_peak" ? "peak" : "alarm"}`} loading="lazy" />
                      </a>
                    : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && <Pager of="PM alarms and peaks" page={page} pages={pages} onPage={setPage} />}
    </section>
  );
}
