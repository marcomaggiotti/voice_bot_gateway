// All alerts of the home: what the agent makes of them, the list, and what raises an alert.
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Access, ViewProps, href } from "./App";
import { AlarmLightsCard, MovementAlerts, useLights, usePiSettings } from "./CameraControls";
import { AlertKind, AlertPage, AlertReport, AuthError, Device, HomeAlert, SentinelSettings, Session, call, gatewayUrl } from "./api";
import { PERIODS, Period } from "./controls";
import { Photo } from "./Gallery";
import { ago, duration, usePoll } from "./hooks";
import { shortStamp } from "./pictures";
import { inUse, preferred, withSensor } from "./sensors";

const KINDS: Record<AlertKind, string> = { movement: "Movement", air: "Air alarm", sensor: "Air sensor", device: "Devices", network: "Network" };
const LEVELS: Record<AlertReport["level"], string> = { good: "All calm", medium: "Worth a look", high: "Needs attention", critical: "Urgent" };
const PAGE = 30;
const EVERY_MS = 5 * 60_000; // each look has the links of 30 pictures, and what the gateway sends is limited
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export default function Alerts(props: ViewProps) {
  const { session, onAuthError } = props;
  const [hours, setHours] = useState(PERIODS[1].hours);
  const [kind, setKind] = useState<AlertKind | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const query = new URLSearchParams({ days: String(hours / 24), limit: String(limit), tz: zone, ...(kind ? { kind } : {}) });
  const list = usePoll<AlertPage>(session, `/v1/admin/alerts?${query}`, EVERY_MS, onAuthError);
  const { data } = list;
  const access = { session, onAuthError };
  return (
    <div className="stack">
      <div className="row pager-start">
        <Period hours={hours} onChange={(h) => { setHours(h); setLimit(PAGE); }} />
        <button className="ghost" onClick={list.reload} disabled={list.loading}>{list.loading ? "…" : "Refresh"}</button>
        {data && <span className="muted small">{data.active ? `${data.active} going on now` : "None going on now"}</span>}
      </div>
      {list.error && <p className="error">{list.error}</p>}
      <div className="alerts-top">
        <Agent key={hours} {...access} days={hours / 24} page={list.stale ? null : data} />
        <Questions {...access} ready={data?.agent !== false} />
      </div>
      <section className="card" aria-busy={list.stale}>
        <h2>Alerts <span className="muted small">{data ? data.total : list.error ? "" : "loading…"}</span></h2>
        {data && (
          <div className="options" role="group" aria-label="Which alerts">
            {([null, ...Object.keys(KINDS)] as (AlertKind | null)[]).map((k) => (
              <button key={k ?? "all"} type="button" className={k === kind ? "option active" : "option"} aria-pressed={k === kind}
                      onClick={() => { setKind(k); setLimit(PAGE); }}>
                {k ? KINDS[k] : "All"} <span className="muted">{k ? data.counts[k] : Object.values(data.counts).reduce((a, b) => a + b, 0)}</span>
              </button>
            ))}
          </div>
        )}
        {data && !data.alerts.length && <p className="muted">None in this period.</p>}
        {data && data.alerts.length > 0 && <ul className="home-alerts">{data.alerts.map((a) => <Item key={a.id} alert={a} session={session} />)}</ul>}
        {data && data.total > data.alerts.length && limit < 200 && (
          <button className="ghost" onClick={() => setLimit((n) => Math.min(n + PAGE * 2, 200))} disabled={list.loading}>Show more</button>
        )}
      </section>
      <WhatRaisesOne {...props} />
    </div>
  );
}

const PAGE_OF = { movement: "Camera", air: "Air", sensor: "Air", device: "Devices", network: "Network" } as const;

function Item({ alert: a, session }: { alert: HomeAlert; session: Session }) {
  const now = Date.now() / 1000, end = a.active ? now : a.end;
  return (
    <li>
      {a.image_url
        ? <a className="alarm-photo" href={gatewayUrl(session, a.image_url)} target="_blank" rel="noopener" aria-label={`Photo: ${a.title}, ${shortStamp(a.ts)}`}>
            <Photo src={a.thumb_url ? gatewayUrl(session, a.thumb_url) : null} />
          </a>
        : <span />}
      <div>
        <strong>{a.title}</strong>{" "}
        {a.active ? <span className={`badge sev ${a.level}`}>going on</span> : a.level !== "info" && a.kind === "network" && <span className={`badge sev ${a.level}`}>{a.level}</span>}
        <div className="small">{shortStamp(a.ts)}{end && end > a.ts ? ` · ${duration((end - a.ts) / 60)}` : ""} · <a href={href(PAGE_OF[a.kind], a.device)}>{a.device}</a></div>
        {a.detail && <div className="muted small">{a.detail}</div>}
      </div>
    </li>
  );
}

// ------------------------------------------------------------------------------- the agent

/** Its report. It looks again when the page is opened and something happened since the last one. */
function Agent({ session, onAuthError, days, page }: Access & { days: number; page: AlertPage | null }) {
  const [written, setWritten] = useState<AlertReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const looked = useRef(false), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const known = page?.report ?? null;
  const report = written && (!known || written.at >= known.at) ? { ...written, stale: known?.at === written.at ? known.stale : written.stale } : known;

  async function look(again: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ report: AlertReport }>(session, "/v1/admin/alerts/report", { method: "POST", body: JSON.stringify({ days, tz: zone, again }) });
      if (here.current) setWritten(r.report);
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else if (here.current) setError((e as Error).message);
    } finally {
      if (here.current) setBusy(false);
    }
  }
  const nothing = page != null && !Object.values(page.counts).some((n) => n);
  useEffect(() => {
    if (!page || looked.current) return;
    looked.current = true; // once: each look costs a little at OpenAI
    if (page.agent && !nothing && (!page.report || page.report.stale)) void look(false);
  }, [page]);

  return (
    <section className="card panel" aria-busy={busy}>
      <h2>What happened {report && !nothing && <span className={`badge sev ${report.level}`}>{LEVELS[report.level]}</span>}</h2>
      {page?.agent === false ? <p className="notice">The agent needs OPENAI_API_KEY on the gateway.</p>
        : nothing ? <p className="muted">No alerts in this period.</p>
        : report ? <Findings report={report} session={session} />
        : !error && <p className="muted">{busy ? "The agent looks at the alerts…" : "Loading…"}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {page?.agent && !nothing && (
        <div className="row pager-start">
          <button className="ghost" onClick={() => look(true)} disabled={busy}>{busy ? "Looking…" : "Look again"}</button>
          {report && <span className="muted small" role="status">{busy ? "" : `Written by AI ${ago(new Date(report.at * 1000).toISOString())}${report.stale ? "; something happened since" : ""}.`}</span>}
        </div>
      )}
    </section>
  );
}

function Findings({ report: r, session }: { report: AlertReport; session: Session }) {
  return (
    <>
      <p className="headline">{r.headline}</p>
      <p>{r.summary}</p>
      {r.findings.length > 0 && (
        <ul className="agent-findings">
          {r.findings.map((f, i) => (
            <li key={i}>
              <strong>{f.title}</strong> {f.level !== "good" && <span className={`badge sev ${f.level}`}>{LEVELS[f.level]}</span>}
              <div className="small">{f.text}</div>
              {f.alerts.some((a) => a.image_url) && (
                <div className="finding-photos">
                  {f.alerts.filter((a) => a.image_url).map((a) => (
                    <a key={a.id} href={gatewayUrl(session, a.image_url!)} target="_blank" rel="noopener" aria-label={`Photo: ${a.title}, ${shortStamp(a.ts)}`}>
                      <Photo src={gatewayUrl(session, a.thumb_url!)} /><span className="muted small">{shortStamp(a.ts)}</span>
                    </a>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {r.advice.length > 0 && <div className="setting"><span className="label">What you could do</span><ul className="advice">{r.advice.map((a, i) => <li key={i}>{a}</li>)}</ul></div>}
    </>
  );
}

const EXAMPLES = ["When are there the most movements?", "What caused the last air alarm?", "Was a device offline this week?"];

function Questions({ session, onAuthError, ready }: Access & { ready: boolean }) {
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<{ q: string; a?: string; error?: string }[]>([]);
  const [busy, setBusy] = useState(false);
  async function ask(q: string) {
    if (!q || busy) return;
    setBusy(true);
    setText("");
    setTurns((t) => [...t, { q }]);
    const done = (result: { a?: string; error?: string }) => setTurns((t) => [...t.slice(0, -1), { q, ...result }]);
    try {
      done({ a: (await call<{ answer: string }>(session, "/v1/admin/alerts/ask", { method: "POST", body: JSON.stringify({ text: q, tz: zone }) })).answer });
    } catch (e) {
      if (e instanceof AuthError) return onAuthError();
      done({ error: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); void ask(text.trim()); };
  return (
    <section className="card panel">
      <h2>Ask about the alerts</h2>
      {turns.length === 0 && (
        <div className="options">{EXAMPLES.map((q) => <button key={q} type="button" className="option" disabled={!ready} onClick={() => ask(q)}>{q}</button>)}</div>
      )}
      <ol className="chat" aria-live="polite">
        {turns.map((t, i) => (
          <li key={i}>
            <p className="q">{t.q}</p>
            {t.a ? <p className="a">{t.a}</p> : t.error ? <p className="error">{t.error}</p> : <p className="muted small">Looking it up…</p>}
          </li>
        ))}
      </ol>
      <form className="row" onSubmit={submit}>
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Your question" placeholder="Your question" maxLength={2000} disabled={!ready} />
        <button type="submit" disabled={busy || !ready || !text.trim()}>{busy ? "…" : "Ask"}</button>
      </form>
      <p className="muted small">The agent only reads: it cannot change a setting. The alerts it reads go to OpenAI, without photos and network addresses.</p>
    </section>
  );
}

// ------------------------------------------------------------------- what raises an alert

/** The settings of a camera's alerts; those of the air alarm are on the Air page, beside its chart. */
function WhatRaisesOne({ devices, device, ...access }: ViewProps) {
  const cameras = inUse(withSensor(devices.data, "camera") ?? []);
  const [picked, setPicked] = useState<string | null>(device);
  const camera = cameras.find((d) => d.name === picked) ?? preferred(cameras);
  const air = inUse(withSensor(devices.data, "air") ?? []);
  return (
    <>
      <div className="row pager-start settings-head">
        <h2>What raises an alert</h2>
        {cameras.length > 1 && (
          <select aria-label="Camera" value={camera?.name} onChange={(e) => setPicked(e.target.value)}>
            {cameras.map((d) => <option key={d.name}>{d.name}</option>)}
          </select>
        )}
        {air.length > 0 && <span className="small">Fine dust: <a href={href("Air")}>limits on the Air page</a></span>}
      </div>
      {camera && <CameraAlerts key={camera.name} {...access} camera={camera} />}
    </>
  );
}

function CameraAlerts({ session, onAuthError, camera }: Access & { camera: Device }) {
  const scoped = useMemo(() => ({ ...session, device: camera.name }), [session, camera.name]);
  const access = { session: scoped, onAuthError };
  const view = usePoll<SentinelSettings>(scoped, "/v1/admin/sentinel/settings", 10_000, onAuthError);
  const pi = usePiSettings(access, view.data, view.reload);
  const lights = useLights(access);
  return (
    <div className="alert-settings">
      <MovementAlerts {...access} pi={pi} lights={lights} error={view.error} />
      <AlarmLightsCard pi={pi} lights={lights} />
    </div>
  );
}
