// How a new Raspberry Pi gets its program. The gateway writes the steps (app/tools/device_setup.py), so that a
// Pi can print the same ones in its terminal; here they are shown when they are asked for.
import { ReactNode, useEffect, useRef, useState } from "react";
import type { Access } from "./App";
import { AuthError, Device, call } from "./api";
import { Choice } from "./controls";
import type { Software } from "./sensors";

type Block = { text: string } | { command: string } | { list: string[] } | { choices: { label: string; blocks: Block[] }[] };
type Step = { id: string; title: string; blocks: Block[] };
/** `address`: where a Pi reads the same steps. `log`: the command that shows why nothing arrives. */
type Program = { software: Software; missing: boolean; address: string | null; steps: Step[]; log: string };

export const NAMES: Record<Software, string> = { sentinel: "sentinel", assistant: "voice assistant" };
/** The programs that this Pi should have, but has not. */
export const needsProgram = (d: Device): Software[] =>
  d.ts || d.strip ? d.problems.filter((p) => p.kind === "setup").map((p) => p.part as Software) : d.software;

/** For a device that was just added, or got an option that needs another program: cards that open. */
export function SetupCards({ device: d, ...access }: Access & { device: Device }) {
  const thermometer = d.problems.some((p) => p.part === "temperature" && p.kind === "fault");
  return (
    <>
      {needsProgram(d).map((software) => (
        <Opens key={software} card title={`How to set up the ${NAMES[software]} on ${d.name}`} badge="Not set up yet">
          <StepsOf software={software} isNew device={d} {...access} />
        </Opens>
      ))}
      {thermometer && (
        <Opens card title="How to connect the temperature sensor">
          <Loaded device={d} {...access}>{(programs) => (
            programs.flatMap((p) => p.steps).filter((s) => s.id === "temperature").map((s) => <Blocks key={s.id} blocks={s.blocks} />)
          )}</Loaded>
        </Opens>
      )}
    </>
  );
}

/** At the end of the page: what is seldom needed for a device that works. */
export function Faq({ device: d, ...access }: Access & { device: Device }) {
  const missing = needsProgram(d);
  const installed = d.software.filter((s) => !missing.includes(s));
  if (!installed.length) return null;
  return (
    <section className="card faq">
      <h2>FAQ</h2>
      {installed.map((software) => (
        <Opens key={software} title={`How to set up the ${NAMES[software]} on this Pi again, for example with a new SD card`}>
          <StepsOf software={software} device={d} {...access} />
        </Opens>
      ))}
    </section>
  );
}

/** Its content is made once it is opened. */
function Opens({ title, badge, card = false, children }: { title: string; badge?: string; card?: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <details className={card ? "card" : undefined} onToggle={(e) => { if (e.currentTarget.open) setOpened(true); }}>
      <summary>{title}{badge && <> <span className="badge sev info">{badge}</span></>}</summary>
      <div>{opened && children}</div>
    </details>
  );
}

function StepsOf({ software, isNew = false, ...of }: Access & { device: Device; software: Software; isNew?: boolean }) {
  return <Loaded {...of}>{(programs) => programs.filter((p) => p.software === software).map((p) => <Steps key={software} program={p} isNew={isNew} />)}</Loaded>;
}

/** The steps for the options that the device has now. */
function Loaded({ device: d, session, onAuthError, children }: Access & { device: Device; children: (programs: Program[]) => ReactNode }) {
  const [programs, setPrograms] = useState<Program[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const about = `${d.features.join()} ${needsProgram(d).join()} ${JSON.stringify(d.login)}`;
  useEffect(() => {
    let current = true;
    setError(null);
    call<{ programs: Program[] }>(session, `/v1/admin/devices/${encodeURIComponent(d.name)}/setup`)
      .then((r) => { if (current) setPrograms(r.programs); })
      .catch((e) => {
        if (!current) return;
        if (e instanceof AuthError) onAuthError();
        else setError((e as Error).message);
      });
    return () => { current = false; };
  }, [session, d.name, about, attempt]);
  if (error) return <p className="error" role="alert">{error} <button type="button" className="ghost small" onClick={() => setAttempt(attempt + 1)}>Try again</button></p>;
  return programs ? <>{children(programs)}</> : <p className="muted">Loading…</p>;
}

function Steps({ program: p, isNew }: { program: Program; isNew: boolean }) {
  return (
    <>
      {p.address && (
        <div className="on-the-pi">
          <p>To read these steps on the Pi, run this there. It needs no key, and works on any Pi with internet:</p>
          <Command>{`curl ${p.address}`}</Command>
        </div>
      )}
      <ol className="steps">{p.steps.map((s) => <li key={s.id}><h3>{s.title}</h3><Blocks blocks={s.blocks} /></li>)}</ol>
      {isNew && (
        <div className="why">
          <p className="small">It then shows up here by itself, usually within 2 minutes. If it does not, this shows why, on the Pi:</p>
          <Command>{p.log}</Command>
        </div>
      )}
    </>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((b, i) => "command" in b ? <Command key={i}>{b.command}</Command>
        : "list" in b ? <ul key={i}>{b.list.map((item) => <li key={item}><Words text={item} /></li>)}</ul>
        : "choices" in b ? <Choices key={i} choices={b.choices} />
        : <p key={i}><Words text={b.text} /></p>)}
    </>
  );
}

function Choices({ choices }: { choices: { label: string; blocks: Block[] }[] }) {
  const [label, setLabel] = useState(choices[0]?.label);
  return (
    <>
      <Choice options={choices.map((c) => ({ value: c.label, label: c.label }))} value={label} onChange={setLabel} />
      <Blocks key={label} blocks={choices.find((c) => c.label === label)?.blocks ?? []} />
    </>
  );
}

/** A text with `code`, **bold** and [a link](https://...). */
function Words({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https:\/\/[^)]+\))/).map((part, i) => {
        const link = /^\[(.+)\]\((https:\/\/.+)\)$/.exec(part);
        if (link) return <a key={i} href={link[2]} target="_blank" rel="noopener">{link[1]}</a>;
        if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
        if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
        return part;
      })}
    </>
  );
}

// The service that does the work of a part: its log says why the part does not work.
const SERVICE: Record<string, string> = {
  camera: "sentinel-camera", air: "sentinel-air", temperature: "sentinel-temperature", network: "sentinel-net", net: "sentinel-net",
  sentinel: "sentinel-alerts", alerts: "sentinel-alerts", update: "drago-update",
};
const REPORTS: Record<Software, string> = { sentinel: "sentinel-alerts", assistant: "drago-dashboard" };
const logOf = (services: string[]) => `journalctl ${services.map((s) => `-u ${s}`).join(" ")} -n 20 --no-pager`;

/** Where the Pi itself says why something does not work, or why nothing arrives from it. */
export function WhyNot({ device: d }: { device: Device }) {
  const faults = d.problems.filter((p) => p.kind === "fault").map((p) => SERVICE[p.part] ?? "drago-voice");
  const silent = !d.online && !!d.ts;
  const services = silent ? d.software.map((s) => REPORTS[s]) : [...new Set(faults)];
  if (!services.length) return null;
  return (
    <div className="why">
      <p className="small">{silent ? "If this Pi is switched on, this shows there why nothing arrives:" : "More about it, on the Pi:"}</p>
      <Command>{logOf(services)}</Command>
    </div>
  );
}

/** A command with a button that copies it. */
export function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  const code = useRef<HTMLElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(children);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { // the browser does not allow it: select the text, ready for Ctrl+C
      window.getSelection()?.selectAllChildren(code.current!);
    }
  }
  return (
    <div className="command">
      <pre><code ref={code}>{children}</code></pre>
      <button type="button" className="ghost" onClick={copy}><span role="status">{copied ? "Copied" : "Copy"}</span></button>
    </div>
  );
}
