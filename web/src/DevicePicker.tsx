import { Tab, href } from "./App";
import type { Device } from "./api";
import { stateOf } from "./checks";
import { when } from "./hooks";
import { ALL_DEVICES } from "./sensors";

/** Whether a device is online, and since when it is not. */
export function presence(d: Device): { dot: string; text: string } {
  const { cls, text } = stateOf(d);
  return { dot: d.online ? "good" : cls === "critical" ? cls : "", text: `${d.online ? "Online" : text}${!d.online && d.ts ? `, last seen ${when(d.ts)}` : ""}` };
}

/** Which device's data a page shows, as a list to choose from. Each has its own address. `all`: the page can show them together. */
export default function DevicePicker({ tab, devices, current, all }: { tab: Tab; devices: Device[]; current: string | null; all?: string }) {
  const together = current === ALL_DEVICES;
  const chosen = devices.find((d) => d.name === current);
  if (!devices.length && !current) return null;
  return (
    <div className="device-picker">
      {!together && <span className={`dot ${chosen ? presence(chosen).dot : ""}`} />}
      <select aria-label={tab === "Camera" || tab === "Tagging" ? "Camera" : "Device"} value={current ?? ""} onChange={(e) => { location.hash = href(tab, e.target.value); }}>
        {all && <option value={ALL_DEVICES}>{all}</option>}
        {devices.map((d) => <option key={d.name} value={d.name}>{d.name} · {presence(d).text.toLowerCase()}</option>)}
        {!chosen && !together && <option value={current ?? ""}>{current ?? "Choose"}</option>}{/* not loaded yet, or an old bookmark */}
      </select>
    </div>
  );
}
