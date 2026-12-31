// All alerts of the home: what the agent makes of them, the list, and what raises an alert.
import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Access, ViewProps, href } from "./App";
import AlertDialog, { AlertBadge, KindTag, PAGE_OF, lasted } from "./AlertDialog";
import AgentChat, { TalkOf, zone } from "./AgentChat";
import { AlarmLightsCard, MovementAlerts, useLights, usePiSettings } from "./CameraControls";
import { AlertKind, AlertPage, AlertReport, AuthError, Device, HomeAlert, SentinelSettings, Session, call, gatewayUrl } from "./api";
import { Dates, Days, NO_DATES, PERIODS, Period, duringText, spanOf, wrongDates } from "./controls";
import { Photo } from "./Gallery";
import { SourceLine } from "./NetSource";
import { ago, usePoll } from "./hooks";
import { useKept } from "./kept";
import { inGallery, nameOf, shortStamp } from "./pictures";
import { inUse, preferred, withSensor } from "./sensors";

const KINDS: Record<AlertKind, string> = { movement: "Movement", combined: "Combined tasks", air: "Air alarms and peaks", sensor: "Air sensor", device: "Devices", network: "Network" };
const LEVELS: Record<AlertReport["level"], string> = { good: "All calm", medium: "Worth a look", high: "Needs attention", critical: "Urgent" };
const PAGE = 30;
const ANY_TIME = { after: "", before: "" };
const lastDays = (days: number) => days === 1 ? "24 hours" : `${days} days`;
const EVERY_MS = 5 * 60_000; // each look has the links of 30 pictures, and what the gateway sends is limited
const EXAMPLES = ["What caused the last air alarm, and did the weather play a part?", "When are there the most movements?", "Was a device offline this week?"];

export default function Alerts(props: ViewProps) {
  const { session, onAuthError } = props;
  const [hours, setHours] = useKept("alerts hours", PERIODS[0].hours);
  const [dates, setDates] = useKept<Days>("alerts dates", NO_DATES); // instead of the period
  const { typing, wrong } = wrongDates(dates), byDate = !!dates.from;
  const [times, setTimes] = useKept("alerts times", ANY_TIME), byTime = !!(times.after || times.before);
  const chooseTimes = (t: typeof ANY_TIME) => { setTimes(t); setLimit(PAGE); };
  const during = `${byDate ? duringText(dates) : `in the last ${lastDays(hours / 24)}`}${byTime ? `, ${times.after || "00:00"} to ${times.before || "23:59"}` : ""}`;
  const [kind, setKind] = useKept<AlertKind | null>("alerts kind", null);
  const [limit, setLimit] = useKept("alerts limit", PAGE);
  const query = new URLSearchParams({ ...(byDate ? {} : { days: String(hours / 24) }), limit: String(limit), tz: zone, ...(kind ? { kind } : {}),
    ...(times.after ? { after: times.after } : {}), ...(times.before ? { before: times.before } : {}) });
  const list = usePoll<AlertPage>(session, typing || wrong ? null : `/v1/admin/alerts?${query}${byDate ? `&${spanOf(dates)}` : ""}`, EVERY_MS, onAuthError);
  const { data } = list;
  const [open, setOpen] = useState<HomeAlert | null>(null);
  // Those with a photo open in the gallery; the arrows go through the others.
  const others = data?.alerts.filter((a) => !a.image_url) ?? [], at = others.findIndex((a) => a.id === open?.id);
  const next = (a: HomeAlert | undefined) => a && (() => setOpen(a));
  const access = { session, onAuthError };
  return (
    <div className="stack">
      <div className="alerts-top">
        <Agent {...access} />
        <AgentChat {...access} title="Ask the alerts agent" agent="alerts" path="/v1/admin/alerts/ask" examples={EXAMPLES} ready={data?.agent !== false} />
      </div>
      <section className="card" aria-busy={list.stale}>
        <h2>Alerts list <span className="muted small">{typing || wrong ? "" : data && !list.stale ? `${data.total} ${during}${data.active ? `, ${data.active} going on now` : ""}` : list.error ? "" : "loading…"}</span></h2>
        <div className="row pager-start alert-dates" role="group" aria-label="When">
          <Period hours={byDate ? 0 : hours} onChange={(h) => { setHours(h); setDates(NO_DATES); setLimit(PAGE); }} />
          <Dates days={dates} onChange={(d) => { setDates(d); setLimit(PAGE); }} />
          <span className="times">
            Time of day
            <input type="time" aria-label="Time of day, from" value={times.after} onChange={(e) => chooseTimes({ ...times, after: e.target.value })} /> to
            <input type="time" aria-label="Time of day, to" value={times.before} onChange={(e) => chooseTimes({ ...times, before: e.target.value })} />
            {byTime && <button type="button" className="ghost" onClick={() => chooseTimes(ANY_TIME)}>Clear time</button>}
          </span>
          <button className="ghost" onClick={list.reload} disabled={list.loading}>{list.loading ? "…" : "Refresh"}</button>
        </div>
        {times.after && times.before && times.after > times.before && <p className="muted small">Over midnight: from {times.after} on, and until {times.before}, on each day.</p>}
        {wrong && !typing && <p className="error">"To" is before "From".</p>}
        {list.error && <p className="error">{list.error}</p>}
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
        {data && data.alerts.length > 0 && <ul className="home-alerts">{data.alerts.map((a) => <Item key={a.id} alert={a} session={session} onOpen={() => setOpen(a)} />)}</ul>}
        {data && data.total > data.alerts.length && limit < 200 && (
          <button className="ghost" onClick={() => setLimit((n) => Math.min(n + PAGE * 2, 200))} disabled={list.loading}>Show more</button>
        )}
        {data && data.total > 200 && limit >= 200 && <p className="muted small">These are the newest 200. For older ones, choose dates or a time of the day above.</p>}
      </section>
      <WhatRaisesOne {...props} />
      {open && <AlertDialog {...access} alert={others[at] ?? open} onNewer={next(others[at - 1])} onOlder={at < 0 ? undefined : next(others[at + 1])} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Clicking anywhere on it opens the alert, except on the link to the device: its photo in the gallery, or what is known about it. */
function Item({ alert: a, session, onOpen }: { alert: HomeAlert; session: Session; onOpen: () => void }) {
  const name = nameOf(a), label = `${name}, ${a.title}, ${a.device}`;
  return (
    <li>
      {a.image_url
        ? <span className="alarm-photo"><Photo src={a.thumb_url ? gatewayUrl(session, a.thumb_url) : null} /></span>
        : <span />}
      <div>
        {a.image_url ? <a className="open-alert" href={inGallery(a.device, a.alert_id)} aria-label={`Open in the gallery: ${label}`}>{name}</a>
          : <button className="open-alert" aria-haspopup="dialog" aria-label={`Open: ${label}`} onClick={onOpen}>{name}</button>}{" "}
        <KindTag alert={a} /> <AlertBadge alert={a} />
        <div className="small">{shortStamp(a.ts)}{lasted(a) && ` · ${lasted(a)}`} · <a href={href(PAGE_OF[a.kind], a.device)}>{a.device}</a></div>
        {a.detail && <div className="muted small">{a.detail}</div>}
        {a.source && <SourceLine source={a.source} />}
      </div>
    </li>
  );
}

// ------------------------------------------------------------------------------- the agent

/** Its report, only when the user asks for it: each look costs a little at OpenAI. If nothing happened since the last one,
 *  the gateway returns that one at once. */
function Agent(access: Access) {
  const [hours, setHours] = useKept("alerts report hours", PERIODS[0].hours);
  return <Report key={hours} {...access} days={hours / 24} period={<Period hours={hours} onChange={setHours} />} />;
}

function Report({ session, onAuthError, days, period: choice }: Access & { days: number; period: ReactNode }) {
  const { data: page } = usePoll<AlertPage>(session, `/v1/admin/alerts?days=${days}&limit=1&tz=${encodeURIComponent(zone)}`, EVERY_MS, onAuthError);
  const [report, setReport] = useKept<AlertReport | null>(`alerts report ${days}`, null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const question = days === 1 ? "What happened today at home?" : `What happened at home in the last ${days} days?`;
  const period = lastDays(days);
  const nothing = page != null && !Object.values(page.counts).some((n) => n);
  const stale = report && (page?.report?.at === report.at ? page.report.stale : report.stale);

  async function look(again: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ report: AlertReport }>(session, "/v1/admin/alerts/report", { method: "POST", body: JSON.stringify({ days, tz: zone, again }) });
      if (here.current) setReport(r.report);
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else if (here.current) setError((e as Error).message);
    } finally {
      if (here.current) setBusy(false);
    }
  }

  return (
    <section className="card panel" aria-busy={busy}>
      <h2>{report ? <>{question} <span className={`badge sev ${report.level}`}>{LEVELS[report.level]}</span></> : "Report of the alerts agent"}</h2>
      {choice}
      {report && <Findings report={report} session={session} />}
      {page?.agent === false ? <p className="notice">The agent needs OPENAI_API_KEY on the gateway.</p>
        : nothing && !report ? <p className="muted">Nothing happened: no alerts in the last {period}.</p>
        : (
          <div className="row pager-start">
            {report ? <button className="ghost" onClick={() => look(true)} disabled={busy}>{busy ? "Looking…" : "Look again"}</button>
              : <button onClick={() => look(false)} disabled={busy || !page}>{question}</button>}
            {report && !busy && <span className="muted small" role="status">{`Written by AI ${ago(new Date(report.at * 1000).toISOString())}${stale ? "; something happened since" : ""}.`}</span>}
          </div>
        )}
      {error ? <p className="error" role="alert">{error}</p>
        : busy ? <p className="muted small" role="status">The agent looks at the alerts… With an air alarm it also asks the air agent, which can take half a minute.</p>
        : !report && page?.agent && !nothing && <p className="muted small">The agent reads the alerts of the last {period} and says what matters.</p>}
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
                    <a key={a.id} href={inGallery(a.device, a.alert_id)} aria-label={`Open in the gallery: ${nameOf(a)}, ${a.title}`}>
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
      <TalkOf messages={r.talk} />
    </>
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
