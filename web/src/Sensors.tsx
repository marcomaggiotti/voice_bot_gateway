// Every sensor of every device in one column, by its ID, and a page about each: what it is, how it is set up and doing.
// The user can enter the ID, brand and model of a sensor that does not report them, or replace what it reports.
import { FormEvent, ReactNode, useId, useState } from "react";
import { Access, ViewProps, href } from "./App";
import { Air, Device, Identity, PiAgent, call } from "./api";
import { PAGE, sentence } from "./checks";
import { noteOf, useSave } from "./DeviceForm";
import Icon from "./Icon";
import { ago, usePoll } from "./hooks";
import { FEATURES, FEATURE_NAMES, FeatureName, NEW_DEVICE, Sensor, isFeature } from "./sensors";
import { knownModels, specOf } from "./specs";

const agentOf = (d: Device, f: FeatureName): PiAgent | undefined => d.agents.find((a) => a.agent === (f === "network" ? "net" : f));
const has = (value: unknown) => value != null && value !== "" && value !== false;
const when = (iso: unknown) => (typeof iso === "string" && iso ? ago(iso) : null);
type Fact = [string, ReactNode];
type Reload = { reload: () => unknown };

export default function Sensors({ session, onAuthError, devices: { data, error, reload }, device: name, page }: ViewProps) {
  const device = data?.devices.find((d) => d.name === name);
  if (name && page) {
    if (!data) return <p className={error ? "error" : "muted"}>{error ?? "Loading…"}</p>;
    if (device && isFeature(page) && (device.features.includes(page) || device.sensors.includes(page as Sensor))) {
      return <One key={`${name}/${page}`} session={session} onAuthError={onAuthError} device={device} feature={page} reload={reload} />;
    }
    return <section className="card"><p className="muted">{name} has no such sensor (any more). <a href={href("Sensors")}>All sensors</a></p></section>;
  }
  const kinds = FEATURE_NAMES.filter((f): f is Sensor => f !== "ledstrip");
  const used = (data?.devices ?? []).filter((d) => !d.retired);
  const found = kinds.flatMap((f) => used.filter((d) => d.features.includes(f)).map((d) => ({ f, d })));
  const free = kinds.filter((f) => !found.some((x) => x.f === f));
  return (
    <div className="stack">
      <section className="sensors-title">
        <h2>All sensors <span className="muted small">{data ? found.length : error ? "" : "loading…"}</span></h2>
        {error && <p className="error">{error}</p>}
        {data?.error && <p className="error small">{data.error}</p>}
        {data && !found.length && <p className="muted">No device has a sensor yet. <a href={href("Devices", NEW_DEVICE)}>Add a device</a></p>}
        </section>
      {found.map(({ f, d }) => <SensorCard key={`${d.name}/${f}`} session={session} onAuthError={onAuthError} device={d} feature={f} reload={reload} />)}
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

/** What is known of a sensor: what the user entered, or else what it reports itself. */
function identityOf(d: Device, f: FeatureName) {
  const agent = agentOf(d, f), entered: Identity = d.identities?.[f] ?? {}, spec = specOf(f, agent, entered.model);
  const reported = agent?.sensor_id ?? agent?.hardware?.id, reportedId = reported ? String(reported) : undefined;
  return { agent, entered, spec, reportedId, id: entered.id ?? reportedId, brand: entered.brand ?? spec.brand, model: entered.model ?? spec.model };
}

function SensorCard({ device: d, feature: f, reload, ...access }: Access & Reload & { device: Device; feature: Sensor }) {
  const { agent, spec, id, reportedId, brand, model } = identityOf(d, f);
  const [editing, setEditing] = useState(false);
  const note = noteOf(d, f, true), page = href("Sensors", d.name, f);
  const form = { ...access, device: d, feature: f, reload };
  return (
    <article className="card sensor-card" aria-label={`${id ?? "No ID"}: ${FEATURES[f].name} of ${d.name}`}>
      <div className="sensor-head">
        <span className="feature-icon"><Icon name={FEATURES[f].icon} /></span>
        <div>
          <h3>{id ? <a href={page}>{id}</a> : "No ID yet"} <span className={`badge sev ${note.cls}`}>{note.text}</span></h3>
          <p className="muted small">{FEATURES[f].name}{id && reportedId && id !== reportedId && ` · its own ID is ${reportedId}`}</p>
        </div>
        {!editing && <button type="button" className="ghost small" onClick={() => setEditing(true)}>Edit</button>}
      </div>
      {editing ? <IdentityForm {...form} onDone={() => setEditing(false)} /> : !id && <AskId {...form} />}
      <Facts facts={[
        ["Brand", <>{brand ?? "Not known"}{model && <span className="muted small"> {model}</span>}</>],
        ["Specification", <>{spec.brief ?? "Not known"} <a className="small" href={page}>Details</a></>],
        ["Device linked", <a href={href("Devices", d.name)}>{d.name}</a>],
        ["Data available", <DataAvailable {...access} device={d} feature={f} agent={agent} />],
      ]} />
      {!model && f !== "network" && !editing && (
        <p className="muted small">This {FEATURES[f].name.toLowerCase()} does not report its model. Press Edit to enter it.</p>
      )}
    </article>
  );
}

const DATA: Record<Sensor, string> = {
  air: "PM2.5 and PM10", camera: "Live view, pictures and clips", temperature: "Temperature", network: "Devices on the network and their risks",
  microphones: "Loudness, commands and sound alerts",
};

/** What the sensor delivers, with the latest of it, and the page that shows it. */
function DataAvailable({ device: d, feature: f, agent: a, ...access }: Access & { device: Device; feature: Sensor; agent: PiAgent | undefined }) {
  const latest = (a?.latest ?? {}) as Climate;
  const kinds = f === "temperature" ? ["Temperature", latest.humidity != null && "humidity", latest.pressure != null && "air pressure"].filter(Boolean).join(", ") : DATA[f];
  return (
    <>
      <a href={href(PAGE[f], d.name)}>{kinds}</a>
      <span className="muted small latest">{f === "air" ? <LastAir {...access} device={d} /> : latestOf(f, a) ?? "nothing reported yet"}</span>
    </>
  );
}

type Climate = { temperature?: number; humidity?: number; pressure?: number };

function latestOf(f: Sensor, a: PiAgent | undefined): string | null {
  const latest = (a?.latest ?? {}) as Climate;
  switch (f) {
    case "camera": return a?.last_motion ? `last movement ${when(a.last_motion)}` : a?.last_capture ? `last picture ${when(a.last_capture)}` : null;
    case "temperature": return latest.temperature != null ? `${latest.temperature.toFixed(1)} °C` : null;
    case "network": return a?.devices != null ? `${a.devices} devices found` : null;
    case "microphones": return a?.detail ?? null;
    default: return null;
  }
}

function LastAir({ session, onAuthError, device }: Access & { device: Device }) {
  const { data, error } = useAir({ session, onAuthError }, device);
  if (!data) return error ? "could not be read" : "loading…";
  const latest = data.latest;
  return latest ? `${latest.pm25} and ${latest.pm10} µg/m³, ${ago(new Date(latest.ts * 1000).toISOString())}` : "none in the last 24 h";
}

const useAir = ({ session, onAuthError }: Access, d: Device) =>
  usePoll<Air>(session, `/v1/air?hours=24&device=${encodeURIComponent(d.name)}`, 60_000, onAuthError);

// ------------------------------------------------------------------------------ which sensor it is

type FormProps = Access & Reload & { device: Device; feature: FeatureName };

function useIdentity({ device: d, feature: f, reload, ...access }: FormProps, onDone?: () => void) {
  const { busy, error, save } = useSave(access);
  const store = (identity: Identity) => save(async () => {
    await call(access.session, `/v1/admin/devices/${encodeURIComponent(d.name)}/sensors/${f}`, { method: "PUT", body: JSON.stringify(identity) });
    await reload();
    onDone?.();
  });
  return { busy, error, store };
}

/** For a sensor that has none: only the question. */
function AskId(props: FormProps) {
  const { busy, error, store } = useIdentity(props);
  const [id, setId] = useState("");
  const entered = props.device.identities?.[props.feature];
  const submit = (e: FormEvent) => { e.preventDefault(); void store({ ...entered, id: id.trim() }); };
  return (
    <form className="ask-id" onSubmit={submit}>
      <label>Which ID does this sensor have?
        <span className="row">
          <input value={id} onChange={(e) => setId(e.target.value)} maxLength={64} placeholder={`${props.feature}-01`} autoComplete="off" spellCheck={false} />
          <button type="submit" disabled={busy || !id.trim()}>{busy ? "Saving…" : "Save"}</button>
        </span>
      </label>
      <p className="muted small">It does not report one. Use the number printed on it, or any name you like.</p>
      {error && <p className="error small" role="alert">{error}</p>}
    </form>
  );
}

function IdentityForm({ onDone, ...props }: FormProps & { onDone: () => void }) {
  const { device: d, feature: f } = props, { entered, reportedId, agent } = identityOf(d, f), own = specOf(f, agent);
  const { busy, error, store } = useIdentity(props, onDone);
  const [values, setValues] = useState({ id: entered.id ?? "", brand: entered.brand ?? "", model: entered.model ?? "" });
  const models = useId();
  const field = (key: keyof Identity, label: string, reported?: string) => (
    <label>{label}
      <input value={values[key]} onChange={(e) => setValues({ ...values, [key]: e.target.value })} maxLength={64} placeholder={reported}
             autoFocus={key === "id"} autoComplete="off" spellCheck={false} list={key === "model" ? models : undefined} />
      {reported && <span className="muted small">Leave it empty to use {reported}</span>}
    </label>
  );
  return (
    <form className="identity" onSubmit={(e) => { e.preventDefault(); void store(values); }}>
      <div className="identity-fields">{field("id", "ID", reportedId)}{field("brand", "Brand", own.brand)}{field("model", "Model", own.model)}</div>
      <datalist id={models}>{knownModels(f).map((m) => <option key={m} value={m} />)}</datalist>
      {f === "air" && reportedId && <p className="muted small">This is for the dashboard. The Pi goes on checking that the sensor is the one with its own ID, {reportedId}.</p>}
      {error && <p className="error small" role="alert">{error}</p>}
      <div className="row"><button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" className="ghost" disabled={busy} onClick={onDone}>Cancel</button></div>
    </form>
  );
}

// ------------------------------------------------------------------------------ one sensor

function One({ device: d, feature: f, reload, ...access }: Access & Reload & { device: Device; feature: FeatureName }) {
  const { name, icon, what, software } = FEATURES[f];
  const { agent, spec, id, reportedId, brand, model } = identityOf(d, f), note = noteOf(d, f, d.features.includes(f));
  const [editing, setEditing] = useState(false);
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
          <div><h2>{id ?? name} <span className={`badge sev ${note.cls}`}>{note.text}</span></h2><p className="muted small">{id ? `${name}: ${what}` : what}</p></div>
          {!editing && d.features.includes(f) && <button type="button" className="ghost" onClick={() => setEditing(true)}>Edit</button>}
          <a className="button ghost" href={href(PAGE[f], d.name)}>{f === "ledstrip" ? "Alarm lights" : `Open ${PAGE[f]}`}</a>
        </div>
        {editing && <IdentityForm {...access} device={d} feature={f} reload={reload} onDone={() => setEditing(false)} />}
        {problem && <p className="notice">{sentence(problem.text)}</p>}
        <Facts facts={[
          ["ID", id ?? "none yet"], ["Its own ID", id !== reportedId ? reportedId : null],
          ["Brand", brand], ["Model", model ?? (f === "network" || f === "ledstrip" ? null : "not known")],
          ["Device", <a href={href("Devices", d.name)}>{d.name}</a>],
          ["Connected by", connection(agent) ?? spec.connection],
          ["Raspberry Pi", d.health?.model ?? null],
          ["Its program reported", when(agent?.updated) ?? (d.reported ? ago(new Date(d.reported * 1000).toISOString()) : null)],
        ]} />
        {f === "air" && reportedId && <p className="muted small">The Pi trusts only the sensor whose own ID is {reportedId}, and tells you when a different one is plugged in.</p>}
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
        <Facts facts={spec.facts} empty={model ? "There is no data sheet for this model here." : "Shown once the model is known: press Edit to enter it."} />
        {f !== "network" && f !== "ledstrip" && spec.facts.length > 0 && <p className="muted small">Typical values of this model, not measured on yours.</p>}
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
  if (a?.hardware?.address) return `Camera cable, ${a.hardware.address}`;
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
      const latest = (a?.latest ?? {}) as Climate;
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
  const latest = useAir({ session, onAuthError }, device).data?.latest;
  if (!latest) return null;
  return <Facts facts={[["PM2.5", `${latest.pm25} µg/m³`], ["PM10", `${latest.pm10} µg/m³`], ["Measured", ago(new Date(latest.ts * 1000).toISOString())]]} />;
}
