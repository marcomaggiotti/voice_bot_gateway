// Adding a device, and changing or removing one: what it should have, and whether to watch it.
import { FormEvent, useRef, useState } from "react";
import { Access, href } from "./App";
import { AuthError, Device, DeviceList, call } from "./api";
import { sentence } from "./checks";
import { Switch } from "./controls";
import { Command } from "./DeviceSetup";
import Icon from "./Icon";
import { FEATURES, FEATURE_NAMES, FeatureName } from "./sensors";

const PATH = "/v1/admin/devices";
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
type Reload = { reload: () => Promise<void> };

/** Sends a change; one at a time, and says why it failed. */
function useSave({ onAuthError }: Access) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  async function save(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setError((e as Error).message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, save };
}

/** One tile for each option. `note`: how it is doing. */
function FeatureTiles({ on, label, note, onToggle }: {
  on: FeatureName[]; label: string; note?: (f: FeatureName) => { cls: string; text: string }; onToggle: (f: FeatureName) => void;
}) {
  return (
    <div className="feature-options" role="group" aria-label={label}>
      {FEATURE_NAMES.map((f) => {
        const { name, what, icon } = FEATURES[f], state = note?.(f);
        return (
          <button type="button" key={f} role="switch" aria-checked={on.includes(f)} className="feature-option" onClick={() => onToggle(f)}>
            <span className="feature-icon"><Icon name={icon} /></span>
            <span className="feature-option-text">
              <strong>{name}</strong>
              <span className="muted small">{what}</span>
              {state && <span className={`badge sev ${state.cls}`}>{state.text}</span>}
            </span>
            <span className="tick" aria-hidden="true">{on.includes(f) ? "✓" : ""}</span>
          </button>
        );
      })}
    </div>
  );
}

const toggled = (on: FeatureName[], f: FeatureName) => FEATURE_NAMES.filter((n) => (n === f ? !on.includes(n) : on.includes(n)));

// ------------------------------------------------------------------------------- a new one

export function AddDevice({ list, reload, ...access }: Access & Reload & { list: DeviceList | null }) {
  const [name, setName] = useState("");
  const [features, setFeatures] = useState<FeatureName[]>([]);
  const [watch, setWatch] = useState(true);
  const { busy, error, save } = useSave(access);
  const wanted = name.trim();
  const same = list?.devices.find((d) => !d.retired && d.name.toLowerCase() === wanted.toLowerCase());
  const badName = wanted !== "" && !NAME.test(wanted);

  function add(e: FormEvent) {
    e.preventDefault();
    void save(async () => {
      await call(access.session, PATH, { method: "POST", body: JSON.stringify({ name: wanted, features, watch }) });
      await reload();
      location.hash = href("Devices", wanted);
    });
  }
  return (
    <form className="card panel" onSubmit={add}>
      <h2>Add a device</h2>
      <label className="device-name">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="attic_pi" maxLength={64} autoFocus autoCapitalize="none"
               autoComplete="off" spellCheck={false} aria-invalid={badName || !!same} aria-describedby="name-hint" />
        <span id="name-hint" className={badName || same ? "error small" : "muted small"}>
          {same ? <>There is already a device called {same.name}. <a href={href("Devices", same.name)}>Change its options</a></>
            : badName ? "Use only letters, digits, _ - and . and start with a letter or digit."
            : "A Raspberry Pi that already reports appears here by itself."}
        </span>
      </label>
      <div className="setting">
        <span className="label">What should it have?</span>
        <FeatureTiles label="What should it have?" on={features} onToggle={(f) => setFeatures((on) => toggled(on, f))} />
      </div>
      <Switch label="Tell me when it is offline or a part stops working" on={watch} onChange={setWatch} />
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row pager-start">
        <button type="submit" disabled={busy || !wanted || badName || !!same || !features.length}>{busy ? "Adding…" : "Add device"}</button>
        <a href={href("Devices")}>Cancel</a>
        <span className="muted small">Next you get the commands that set it up.</span>
      </div>
    </form>
  );
}

// --------------------------------------------------------------------------- one that exists

export function DeviceOptions({ device: d, reload, ...access }: Access & Reload & { device: Device }) {
  const { busy, error, save } = useSave(access);
  const [draft, setDraft] = useState<FeatureName[] | null>(null); // until the gateway has answered
  const [hint, setHint] = useState<string | null>(null);
  const on = draft ?? d.features;
  const change = (changes: { features?: FeatureName[]; watch?: boolean }) => save(async () => {
    try {
      await call(access.session, `${PATH}/${encodeURIComponent(d.name)}`, { method: "PUT", body: JSON.stringify(changes) });
      await reload();
    } finally {
      setDraft(null);
    }
  });
  function toggle(f: FeatureName) {
    const next = toggled(on, f);
    setHint(next.length ? null : "A device needs at least one option. If it is no longer used, remove it.");
    if (!next.length || busy) return;
    setDraft(next);
    void change({ features: next });
  }
  const tooOld = d.clock != null && d.applied == null;
  const ofAssistant = d.software.includes("assistant");
  return (
    <section className="card panel">
      <h2>Options <span className="muted small" role="status">{busy ? "Saving…" : "saved as you change them"}</span></h2>
      <FeatureTiles label="Options" on={on} note={(f) => noteOf(d, f, on.includes(f))} onToggle={toggle} />
      {(error || hint) && <p className="error small" role="alert">{error ?? hint}</p>}
      {tooOld && (
        <div className="notice">
          <p>The program on this Pi is too old to switch its options. Update it, on the Pi:</p>
          <Command>cd ~/sentinel_sensor_gear && git pull && sudo ./deploy/install.sh</Command>
        </div>
      )}
      {ofAssistant && (
        <p className="muted small">The voice assistant's parts are not switched from here: these options say what it should have, and you are
          told when one does not work. Its LED strip is switched on and off on the Pi's own Lights page.</p>
      )}
      <Switch label="Tell me when it is offline or a part stops working" on={d.watch} disabled={busy} onChange={(watch) => void change({ watch })} />
      <Remove device={d} reload={reload} {...access} />
    </section>
  );
}

/** An option in a few words. A sentinel switches its own programs, so there it can take a moment. */
function noteOf(d: Device, f: FeatureName, on: boolean): { cls: string; text: string } {
  const problem = d.problems.find((p) => p.part === f);
  const running = FEATURES[f].software === "sentinel" ? d.applied?.includes(f) : undefined;
  if (running !== undefined && running !== on) return { cls: "medium", text: `${on ? "On" : "Off"} as soon as the Pi ${d.online ? "has it" : "is back"}` };
  if (!on) return { cls: "info", text: "Off" };
  if (problem) return problem.kind === "fault" ? { cls: "high", text: "Does not work" } : { cls: "info", text: sentence(problem.text) };
  const program = d.problems.find((p) => p.part === FEATURES[f].software);
  if (!d.ts && !d.strip) return { cls: "info", text: "Not set up yet" };
  return program || !d.online ? { cls: "info", text: "Not known now" } : { cls: "good", text: "Works" };
}

function Remove({ device: d, reload, ...access }: Access & Reload & { device: Device }) {
  const [sure, setSure] = useState(false);
  const { busy, error, save } = useSave(access);
  if (d.online) return <p className="muted small">To remove this device, switch it off first: its next report would bring it back.</p>;
  const remove = () => save(async () => {
    await call(access.session, `${PATH}/${encodeURIComponent(d.name)}`, { method: "DELETE" });
    location.hash = href("Devices");
    await reload();
  });
  return (
    <div className="remove">
      {!sure ? <button type="button" className="ghost" onClick={() => setSure(true)}>Remove this device</button> : (
        <>
          <span>Remove <strong>{d.name}</strong> from this list? {d.ts ? "Its readings and pictures stay stored, and it comes back if it reports again." : ""}</span>
          <span className="row">
            <button type="button" className="danger" disabled={busy} onClick={remove}>{busy ? "Removing…" : "Remove"}</button>
            <button type="button" className="ghost" onClick={() => setSure(false)}>Keep it</button>
          </span>
        </>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}
