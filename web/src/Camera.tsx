import type { ReactNode } from "react";
import { Access, ViewProps, href } from "./App";
import { AlarmLightsCard, DayNight, MovementAlerts, useLights, usePiSettings } from "./CameraControls";
import Gallery from "./Gallery";
import type { SentinelSettings } from "./api";
import { ago, usePoll } from "./hooks";
import { useLive, useLiveSwitch } from "./useLive";

export default function Camera({ session, onAuthError }: ViewProps) {
  const view = usePoll<SentinelSettings>(session, "/v1/admin/sentinel/settings", 10000, onAuthError);
  const pi = usePiSettings({ session, onAuthError }, view.data, view.reload);
  const lights = useLights({ session, onAuthError });

  return (
    <div className="stack">
      <div className="camera-top">
        <Live session={session} onAuthError={onAuthError} online={view.data?.status_ts != null ? view.data.online : null}>
          <DayNight pi={pi} />
        </Live>
        <MovementAlerts session={session} onAuthError={onAuthError} pi={pi} lights={lights} error={view.error} />
        <AlarmLightsCard pi={pi} lights={lights} />
      </div>
      <Gallery session={session} onAuthError={onAuthError} />
    </div>
  );
}

function Live({ session, onAuthError, online, children }: Access & { online: boolean | null; children: ReactNode }) {
  const { on, toggle, note: stopped } = useLiveSwitch();
  const { frame, live, late, error } = useLive({ session, onAuthError }, on);
  let note: ReactNode;
  if (stopped) note = stopped;
  else if (!on) note = frame ? `Stopped. Last frame taken ${ago(new Date(frame.taken * 1000).toISOString())}.` : "The camera is not streaming.";
  else if (live) note = "Live: a new frame every second.";
  else if (online === false) note = "The Pi is offline. The live view starts when it is back.";
  else if (late) note = <>No picture arrives, although the Pi is online. The <a href={href("Devices", session.device)}>Devices page</a> shows whether its camera works.</>;
  else note = "Waiting for the Pi. It checks for requests every 5 seconds; a gateway or Pi waking from sleep can take a minute.";

  return (
    <section className="card">
      <h2>Live view <span className="muted small">only while this tab is open</span></h2>
      <div className="live">
        {frame ? <img src={frame.url} alt="Live view from the Raspberry Pi camera" className={on && !live ? "dim" : ""} />
               : <span className="muted small">{on ? "Waiting for the first frame…" : "No live view"}</span>}
        {frame && <span className="stamp">{new Date(frame.taken * 1000).toLocaleTimeString()}</span>}
      </div>
      <div className="row live-actions">
        <button className={on ? "ghost" : ""} onClick={toggle}>{on ? "Stop" : "Show live view"}</button>
        <span className="muted small" role="status">{note}</span>
      </div>
      {error && <p className="error small">{error}</p>}
      {children}
    </section>
  );
}
