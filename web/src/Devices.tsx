import { Fragment } from "react";
import type { ViewProps } from "./App";
import { href, sensorTab } from "./App";
import { AGENT_NAMES, STATE_CLS, agentDetail } from "./Air";
import { Device, DeviceList, noReport } from "./api";
import { ago, duration } from "./hooks";
import { SENSORS } from "./sensors";
import { healthIssues } from "./updates";

const isoOf = (ts: number) => new Date(ts * 1000).toISOString();
const KIND = { sentinel: "Sentinel", assistant: "Voice assistant" };
const NAMES: Record<string, string> = {
  ...AGENT_NAMES, assistant: "Voice assistant", microphones: "Microphones", ledstrip: "LED strip", alarm_lights: "Alarm lights",
  music: "Music colours",
};
/** A sensor newer than this dashboard is shown by the gateway's name for it. */
const sensorName = (s: Device["sensors"][number]) => SENSORS[s]?.name ?? s;

function state(d: Device): { cls: string; text: string } {
  if (d.online) return d.agents.some((a) => a.state === "error") || healthIssues(d).length
    ? { cls: "medium", text: "Online, with a problem" } : { cls: "good", text: "Online" };
  if (d.retired) return { cls: "info", text: "Not in use" };
  return d.ts || d.strip ? { cls: "critical", text: "Offline" } : { cls: "info", text: "No report" };
}

/** Every Raspberry Pi at home; choosing one shows how it is doing. */
export default function Devices({ devices: { data, error, loading, reload }, device: chosen }: ViewProps) {
  const devices = data?.devices ?? [];
  const device = devices.find((d) => d.name === chosen);

  return (
    <div className="stack">
      <section className="card">
        <h2>Raspberry Pis <button className="ghost small" onClick={reload} disabled={loading}>{loading ? "…" : "Refresh"}</button></h2>
        {error && <p className="error">{error}</p>}
        {data?.error && <p className="error small">{data.error}</p>}
        {!data && !error && <p className="muted">Loading…</p>}
        <nav className="devices" aria-label="Choose a device">
          {devices.map((d) => {
            const s = state(d);
            return (
              <a key={d.name} href={href("Devices", d === device ? null : d.name)} className={d === device ? "device active" : "device"}
                 aria-current={d === device ? "true" : undefined}>
                <Raspberry off={!d.online} />
                <strong>{d.name}</strong>
                <span className="muted small">{KIND[d.kind]}{d.sensors?.length > 0 && `: ${d.sensors.map((n) => sensorName(n).toLowerCase()).join(", ")}`}</span>
                <span className={`badge sev ${s.cls}`}>{s.text}</span>
              </a>
            );
          })}
        </nav>
        {devices.length > 0 && !device && <p className="muted small">Choose a raspberry to see its status.</p>}
        {data && <NameCheck data={data} />}
      </section>
      {device && <Status device={device} />}
    </div>
  );
}

/** The dashboard finds the Pis by itself; only what has no device picker depends on AIR_DEVICE_ID. */
function NameCheck({ data }: { data: DeviceList }) {
  const main = data.devices.find((d) => d.selected);
  const others = data.devices.filter((d) => d.kind === "sentinel" && !d.selected && !d.retired);
  return (
    <p className="small muted">
      AIR_DEVICE_ID on the gateway: <strong>{data.air_device_id}</strong>. The pages of this dashboard do not depend on it.
      {main && !main.ts && others.length > 0 && (
        <> No Pi reports under that name, so the separate /air page stays empty until it is <strong>{others.map((d) => d.name).join(" or ")}</strong>.</>
      )}
    </p>
  );
}

/** The sensors of a device, each a link to its data if the dashboard has a page for it. */
function Sensors({ device: d }: { device: Device }) {
  if (!d.sensors?.length) return null;
  return (
    <p>
      Sensors: {d.sensors.map((s, i) => {
        const tab = sensorTab(s);
        return <Fragment key={s}>{i > 0 && " · "}{tab ? <a href={href(tab, d.name)}>{sensorName(s)}</a> : sensorName(s)}</Fragment>;
      })}
    </p>
  );
}

function Status({ device: d }: { device: Device }) {
  const h = d.health;
  const s = state(d);
  const waiting = d.agents.find((a) => a.agent === "air")?.outbox;
  const limits = d.settings;
  const facts: [string, string | null][] = [
    ["Last report", d.ts ? ago(isoOf(d.ts)) : null],
    ["On for", d.online && h?.boot ? duration((Date.now() / 1000 - h.boot) / 60) : null],
    ["Temperature", h?.temperature != null ? `${h.temperature} °C${h.temperature >= 80 ? ", too hot" : ""}` : null],
    ["Power supply", h?.undervoltage == null ? null : h.undervoltage ? "too weak since the last start" : "fine"],
    ["Disk", h?.disk_free_percent != null ? `${h.disk_free_percent}% free` : null],
    ["Memory", h?.memory_percent != null ? `${h.memory_percent}% in use` : null],
    ["Wi-Fi", h?.wifi_dbm != null ? `${h.wifi_dbm} dBm, ${h.wifi_dbm < -75 ? "weak" : "good"}` : null],
    ["Address at home", h?.ip ? `${h.ip}${h.hostname ? ` (${h.hostname})` : ""}` : h?.hostname ?? null],
    ["Board", h?.model ?? null],
    ["Readings waiting to upload", waiting == null ? null : Number(waiting) ? String(waiting) : "none"],
    ["Air alarm at", limits ? `PM2.5 ${limits.pm25_alarm ?? "off"} · PM10 ${limits.pm10_alarm ?? "off"} µg/m³` : null],
    ["Movement alerts", !limits ? null : !limits.armed ? "off"
      : limits.motion_every_minutes ? `at most one every ${limits.motion_every_minutes} min` : "on"],
    ["LED strip", d.strip ? `${d.strip.away ? "last asked" : "asked"} the gateway ${ago(d.strip.seen)}` : null],
  ];
  const known = facts.filter((f): f is [string, string] => f[1] != null);
  return (
    <section className="card" aria-live="polite">
      <h2>{d.name} <span className={`badge sev ${s.cls}`}>{s.text}</span></h2>
      {!d.online && d.ts != null && <p className="muted small">Below is what it last said, {ago(isoOf(d.ts))}.</p>}
      {d.kind === "sentinel" && !d.ts && <p className="muted">{noReport(d.name)}</p>}
      {d.kind === "assistant" && !d.ts && (
        <p className="muted">Only its LED strip is known so far. Its health appears once the updated voice assistant runs on it.</p>
      )}
      <Sensors device={d} />
      {d.online && healthIssues(d).map((text) => <p key={text}><span className="badge sev medium">{text}</span></p>)}
      <dl className="facts">{known.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {d.agents.length > 0 && (
        <>
          <h3>Programs</h3>
          <ul className="agents">
            {d.agents.map((a) => (
              <li key={a.agent}>
                <strong>{NAMES[a.agent] ?? a.agent}</strong>
                <span className={`badge sev ${STATE_CLS[a.state] ?? "info"}`}>{a.state}</span>
                <span className="muted small">{agentDetail(a)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Raspberry({ off }: { off: boolean }) {
  const berries = [[24, 26], [32, 24], [40, 26], [20, 34], [28, 33], [36, 33], [44, 34], [24, 42], [32, 42], [40, 42], [28, 50], [36, 50], [32, 56]];
  return (
    <svg className={off ? "raspberry off" : "raspberry"} viewBox="0 0 64 64" width="72" height="72" aria-hidden="true">
      <path className="leaf" d="M32 20C26 20 18 17 16 8c8-1 14 2 16 8 2-6 8-9 16-8-2 9-10 12-16 12z" />
      {berries.map(([x, y]) => <circle key={`${x}-${y}`} className="berry" cx={x} cy={y} r="5.4" />)}
    </svg>
  );
}
