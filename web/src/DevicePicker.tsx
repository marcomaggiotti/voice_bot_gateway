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

/** Which device's data a page shows. Each choice is a link, so it has its own address. `all`: the page can show them together. */
export default function DevicePicker({ tab, devices, current, all }: { tab: Tab; devices: Device[]; current: string | null; all?: string }) {
  const together = current === ALL_DEVICES;
  const unlisted = current && !together && !devices.some((d) => d.name === current); // not loaded yet, or an old bookmark
  return (
    <nav className="picker" aria-label="Device">
      {all && (devices.length > 0 || together) && (
        <a href={href(tab, ALL_DEVICES)} className={together ? "choice active" : "choice"} aria-current={together ? "true" : undefined}>{all}</a>
      )}
      {devices.map((d) => {
        const { dot, text } = presence(d);
        return (
          <a key={d.name} href={href(tab, d.name)} className={d.name === current ? "choice active" : "choice"}
             aria-current={d.name === current ? "true" : undefined}>
            <span className={`dot ${dot}`} />{d.name}<span className="muted small">{text.toLowerCase()}</span>
          </a>
        );
      })}
      {unlisted && <a href={href(tab, current)} className="choice active" aria-current="true"><span className="dot" />{current}</a>}
    </nav>
  );
}
