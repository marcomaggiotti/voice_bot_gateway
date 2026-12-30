// Adding a device, and changing or removing one: what it should have, and whether to watch it.
import { FormEvent, ReactNode, useRef, useState } from "react";
import { Access, href } from "./App";
import { AuthError, Device, DeviceList, call } from "./api";
import { sentence } from "./checks";
import { Switch } from "./controls";
import { Command, NAMES } from "./DeviceSetup";
import { LoginFields, Ready, loginOf, noLogin } from "./DeviceLogin";
import Icon from "./Icon";
import { FEATURES, FEATURE_NAMES, FeatureName } from "./sensors";

const PATH = "/v1/admin/devices";
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
type Reload = { reload: () => Promise<unknown> };

/** Sends a change; one at a time, and says why it failed. */
export function useSave({ onAuthError }: Access) {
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

/** One tile for each option there is, to choose some. */
function FeatureTiles({ on, label, onToggle }: { on: FeatureName[]; label: string; onToggle: (f: FeatureName) => void }) {
  return (
    <div className="feature-options" role="group" aria-label={label}>
      {FEATURE_NAMES.map((f) => {
        const { name, what, icon } = FEATURES[f];
        return (
          <button type="button" key={f} role="switch" aria-checked={on.includes(f)} className="feature-option" onClick={() => onToggle(f)}>
            <span className="feature-icon"><Icon name={icon} /></span>
            <span className="feature-option-text">
              <strong>{name}</strong>
              <span className="muted small">{what}</span>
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
  const [draft, setDraft] = useState(noLogin);
  const login = loginOf(draft);
  const { busy, error, save } = useSave(access);
  const wanted = name.trim();
  const same = list?.devices.find((d) => !d.retired && d.name.toLowerCase() === wanted.toLowerCase());
  const badName = wanted !== "" && !NAME.test(wanted);

  function add(e: FormEvent) {
    e.preventDefault();
    void save(async () => {
      await call(access.session, PATH, { method: "POST", body: JSON.stringify({ name: wanted, features, watch, login }) });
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
      <LoginFields draft={draft} onChange={setDraft} />
      <div className="setting">
        <span className="label">What should it have?</span>
        <FeatureTiles label="What should it have?" on={features} onToggle={(f) => setFeatures((on) => toggled(on, f))} />
      </div>
      <Ready ready={list?.ready} features={features} />
      <Switch label="Tell me when it is offline or a part stops working" on={watch} onChange={setWatch} />
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row pager-start">
        <button type="submit" disabled={busy || !wanted || badName || !!same || !login || !features.length}>{busy ? "Adding…" : "Add device"}</button>
        <a href={href("Devices")}>Cancel</a>
        <span className="muted small">Next: the steps that set it up, with these values filled in.</span>
      </div>
    </form>
  );
}

// --------------------------------------------------------------------------- one that exists

export function DeviceOptions({ device: d, reload, ...access }: Access & Reload & { device: Device }) {
  const { busy, error, save } = useSave(access);
  const [draft, setDraft] = useState<FeatureName[] | null>(null); // until the gateway has answered
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState<FeatureName | null>(null); // the one to remove, if the user is sure
  const cards = useRef<HTMLDivElement>(null);
  const on = draft ?? d.features;
  // Removed here, but still running on the Pi.
  const stopping = FEATURE_NAMES.filter((f) => !on.includes(f) && d.chosen && d.applied?.includes(f));
  const missing = FEATURE_NAMES.filter((f) => !on.includes(f) && !stopping.includes(f));

  const change = (changes: { features?: FeatureName[]; watch?: boolean }) => save(async () => {
    try {
      await call(access.session, `${PATH}/${encodeURIComponent(d.name)}`, { method: "PUT", body: JSON.stringify(changes) });
      await reload();
    } finally {
      setDraft(null);
    }
  });
  function toggle(f: FeatureName) {
    if (busy) return;
    const next = toggled(on, f);
    setDraft(next);
    setAdding(false);
    setAsking(null);
    cards.current?.focus(); // the button that was pressed is gone
    void change({ features: next });
  }
  const tooOld = d.clock != null && d.applied == null;
  return (
    <section className="card panel">
      <h2>Options <span className="muted small" role="status">{busy ? "Saving…" : "saved as you change them"}</span></h2>
      <div className="feature-options" role="group" aria-label={`Options of ${d.name}`} tabIndex={-1} ref={cards}>
        {FEATURE_NAMES.filter((f) => on.includes(f) || stopping.includes(f)).map((f) => (
          <OptionCard key={f} feature={f} to={href("Sensors", d.name, f)} note={noteOf(d, f, on.includes(f))}>
            {stopping.includes(f) ? <button type="button" className="ghost small" disabled={busy} onClick={() => toggle(f)}>Keep it</button>
              : asking !== f && (
                <button type="button" className="remove-option" aria-label={`Remove ${FEATURES[f].name}`} title="Remove this option"
                        disabled={busy} onClick={() => setAsking(f)}><Icon name="close" /></button>
              )}
            {asking === f && (
              <Sure feature={f} last={on.length === 1} busy={busy} onRemove={() => toggle(f)} onKeep={() => { setAsking(null); cards.current?.focus(); }} />
            )}
          </OptionCard>
        ))}
        {missing.length > 0 && (
          <button type="button" className="feature-option add-option" aria-expanded={adding} onClick={() => { setAdding(!adding); setAsking(null); }}>
            <span className="feature-icon"><Icon name="add" /></span>
            <span className="feature-option-text">
              <strong>Add an option</strong>
              <span className="muted small">{adding ? "Choose it below" : "What else is connected to this Pi?"}</span>
            </span>
          </button>
        )}
      </div>
      {adding && missing.length > 0 && (
        <div className="setting">
          <span className="label">What do you want to add?</span>
          <div className="feature-options" role="group" aria-label="Options to add">
            {missing.map((f) => <AddOption key={f} feature={f} device={d} disabled={busy} onAdd={() => toggle(f)} />)}
          </div>
        </div>
      )}
      {d.applied && <p className="muted small">Cameras and sensors can also be added or removed on the Pi's own page, under Sensors. The last change counts.</p>}
      {error && <p className="error small" role="alert">{error}</p>}
      {tooOld && (
        <div className="notice">
          <p>The program on this Pi is too old to switch its options. Update it, on the Pi:</p>
          <Command>cd ~/sentinel_sensor_gear && git pull && sudo ./deploy/install.sh</Command>
        </div>
      )}
      <Switch label="Tell me when it is offline or a part stops working" on={d.watch} disabled={busy} onChange={(watch) => void change({ watch })} />
      <Remove device={d} reload={reload} {...access} />
    </section>
  );
}

/** The whole card leads to the page about the sensor, except its buttons. */
function OptionCard({ feature: f, to, note, children }: { feature: FeatureName; to: string; note: { cls: string; text: string }; children: ReactNode }) {
  const { name, what, icon } = FEATURES[f];
  return (
    <div className="feature-option has" role="group" aria-label={name}>
      <span className="feature-icon"><Icon name={icon} /></span>
      <span className="feature-option-text">
        <a className="card-link" href={to} title="What it is, its ID and how it is doing">{name}</a>
        <span className="muted small">{what}</span>
        <span className={`badge sev ${note.cls}`}>{note.text}</span>
      </span>
      {children}
    </div>
  );
}

/** Asked before an option is removed: what that does. */
function Sure({ feature: f, last, busy, onRemove, onKeep }: { feature: FeatureName; last: boolean; busy: boolean; onRemove: () => void; onKeep: () => void }) {
  const keep = <button type="button" className="ghost small" autoFocus onClick={onKeep}>{last ? "OK" : "Keep it"}</button>;
  if (last) return <div className="sure" role="alert"><span className="small">A device needs at least one option. Add another one first, or remove the device.</span>{keep}</div>;
  return (
    <div className="sure">
      <span className="small">{FEATURES[f].software === "sentinel" ? "The Pi stops this part. What it has stored stays." : REMOVES[f]}</span>
      <span className="row">
        <button type="button" className="danger small" disabled={busy} onClick={onRemove}>Remove</button>
        {keep}
      </span>
    </div>
  );
}
// The voice assistant's parts are not switched from here.
const REMOVES: Partial<Record<FeatureName, string>> = {
  ledstrip: "It is no longer shown or checked here. If the voice assistant should stop looking for a strip, switch that off too: Agents, LED strip.",
  microphones: "They are no longer shown or checked here. The voice assistant itself goes on.",
};

function AddOption({ feature: f, device: d, disabled, onAdd }: { feature: FeatureName; device: Device; disabled: boolean; onAdd: () => void }) {
  const { name, what, icon, software } = FEATURES[f];
  return (
    <button type="button" className="feature-option" disabled={disabled} onClick={onAdd}>
      <span className="feature-icon"><Icon name={icon} /></span>
      <span className="feature-option-text">
        <strong>{name}</strong>
        <span className="muted small">{what}</span>
        {!d.software.includes(software) && <span className="badge sev info">Needs the {NAMES[software]} on this Pi</span>}
      </span>
      <Icon name="add" />
    </button>
  );
}

/** An option in a few words. A sentinel switches its own programs, so there it can take a moment. */
export function noteOf(d: Device, f: FeatureName, on: boolean): { cls: string; text: string } {
  const problem = d.problems.find((p) => p.part === f);
  const running = FEATURES[f].software === "sentinel" ? d.applied?.includes(f) : undefined;
  if (running !== undefined && running !== on) return { cls: "medium", text: `${on ? "Starts" : "Stops"} as soon as the Pi ${d.online ? "has it" : "is back"}` };
  if (problem) return problem.kind === "fault" ? { cls: "high", text: "Does not work" } : { cls: "info", text: sentence(problem.text) };
  const program = d.problems.find((p) => p.part === FEATURES[f].software);
  if ((!d.ts && !d.strip) || program?.kind === "setup") return { cls: "info", text: "Not set up yet" };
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
