// How a device is reached at home, and what it needs to communicate. The gateway is on the internet and cannot open a
// connection into the home network: a device calls the gateway. So its address is for the commands that the user runs.
import { FormEvent, useState } from "react";
import type { Access } from "./App";
import { Device, DeviceList, Login, call } from "./api";
import { useSave } from "./DeviceForm";
import { Command } from "./DeviceSetup";
import { FEATURES, FeatureName } from "./sensors";

type Draft = { address: string; user: string; port: string };
export const noLogin: Draft = { address: "", user: "", port: "22" };

const LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/, USER = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const isIp4 = (a: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a) && a.split(".").every((n) => Number(n) < 256);
const isIp = (a: string) => isIp4(a) || (a.includes(":") && /^[0-9a-fA-F:.]+$/.test(a));
const isAddress = (a: string) => isIp(a) || (!/^\d+$/.test(a.split(".").at(-1)!) && a.split(".").every((l) => LABEL.test(l)));
const isPort = (p: string) => /^\d{1,5}$/.test(p) && Number(p) > 0 && Number(p) < 65536;

/** Null: something is missing or wrong. The gateway checks it again. */
export function loginOf(d: Draft): Login | null {
  const address = d.address.trim(), user = d.user.trim();
  return isAddress(address) && USER.test(user) && isPort(d.port) ? { address, user, port: Number(d.port) } : null;
}

export function LoginFields({ draft: d, onChange }: { draft: Draft; onChange: (d: Draft) => void }) {
  const address = d.address.trim(), user = d.user.trim();
  const wrong = address && !isAddress(address) ? "Use an IP address like 192.168.1.50, or a name like attic.local, without http://."
    : user && !USER.test(user) ? "This is not a user name of a Raspberry Pi."
    : d.port && !isPort(d.port) ? "A port is a number from 1 to 65535." : null;
  const field = { autoComplete: "off", autoCapitalize: "none", spellCheck: false } as const;
  return (
    <fieldset className="login-fields">
      <legend>How do you reach it at home?</legend>
      <div className="row">
        <label>IP address or name
          <input {...field} value={d.address} placeholder="192.168.1.50" maxLength={253} aria-invalid={!!address && !isAddress(address)}
                 onChange={(e) => onChange({ ...d, address: e.target.value })} /></label>
        <label>User name on the Pi
          <input {...field} value={d.user} placeholder="pi" maxLength={32} aria-invalid={!!user && !USER.test(user)}
                 onChange={(e) => onChange({ ...d, user: e.target.value })} /></label>
        <label className="port">SSH port
          <input {...field} value={d.port} inputMode="numeric" maxLength={5} aria-invalid={!isPort(d.port)}
                 onChange={(e) => onChange({ ...d, port: e.target.value.trim() })} /></label>
      </div>
      <span className={wrong ? "error small" : "muted small"} role={wrong ? "alert" : undefined}>
        {wrong ?? <>On the Pi, <code>hostname -I</code> shows its IP address and <code>whoami</code> the user name. Your router lists the addresses too.
          The password is never asked for here.</>}
      </span>
    </fieldset>
  );
}

/** What the gateway must have so that this device can send. Of the keys it only says whether there is one. */
export function Ready({ ready, features }: { ready: DeviceList["ready"]; features: FeatureName[] }) {
  if (!ready || !features.length) return null;
  const has = (software: string) => features.some((f) => FEATURES[f].software === software);
  const parts = [
    { name: "Address of the gateway", ok: true, text: ready.gateway },
    ...(has("sentinel") ? [
      { name: "Database for the readings", ok: ready.cosmos, text: ready.cosmos ? "Azure Cosmos DB is set up. The installer asks for its primary key." : "Set COSMOS_ENDPOINT and COSMOS_KEY in Render." },
      { name: "Key for the sentinels", ok: ready.sentinel_key, text: ready.sentinel_key ? "The installer asks for it: SENTINEL_DEVICE_KEY in Render." : "Set SENTINEL_DEVICE_KEY in Render, for pictures and live view." },
    ] : []),
    ...(has("assistant") ? [
      { name: "Key for the voice assistant", ok: ready.assistant_key, text: ready.assistant_key ? "The installer asks for it: GATEWAY_API_KEY in Render." : "Set GATEWAY_API_KEY in Render." },
    ] : []),
  ];
  return (
    <div className="setting">
      <span className="label">What it needs to communicate</span>
      <ul className="ready">
        {parts.map((p) => (
          <li key={p.name}><span className={`badge sev ${p.ok ? "good" : "high"}`}>{p.ok ? "Ready" : "Missing"}</span>
            <span><strong>{p.name}</strong> <span className="muted small">{p.text}</span></span></li>
        ))}
      </ul>
      <span className="muted small">The device calls the gateway, over HTTPS. Your router needs no open port.</span>
    </div>
  );
}

/** On the page of a device: the command to log in, and the form to change it. */
export default function DeviceLogin({ device: d, reload, ...access }: Access & { device: Device; reload: () => Promise<unknown> }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const { busy, error, save } = useSave(access);
  if (d.login === undefined || d.retired) return null;
  const known = d.login, reported = d.health?.ip;
  const moved = known && reported && isIp4(known.address) && reported !== known.address;
  const login = draft && loginOf(draft);
  const open = () => setDraft(known ? { ...known, address: moved ? reported : known.address, port: String(known.port) } : { ...noLogin, address: reported ?? "" });

  function store(e: FormEvent) {
    e.preventDefault();
    void save(async () => {
      await call(access.session, `/v1/admin/devices/${encodeURIComponent(d.name)}`, { method: "PUT", body: JSON.stringify({ login }) });
      await reload();
      setDraft(null);
    });
  }
  return (
    <section className="card panel">
      <h2>Log in at home</h2>
      {draft ? (
        <form className="panel" onSubmit={store}>
          <LoginFields draft={draft} onChange={setDraft} />
          {error && <p className="error small" role="alert">{error}</p>}
          <div className="row pager-start">
            <button type="submit" disabled={busy || !login}>{busy ? "Saving…" : "Save"}</button>
            <button type="button" className="ghost" onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </form>
      ) : known ? (
        <>
          <p className="muted small">On a computer in the same network, in a terminal (on Windows: PowerShell):</p>
          <Command>{`ssh ${known.port === 22 ? "" : `-p ${known.port} `}${known.user}@${moved ? reported : known.address}`}</Command>
          {moved && <p className="small">Its address is now {reported}; you entered {known.address}. A fixed address in your router prevents that.</p>}
          <div className="row pager-start"><button type="button" className="ghost" onClick={open}>Change</button></div>
        </>
      ) : (
        <>
          <p className="muted">Its IP address and user name are not known here yet. With them, you get the command to log in{d.ts ? "" : ", also in the steps that set it up"}.</p>
          <div className="row pager-start"><button type="button" onClick={open}>Add IP address</button></div>
        </>
      )}
    </section>
  );
}
