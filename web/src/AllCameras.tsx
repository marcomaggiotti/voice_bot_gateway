// All cameras together, live, in a grid. The user chooses which ones; a camera that is added later is shown too.
import { useMemo, useState } from "react";
import { Access, ViewProps, href } from "./App";
import type { Device } from "./api";
import Combinations from "./Combinations";
import { presence } from "./DevicePicker";
import { NEW_DEVICE, inUse, withSensor } from "./sensors";
import { percent } from "./Movement";
import { useLive, useLiveSwitch } from "./useLive";

const PICTURES_PER_SECOND = 2; // of all cameras together: what the gateway sends in a month is limited, and its computer is a small one
const STORE = "voicebot.hiddenCameras";

function loadHidden(): string[] {
  try {
    const names = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(names) ? names : [];
  } catch {
    return [];
  }
}

export default function AllCameras({ session, onAuthError, devices }: ViewProps) {
  const { on, toggle, note } = useLiveSwitch(true);
  const [hidden, setHidden] = useState(loadHidden);
  const cameras = inUse(withSensor(devices.data, "camera") ?? []);
  const shown = cameras.filter((c) => !hidden.includes(c.name));
  const seconds = Math.max(1, shown.length / PICTURES_PER_SECOND);
  const columns = Math.max(2, Math.ceil(Math.sqrt(shown.length))); // a grid also with a single camera

  function show(name: string, yes: boolean) {
    const next = yes ? hidden.filter((n) => n !== name) : [...hidden, name];
    setHidden(next);
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch { /* then only until the page is closed */ }
  }

  if (!cameras.length) {
    return <p className={devices.error ? "error" : "muted"}>{devices.error ?? (devices.data ? "No camera has reported yet." : "Loading…")}</p>;
  }
  return (<>
    <section className="card">
      <h2>Live view <span className="muted small">only while this page is open</span></h2>
      <div className="wall-bar">
        {cameras.length > 1 && (
          <div className="checks" role="group" aria-label="Cameras to show">
            {cameras.map((c) => (
              <label key={c.name}>
                <input type="checkbox" checked={!hidden.includes(c.name)} onChange={(e) => show(c.name, e.target.checked)} />{c.name}
              </label>
            ))}
          </div>
        )}
        {shown.length > 0 && <button className={on ? "ghost" : ""} onClick={toggle}>{on ? "Stop" : "Show live view"}</button>}
        {note ? <span className="small" role="status">{note}</span>
          : seconds > 1 && <span className="muted small">A new picture of each every {seconds.toFixed(1).replace(".0", "")} seconds.</span>}
      </div>
      {!shown.length && <p className="muted">No camera is chosen.</p>}
      <ul className="wall" style={{ "--columns": columns } as React.CSSProperties}>
        {shown.map((c) => (
          <Tile key={c.name} session={session} onAuthError={onAuthError} camera={c} on={on} everyMs={seconds * 1000} />
        ))}
        {shown.length === cameras.length && cameras.length % columns > 0 && ( // the next place in the grid is free
          <li>
            <a className="live free" href={href("Devices", NEW_DEVICE)}>
              <span><strong>+ Add a camera</strong><span className="muted small">A new device with the option Camera appears here.</span></span>
            </a>
          </li>
        )}
      </ul>
    </section>
    <Combinations session={session} onAuthError={onAuthError} cameras={cameras.map((c) => c.name)} />
  </>);
}

function Tile({ session, onAuthError, camera, on, everyMs }: Access & { camera: Device; on: boolean; everyMs: number }) {
  const { name, online } = camera, device = presence(camera);
  const scoped = useMemo(() => ({ ...session, device: name }), [session, name]);
  const { frame, live, late, error } = useLive({ session: scoped, onAuthError }, on, everyMs);
  const state = live ? frame?.motion ? `Live · ${percent(frame.motion.moved)} moves` : "Live" : !online ? device.text : !on ? "Stopped" : late ? "No picture arrives" : "Waiting for the camera…";
  return (
    <li>
      <a className="live" href={href("Camera", name)} title={`Open ${name}: its pictures and settings`}>
        {frame ? <img src={frame.url} alt={`${name}, live view`} className={on && !live ? "dim" : ""} />
               : <span className="muted small">No picture</span>}
        {frame && <span className="stamp">{new Date(frame.taken * 1000).toLocaleTimeString()}</span>}
      </a>
      <div className="wall-name"><span className={`dot ${live ? "good" : online ? "" : device.dot}`} /><strong>{name}</strong><span className="muted small">{state}</span></div>
      {error && <p className="error small">{error}</p>}
    </li>
  );
}
