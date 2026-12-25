import { Tab, href } from "./App";
import type { Device } from "./api";
import { when } from "./hooks";

function state(d: Device): { dot: string; text: string } {
  if (d.online) return { dot: "good", text: "online" };
  if (!d.ts) return { dot: "", text: "no report" };
  return d.retired ? { dot: "", text: `not in use since ${when(d.ts)}` } : { dot: "critical", text: `offline, last seen ${when(d.ts)}` };
}

/** Which device's data a page shows. Each choice is a link, so it has its own address. */
export default function DevicePicker({ tab, devices, current }: { tab: Tab; devices: Device[]; current: string | null }) {
  const unlisted = current && !devices.some((d) => d.name === current); // not loaded yet, or an old bookmark
  return (
    <nav className="picker" aria-label="Device">
      {devices.map((d) => {
        const s = state(d);
        return (
          <a key={d.name} href={href(tab, d.name)} className={d.name === current ? "choice active" : "choice"}
             aria-current={d.name === current ? "true" : undefined}>
            <span className={`dot ${s.dot}`} />{d.name}<span className="muted small">{s.text}</span>
          </a>
        );
      })}
      {unlisted && <a href={href(tab, current)} className="choice active" aria-current="true"><span className="dot" />{current}</a>}
    </nav>
  );
}
