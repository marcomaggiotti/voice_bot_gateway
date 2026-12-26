import { useState } from "react";
import type { Access } from "./App";
import { AuthError, Outage, OutageList, call } from "./api";
import { duration, usePoll } from "./hooks";
import { partName, partsText } from "./sensors";

const CAUSES = {
  restarted: "The Pi had restarted: it was off, without power or frozen.",
  connection: "The Pi had kept running: only its connection was gone, or its program had stopped.",
};
const DAYS = 90;
const stamp = (ts: number) => new Date(ts * 1000).toLocaleString(undefined,
  { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** When the devices (or one of them) were silent, or on without doing all they should. The gateway
 * notices it, and tells it by Telegram. */
export default function Outages({ session, onAuthError, device }: Access & { device?: string }) {
  const list = usePoll<OutageList>(session, `/v1/admin/devices/outages?days=${DAYS}`, 60_000, onAuthError);
  const [test, setTest] = useState<{ text: string; failed?: boolean } | null>(null);
  const outages = (list.data?.outages ?? []).filter((o) => !device || o.deviceId === device);

  async function sendTest() {
    setTest({ text: "Sending…" });
    try {
      await call(session, "/v1/admin/devices/outages/test", { method: "POST" });
      setTest({ text: "Sent: check Telegram." });
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setTest({ text: (e as Error).message, failed: true });
    }
  }

  return (
    <section className="card">
      <h2>Offline or not working <span className="muted small">
        {list.data ? `${outages.length || "nothing"} in the last ${DAYS} days` : list.error ? "" : "loading…"}</span></h2>
      {list.error && <p className="error">{list.error}</p>}
      {list.data && (list.data.telegram
        ? <div className="row pager-start">
            <span className="small">You get a Telegram message when a device is silent for {list.data.offline_minutes} minutes, or a part of it does not work.</span>
            <button className="ghost" onClick={sendTest}>Send a test</button>
          </div>
        : <p className="small"><span className="badge sev high">No message</span> It is only listed here, because Telegram is not set up
            on the gateway: TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are not set in Render.</p>)}
      {test && <p className={test.failed ? "error small" : "muted small"} role="status">{test.text}</p>}
      {outages.length > 0 && <ul className="alarm-list no-photo">{outages.map((o) => <Item key={o.id} outage={o} named={!device} />)}</ul>}
    </section>
  );
}

function Item({ outage: o, named }: { outage: Outage; named: boolean }) {
  const lasted = duration(((o.active ? Date.now() / 1000 : o.end ?? o.start) - o.start) / 60);
  const what = o.parts ? partsText(o.parts) : "Offline";
  return (
    <li>
      <strong>{named ? `${o.deviceId}: ${o.parts ? what.toLowerCase() : "offline"}` : what}</strong>{" "}
      {o.active ? <span className={`badge sev ${o.parts ? "high" : "critical"}`}>{o.parts ? "not working now" : "offline now"}</span>
        : <span className="badge sev good">{o.parts ? "works again" : "back"}</span>}
      <div className="small">{stamp(o.start)}{o.end && !o.active ? ` → ${stamp(o.end)}` : ""} · {lasted}</div>
      {Object.entries(o.parts ?? {}).map(([part, why]) => <div key={part} className="muted small">{partName(part)}: {why}</div>)}
      {o.air && <div className="muted small">Its air readings still arrived, so the Pi was on and only its alert program had stopped.</div>}
      {o.cause && <div className="muted small">{CAUSES[o.cause]}</div>}
      {o.home === "silent" && <div className="muted small">Your other devices were silent too: probably your home's power or internet.</div>}
    </li>
  );
}
