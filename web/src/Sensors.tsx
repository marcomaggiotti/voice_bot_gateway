// Every sensor of every device in one view, and a page about each: what it is, its ID, how it is set up and doing.
import { ReactNode } from "react";
import { Access, ViewProps, href } from "./App";
import type { Air, Device, PiAgent } from "./api";
import { PAGE, sentence } from "./checks";
import { noteOf } from "./DeviceForm";
import Icon from "./Icon";
import { ago, usePoll } from "./hooks";
import { FEATURES, FEATURE_NAMES, FeatureName, NEW_DEVICE, Sensor, isFeature } from "./sensors";
import { specOf } from "./specs";

const agentOf = (d: Device, f: FeatureName): PiAgent | undefined => d.agents.find((a) => a.agent === (f === "network" ? "net" : f));
const has = (value: unknown) => value != null && value !== "" && value !== false;
const when = (iso: unknown) => (typeof iso === "string" && iso ? ago(iso) : null);
type Fact = [string, ReactNode];

export default function Sensors({ session, onAuthError, devices: { data, error }, device: name, page }: ViewProps) {
  const device = data?.devices.find((d) => d.name === name);
  if (name && page) {
    if (!data) return <p className={error ? "error" : "muted"}>{error ?? "Loading…"}</p>;
    if (device && isFeature(page) && (device.features.includes(page) || device.sensors.includes(page as Sensor))) {
      return <One key={`${name}/${page}`} session={session} onAuthError={onAuthError} device={device} feature={page} />;
    }
    return <section className="card"><p className="muted">{name} has no such sensor (any more). <a href={href("Sensors")}>All sensors</a></p></section>;
  }
  const kinds = FEATURE_NAMES.filter((f): f is Sensor => f !== "ledstrip");
  const used = (data?.devices ?? []).filter((d) => !d.retired);
  const found = kinds.flatMap((f) => used.filter((d) => d.features.includes(f)).map((d) => ({ f, d })));
  const free = kinds.filter((f) => !found.some((x) => x.f === f));
  return (
    <div className="stack">
      <section className="card">
        <h2>All sensors <span className="muted small">{data ? found.length : error ? "" : "loading…"}</span></h2>
        {error && <p className="error">{error}</p>}
        {data?.error && <p className="error small">{data.error}</p>}
        {data && !found.length && <p className="muted">No device has a sensor yet. <a href={href("Devices", NEW_DEVICE)}>Add a device</a></p>}
        <div className="feature-options">{found.map(({ f, d }) => <SensorCard key={`${d.name}/${f}`} device={d} feature={f} />)}</div>
      </section>
      {data && found.length > 0 && free.length > 0 && (
        <section className="card">
          <h2>Not in use</h2>
          <div className="feature-options">
            {free.map((f) => (
              <div key={f} className="feature-option">
                <span className="feature-icon"><Icon name={FEATURES[f].icon} /></span>
                <span className="feature-option-text"><strong>{FEATURES[f].name}</strong><span className="muted small">{FEATURES[f].what}</span></span>
              </div>
            ))}
          </div>
          <p className="muted small">Add one to the options of a device, under <a href={href("Devices")}>Devices</a>.</p>
        </section>
      )}
    </div>
  );
}

function SensorCard({ device: d, feature: f }: { device: Device; feature: Sensor }) {
  const note = noteOf(d, f, true), agent = agentOf(d, f), { model } = specOf(f, agent), id = idOf(agent);
  return (
    <a className="feature-option sensor-card" href={href("Sensors", d.name, f)}>
      <span className="feature-icon"><Icon name={FEATURES[f].icon} /></span>
      <span className="feature-option-text">
        <strong>{FEATURES[f].name}</strong>
        <span className="small">{d.name}</span>
        {(model || id) && <span className="muted small">{[model, id && id.length < 20 && `ID ${id}`].filter(Boolean).join(" · ")}</span>}
        <span className={`badge sev ${note.cls}`}>{note.text}</span>
      </span>
    </a>
  );
}

/** The one that the sensor itself has, not one that we gave it. */
function idOf(a: PiAgent | undefined): string | null {
  const id = a?.sensor_id ?? a?.hardware?.id;
  return id ? String(id) : null;
}

// ------------------------------------------------------------------------------ one sensor

function One({ device: d, feature: f, ...access }: Access & { device: Device; feature: FeatureName }) {
  const { name, icon, what, software } = FEATURES[f];
  const agent = agentOf(d, f), note = noteOf(d, f, d.features.includes(f)), spec = specOf(f, agent);
  const problem = d.problems.find((p) => p.part === f && p.kind === "fault");
  // Only a sentinel of the newest version tells these.
  const old = software === "sentinel" && f !== "network" && d.ts != null && agent != null && agent.state === "running" && !agent.hardware;
  return (
    <div className="stack">
      <nav className="row pager-start" aria-label="Where this is">
        <a href={href("Sensors")}>All sensors</a><span className="muted" aria-hidden="true">/</span><a href={href("Devices", d.name)}>{d.name}</a>
      </nav>
      <section className="card">
        <div className="sensor-head">
          <span className="feature-icon"><Icon name={icon} /></span>
          <div><h2>{name} <span className={`badge sev ${note.cls}`}>{note.text}</span></h2><p className="muted small">{what}</p></div>
          <a className="button ghost" href={href(PAGE[f], d.name)}>{f === "ledstrip" ? "Alarm lights" : `Open ${PAGE[f]}`}</a>
        </div>
        {problem && <p className="notice">{sentence(problem.text)}</p>}
        <Facts facts={[
          ["Sensor ID", idOf(agent) ?? (f === "network" ? null : old && f !== "air" ? "not reported yet" : "none reported")],
          ["Model", spec.model ?? (old ? "not reported yet" : null)],
          ["Device", <a href={href("Devices", d.name)}>{d.name}</a>],
          ["Connected by", connection(agent) ?? spec.connection],
          ["Raspberry Pi", d.health?.model ?? null],
          ["Its program reported", when(agent?.updated) ?? (d.reported ? ago(new Date(d.reported * 1000).toISOString()) : null)],
        ]} />
        {f === "air" && idOf(agent) && <p className="muted small">The Pi trusts only the sensor with this ID, and tells you when a different one is plugged in.</p>}
        {old && <p className="muted small">Update the program on this Pi to see {f === "air" ? "its USB adapter" : "more about it"} here: <code>cd ~/sentinel_sensor_gear && git pull && sudo ./deploy/install.sh</code></p>}
      </section>
      <section className="card">
        <h2>Now</h2>
        {!d.online && d.ts != null && <p className="muted small">{d.name} is offline: this is what it last said.</p>}
        {f === "air" && d.ts != null && <LatestAir {...access} device={d} />}
        <Facts facts={now(d, f, agent)} empty="Nothing reported yet." />
      </section>
      <section className="card">
        <h2>Specification</h2>
        <Facts facts={spec.facts} empty={old ? "Shown once the Pi reports the model." : "The model is not known, so there is no data sheet to show."} />
        {spec.facts.length > 0 && spec.source && <p className="muted small">{spec.source}</p>}
      </section>
    </div>
  );
}

function Facts({ facts, empty }: { facts: Fact[]; empty?: string }) {
  const known = facts.filter(([, value]) => has(value));
  if (!known.length) return empty ? <p className="muted">{empty}</p> : null;
  return <dl className="facts">{known.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

function connection(a: PiAgent | undefined): string | null {
  const { port, usb, usb_name } = a?.hardware ?? {};
  const at = port ?? (a?.agent === "air" && typeof a.sensor === "string" ? a.sensor.match(/^open on (.+)/)?.[1] : null);
  if (!at) return null;
  return `USB, ${at}${usb ? ` (${[usb_name, usb].filter(Boolean).join(", ")})` : ""}`;
}

/** What it does at the moment and how it is set up. */
function now(d: Device, f: FeatureName, a: PiAgent | undefined): Fact[] {
  const s = d.settings, every = d.collection?.publish_seconds, pause = d.collection?.working_period_min;
  const limit = (value: number | null | undefined) => (value == null ? "off" : `${value} µg/m³`);
  switch (f) {
    case "air": return [
      ["Stores a reading", every ? `every ${every < 60 ? `${every} s` : `${Math.round(every / 6) / 10} min`}` : null],
      ["Measures", pause == null ? null : pause ? `every ${pause} min; its laser rests in between` : "all the time"],
      ["PM2.5 alarm at", s && limit(s.pm25_alarm)], ["PM10 alarm at", s && limit(s.pm10_alarm)],
      ["Problem", a?.sensor_problem ? String(a.sensor_problem) : null],
      ["Last upload", when(a?.last_upload)], ["Waiting to upload", a?.outbox ? `${a.outbox} readings` : null],
    ];
    case "camera": return [
      ["Picture", a?.mode ? `${a.mode} mode${a.mode_setting === "auto" ? ", chosen by the light" : ""}` : null],
      ["Light", a?.lux != null ? `${Math.round(Number(a.lux))} lux` : null],
      ["Movement alerts", s?.armed == null ? null : s.armed ? "on" : "off"], ["Clips", a?.clips ? String(a.clips) : null],
      ["Last picture", when(a?.last_capture)], ["Last movement", when(a?.last_motion)],
    ];
    case "temperature": {
      const latest = (a?.latest ?? {}) as { temperature?: number; humidity?: number; pressure?: number };
      return [
        ["Temperature", latest.temperature != null ? `${latest.temperature.toFixed(1)} °C` : null],
        ["Humidity", latest.humidity != null ? `${Math.round(latest.humidity)}%` : null],
        ["Air pressure", latest.pressure != null ? `${Math.round(latest.pressure)} hPa` : null],
        ["Last upload", when(a?.last_upload)], ["Waiting to upload", a?.outbox ? `${a.outbox} readings` : null],
      ];
    }
    case "network": return [
      ["Scanning", a?.authorized == null ? null : a.authorized ? "allowed on this network" : "not allowed on this network yet"],
      ["Watches traffic with", a?.collector ? String(a.collector) : null], ["Devices found", a?.devices != null ? String(a.devices) : null],
      ["Last search for devices", when(a?.last_discovery)], ["Last port scan", when(a?.last_portscan)], ["Last sent to the dashboard", when(a?.cloud_upload)],
    ];
    case "ledstrip": return [
      ["Name", d.strip?.name], ["Asked for the alarm lights", when(d.strip?.seen)], ["State", a?.detail],
    ];
    case "microphones": return [["State", a?.detail]];
  }
}

function LatestAir({ session, onAuthError, device }: Access & { device: Device }) {
  const { data } = usePoll<Air>(session, `/v1/air?hours=24&device=${encodeURIComponent(device.name)}`, 60_000, onAuthError);
  const latest = data?.latest;
  if (!latest) return null;
  return <Facts facts={[["PM2.5", `${latest.pm25} µg/m³`], ["PM10", `${latest.pm10} µg/m³`], ["Measured", ago(new Date(latest.ts * 1000).toISOString())]]} />;
}
