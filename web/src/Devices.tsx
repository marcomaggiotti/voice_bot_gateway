import type { ReactNode } from "react";
import type { Access, ViewProps } from "./App";
import { href } from "./App";
import { AGENT_NAMES, STATE_CLS, agentDetail } from "./Air";
import { Device, DeviceList } from "./api";
import { healthIssues, sentence, stateOf } from "./checks";
import { AddDevice, DeviceOptions } from "./DeviceForm";
import { DeviceTabs, OwnAddresses, OwnPageView, useOwnPages } from "./DevicePages";
import { NAMES, NotThereYet, SetupSteps, TemperatureSensor, WhyNot, needsProgram } from "./DeviceSetup";
import { ago, duration } from "./hooks";
import Icon from "./Icon";
import Outages from "./Outages";
import { NEW_DEVICE, partName } from "./sensors";

const isoOf = (ts: number) => new Date(ts * 1000).toISOString();
const KIND = { sentinel: "Sentinel", assistant: "Voice assistant" };

/** Every Raspberry Pi at home; choosing one shows how it is doing, and what it should have. */
export default function Devices({ session, onAuthError, devices: { data, error, loading, reload }, device: chosen, page }: ViewProps) {
  const devices = data?.devices ?? [];
  const adding = chosen === NEW_DEVICE;
  const device = adding ? undefined : devices.find((d) => d.name === chosen);
  const access = { session, onAuthError };

  return (
    <div className="stack">
      <section className="card">
        <h2>Raspberry Pis <button className="ghost small" onClick={reload} disabled={loading}>{loading ? "…" : "Refresh"}</button></h2>
        {error && <p className="error">{error}</p>}
        {data?.error && <p className="error small">{data.error}</p>}
        {data?.list_error && <p className="error small">{data.list_error}</p>}
        {!data && !error && <p className="muted">Loading…</p>}
        <nav className="devices" aria-label="Choose a device">
          {devices.map((d) => {
            const s = stateOf(d);
            return (
              <a key={d.name} href={href("Devices", d === device ? null : d.name)} className={d === device ? "device active" : "device"}
                 aria-current={d === device ? "true" : undefined}>
                <Raspberry off={!d.online} />
                <strong>{d.name}</strong>
                <span className="muted small">{d.features.length ? sentence(d.features.map((f) => partName(f).toLowerCase().replace(/^led/, "LED")).join(", ")) : KIND[d.kind]}</span>
                <span className={`badge sev ${s.cls}`}>{s.text}</span>
              </a>
            );
          })}
          {data && (
            <a href={href("Devices", adding ? null : NEW_DEVICE)} className={adding ? "device add active" : "device add"} aria-current={adding ? "true" : undefined}>
              <span className="add-sign"><Icon name="add" /></span>
              <strong>Add a device</strong>
              <span className="muted small">Choose its sensors, and get the commands to set it up</span>
            </a>
          )}
        </nav>
        {devices.length > 0 && !device && !adding && <p className="muted small">Choose a raspberry to see its status and change its options.</p>}
        {data && chosen && !adding && !device && <p className="muted">There is no device called {chosen} any more.</p>}
        {data && <NameCheck data={data} />}
      </section>
      {adding && <AddDevice {...access} list={data} reload={reload} />}
      {device && <Chosen key={device.name} {...access} device={device} page={page} cosmos={data?.cosmos_endpoint} reload={reload} />}
      {!adding && !page && <Outages {...access} device={device?.name} />}
    </div>
  );
}

/** The dashboard finds the Pis by itself; only what has no device picker depends on AIR_DEVICE_ID. */
function NameCheck({ data }: { data: DeviceList }) {
  const main = data.devices.find((d) => d.selected);
  const others = data.devices.filter((d) => d.features.includes("air") && !d.selected && !d.retired);
  return (
    <p className="small muted">
      AIR_DEVICE_ID on the gateway: <strong>{data.air_device_id}</strong>. The pages of this dashboard do not depend on it.
      {!main?.ts && others.length > 0 && (
        <> No Pi reports under that name, so the separate /air page stays empty until it is <strong>{others.map((d) => d.name).join(" or ")}</strong>.</>
      )}
    </p>
  );
}

/** One device: how it is doing, what to do for it and its options; or a page that it describes itself. */
function Chosen({ device: d, page, cosmos, reload, ...access }: Access & { device: Device; page: string | null; cosmos?: string; reload: () => Promise<void> }) {
  const own = useOwnPages(access, d);
  return (
    <>
      <DeviceTabs device={d} own={own.pages} current={page} />
      {page ? <OwnPageView device={d} id={page} own={own} /> : <About {...access} device={d} cosmos={cosmos} reload={reload} addresses={own.addresses} />}
    </>
  );
}

function About({ device: d, cosmos, reload, addresses, ...access }: Access & { device: Device; cosmos?: string; reload: () => Promise<void>; addresses: string[] }) {
  const missing = needsProgram(d);
  const to = { gateway: access.session.url, cosmos };
  const thermometer = d.problems.find((p) => p.part === "temperature" && p.kind === "fault");
  return (
    <>
      <Status device={d} addresses={addresses} />
      {missing.map((software) => (
        <section className="card" key={software}>
          <h2>Set up the {NAMES[software]} on {d.name}</h2>
          <SetupSteps device={d} software={software} to={to} />
          <NotThereYet software={software} />
        </section>
      ))}
      {thermometer && (
        <section className="card">
          <h2>Connect the temperature sensor</h2>
          <TemperatureSensor />
        </section>
      )}
      <DeviceOptions {...access} device={d} reload={reload} />
      {!missing.length && d.software.map((software) => (
        <details className="card" key={software}>
          <summary>Set up the {NAMES[software]} on this Pi again, for example with a new SD card</summary>
          <SetupSteps device={d} software={software} to={to} />
        </details>
      ))}
    </>
  );
}

function Status({ device: d, addresses }: { device: Device; addresses: string[] }) {
  const h = d.health;
  const s = stateOf(d);
  const waiting = d.agents.filter((a) => a.outbox != null).reduce<number | null>((sum, a) => (sum ?? 0) + Number(a.outbox), null);
  const limits = d.settings;
  const facts: [string, ReactNode][] = [
    ["Last report", d.ts ? ago(isoOf(d.ts)) : null],
    ["On for", d.online && h?.boot ? duration((Date.now() / 1000 - h.boot) / 60) : null],
    ["Temperature of the Pi", h?.temperature != null ? `${h.temperature} °C${h.temperature >= 80 ? ", too hot" : ""}` : null],
    ["Power supply", h?.undervoltage == null ? null : h.undervoltage ? "too weak since the last start" : "fine"],
    ["Disk", h?.disk_free_percent != null ? `${h.disk_free_percent}% free` : null],
    ["Memory", h?.memory_percent != null ? `${h.memory_percent}% in use` : null],
    ["Wi-Fi", h?.wifi_dbm != null ? `${h.wifi_dbm} dBm, ${h.wifi_dbm < -75 ? "weak" : "good"}` : null],
    ["Address at home", h?.ip ? `${h.ip}${h.hostname ? ` (${h.hostname})` : ""}` : h?.hostname ?? null],
    ["Its own page, at home", addresses.length ? <OwnAddresses addresses={addresses} /> : null],
    ["Board", h?.model ?? null],
    ["Readings waiting to upload", waiting == null ? null : waiting ? String(waiting) : "none"],
    ["Air alarm at", limits && d.features.includes("air") ? `PM2.5 ${limits.pm25_alarm ?? "off"} · PM10 ${limits.pm10_alarm ?? "off"} µg/m³` : null],
    ["Movement alerts", !limits || !d.features.includes("camera") ? null : !limits.armed ? "off"
      : limits.motion_every_minutes ? `at most one every ${limits.motion_every_minutes} min` : "on"],
    ["LED strip", d.strip ? `${d.strip.away ? "last asked" : "asked"} the gateway ${ago(d.strip.seen)}` : null],
  ];
  const known = facts.filter(([, value]) => value != null);
  const faults = d.problems.filter((p) => p.kind === "fault");
  const starting = d.problems.filter((p) => p.kind === "starting");
  return (
    <section className="card" aria-live="polite">
      <h2>{d.name} <span className={`badge sev ${s.cls}`}>{s.text}</span></h2>
      {d.refused && (
        <p className="notice">This Pi tries to report, but the gateway does not accept its key. Put <code>GATEWAY_API_KEY</code> from Render
          into <code>~/.config/drago/gateway-api-key</code> on the Pi.</p>
      )}
      {!d.online && d.ts != null && <p className="muted small">Below is what it last said, {ago(isoOf(d.ts))}.</p>}
      {!d.ts && !d.strip && !d.refused && <p className="muted">Waiting for its first report. Until then, nothing is missing.</p>}
      {(faults.length > 0 || (d.online && healthIssues(d).length > 0)) && (
        <ul className="problems">
          {faults.map((p) => <li key={p.part}><span className="badge sev high">{partName(p.part)}</span> {sentence(p.text)}</li>)}
          {d.online && healthIssues(d).map((text) => <li key={text}><span className="badge sev medium">Raspberry Pi</span> {text}</li>)}
        </ul>
      )}
      {!d.refused && <WhyNot device={d} />}
      {starting.map((p) => <p key={p.part} className="muted small">{partName(p.part)}: {p.text}.</p>)}
      {known.length > 0 && <dl className="facts">{known.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      {d.agents.length > 0 && (
        <>
          <h3>Programs</h3>
          <ul className="agents">
            {d.agents.map((a) => (
              <li key={a.agent}>
                <strong>{AGENT_NAMES[a.agent] ?? partName(a.agent)}</strong>
                <span className={`badge sev ${(d.online && STATE_CLS[a.state]) || "info"}`}>{a.state}</span>
                <span className="muted small">{agentDetail(a, d.features)}</span>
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
