// The agents of the home: what each one is told, what it can read and whom it can ask. The user changes them and adds others.
import { FormEvent, ReactNode, useState } from "react";
import AgentChat from "./AgentChat";
import { Access, ViewProps, href } from "./App";
import { AgentFields, AgentPage, AgentSource, HomeAgent, call } from "./api";
import { useSave } from "./DeviceForm";
import { usePoll } from "./hooks";

const PATH = "/v1/admin/agents", NEW = "+add";
const AIR_QUESTIONS = ["Compare the last 24 hours with the weather outside", "Does the dust come from outside?", "When should I air the rooms today?"];
const EMPTY: AgentFields = { title: "", about: "", role: "", report: "", data: [], services: [], asks: [] };
type Changed = (page: AgentPage) => void;

export default function Agents({ session, onAuthError, device: key }: ViewProps) {
  const { data, error } = usePoll<AgentPage>(session, PATH, 0, onAuthError);
  const [changed, setChanged] = useState<AgentPage | null>(null); // what the gateway answered to the last change
  const page = changed ?? data, access = { session, onAuthError };
  if (!page) return <p className={error ? "error" : "muted"}>{error ?? "Loading…"}</p>;
  const agent = page.agents.find((a) => a.key === key);
  if (!key) return <List {...access} page={page} />;
  const back = <a className="small" href={href("Agents")}>‹ All agents</a>;
  if (key !== NEW && !agent) return <div className="stack">{back}<p className="muted">There is no such agent.</p></div>;
  return (
    <div className="stack">
      {back}
      {!page.stored && <p className="notice">Changes are lost when the gateway restarts: COSMOS_ENDPOINT / COSMOS_KEY are not set.</p>}
      <div key={key} className={agent ? "alerts-top" : ""}>
        <Form {...access} agent={agent ?? null} page={page} onChanged={setChanged} />
        {agent && (
          <AgentChat {...access} title={`Ask: ${agent.title}`} path={`${PATH}/${agent.key}/ask`} examples={agent.key === "air" ? AIR_QUESTIONS : []} ready={page.ready}
                     note={page.ready ? "It answers as it was last saved. What it reads goes to OpenAI." : "The agents need OPENAI_API_KEY on the gateway."} />
        )}
      </div>
    </div>
  );
}

const titles = (keys: string[], all: { key: string; title: string }[]) => keys.map((k) => all.find((x) => x.key === k)?.title ?? k).join(", ");

function List({ page, ...access }: Access & { page: AgentPage }) {
  return (
    <div className="stack">
      <div className="row agents-head">
        <p className="muted">Each agent has a role in your words, reads only what you give it, and can ask other agents. They cannot change anything at home.</p>
        <a className="button" href={href("Agents", NEW)}>Add an agent</a>
      </div>
      <ul className="agent-cards">
        {page.agents.map((a) => (
          <li key={a.key} className="card">
            <h2><a href={href("Agents", a.key)}>{a.title}</a> <span className="badge">{!a.original ? "Yours" : a.changed ? "Changed" : "Original"}</span></h2>
            <p>{a.about}</p>
            <dl className="meta">
              {a.data.length > 0 && <><dt>Data</dt><dd>{titles(a.data, page.sources)}</dd></>}
              {a.services.length > 0 && <><dt>Services</dt><dd>{titles(a.services, page.sources)}</dd></>}
              {a.asks.length > 0 && <><dt>Can ask</dt><dd>{titles(a.asks, page.agents)}</dd></>}
            </dl>
          </li>
        ))}
      </ul>
      {page.agents.some((a) => a.key === "air") && (
        <AgentChat {...access} title="Ask the air agent" agent="air" path={`${PATH}/air/ask`} examples={AIR_QUESTIONS} ready={page.ready} />
      )}
      <p className="muted small">The voice assistant's own agents (cooking, news, trams) are not here: they are part of the gateway's code.</p>
    </div>
  );
}

function Form({ session, onAuthError, agent, page, onChanged }: Access & { agent: HomeAgent | null; page: AgentPage; onChanged: Changed }) {
  const saved: AgentFields = agent ? pick(agent) : EMPTY;
  const [now, setNow] = useState(saved);
  const [sure, setSure] = useState(false);
  const [done, setDone] = useState(false);
  const { busy, error, save } = useSave({ session, onAuthError });
  const set = (more: Partial<AgentFields>) => { setNow((f) => ({ ...f, ...more })); setDone(false); };
  const same = JSON.stringify(now) === JSON.stringify(saved);
  const reads = page.sources.filter((s) => now.data.includes(s.key) || now.services.includes(s.key));
  const complete = now.title.trim() && now.about.trim() && now.role.trim() && (reads.length || now.asks.length);

  const send = (method: string, body?: AgentFields) => save(async () => {
    const answer = await call<AgentPage>(session, agent ? `${PATH}/${agent.key}` : PATH, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    const next = answer.agents.find((a) => a.key === (agent?.key ?? answer.added));
    onChanged(answer);
    setSure(false);
    if (!agent && next) location.hash = href("Agents", next.key);
    else if (!next) location.hash = href("Agents");
    else { setNow(pick(next)); setDone(true); }
  });
  const submit = (e: FormEvent) => { e.preventDefault(); void send(agent ? "PUT" : "POST", now); };

  return (
    <form className="card panel" onSubmit={submit}>
      <h2>{agent ? agent.title : "New agent"}</h2>
      <label>Name
        <input value={now.title} onChange={(e) => set({ title: e.target.value })} maxLength={40} placeholder="Plants agent" required />
      </label>
      <label>What the others can ask it
        <input value={now.about} onChange={(e) => set({ about: e.target.value })} maxLength={400} placeholder="What the plants need, given the weather and the rooms." required />
      </label>
      <label>Role
        <textarea value={now.role} onChange={(e) => set({ role: e.target.value })} maxLength={8000} rows={agent ? 16 : 9} required
                  placeholder={"You look after the plants of a home.\n\n- Say which ones need water, and why.\n- At most 80 words."} />
      </label>
      {agent?.report && (
        <label>How it writes the report “What happened today at home?”
          <textarea value={now.report} onChange={(e) => set({ report: e.target.value })} maxLength={4000} rows={5} required />
        </label>
      )}
      <Sources title="Data storage" kind="data" sources={page.sources} on={now.data} needs={agent?.needs} onChange={(data) => set({ data })} />
      <Sources title="Services" kind="service" sources={page.sources} on={now.services} needs={agent?.needs} onChange={(services) => set({ services })} />
      <Tiles title="Other agents that it can ask" on={now.asks} onChange={(asks) => set({ asks })}
             items={page.agents.filter((a) => a.key !== agent?.key).map((a) => ({ key: a.key, title: a.title, about: a.about }))} />
      <details>
        <summary className="small">What the role can refer to</summary>
        <p className="small">Its tools: {[...reads.flatMap((s) => s.tools), ...now.asks.map((k) => `ask_${k}_agent`)].map((t, i) => <span key={t}>{i > 0 && ", "}<code>{t}</code></span>)}. It
          finds them also when the role does not name them. With both the air readings and the weather, <code>compare_with_outdoors</code> is there too.</p>
        <p className="small">Added to every role:</p>
        <pre className="always small">{page.always}</pre>
      </details>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row agent-actions">
        <button type="submit" disabled={busy || !complete || (!!agent && same)}>{busy ? "Saving…" : agent ? "Save" : "Add the agent"}</button>
        {agent && !same && <button type="button" className="ghost" onClick={() => setNow(saved)} disabled={busy}>Undo</button>}
        {done && same && <span className="muted small" role="status">Saved. It is used from the next question.</span>}
        {agent && (!agent.original || agent.changed) && !sure && (
          <button type="button" className="ghost" onClick={() => setSure(true)} disabled={busy}>{agent.original ? "Back to the original" : "Remove"}</button>
        )}
        {agent && sure && (
          <span className="sure" role="group">
            {agent.original ? "Your changes to it are lost." : "It is deleted, also for the agents that ask it."}
            <button type="button" className="danger" onClick={() => send("DELETE")} disabled={busy}>{agent.original ? "Use the original" : "Remove it"}</button>
            <button type="button" className="ghost" onClick={() => setSure(false)}>Keep</button>
          </span>
        )}
      </div>
    </form>
  );
}

const pick = ({ title, about, role, report, data, services, asks }: HomeAgent): AgentFields => ({ title, about, role, report, data, services, asks });

function Sources({ title, kind, sources, on, needs = [], onChange }: {
  title: string; kind: AgentSource["kind"]; sources: AgentSource[]; on: string[]; needs?: string[]; onChange: (on: string[]) => void;
}) {
  const items = sources.filter((s) => s.kind === kind);
  return <Tiles title={title} on={on} onChange={onChange} items={items.map((s) => ({ ...s, about: <>{s.about}<br />From {s.where}</>, fixed: needs.includes(s.key) }))} />;
}

function Tiles({ title, items, on, onChange }: {
  title: string; items: { key: string; title: string; about: ReactNode; fixed?: boolean }[]; on: string[]; onChange: (on: string[]) => void;
}) {
  if (!items.length) return null;
  return (
    <div>
      <p className="small tiles-title">{title}</p>
      <div className="feature-options" role="group" aria-label={title}>
        {items.map(({ key, title: name, about, fixed }) => (
          <button type="button" key={key} role="switch" aria-checked={on.includes(key)} disabled={fixed} className="feature-option"
                  title={fixed ? "This agent cannot work without it" : undefined}
                  onClick={() => onChange(items.map((i) => i.key).filter((k) => (k === key ? !on.includes(k) : on.includes(k))))}>
            <span className="feature-option-text"><strong>{name}</strong><span className="muted small">{about}</span></span>
            <span className="tick" aria-hidden="true">{on.includes(key) ? "✓" : ""}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
