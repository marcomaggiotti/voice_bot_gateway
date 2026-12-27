// Questions to one of the home's agents, and what the agents asked each other to answer them.
import { FormEvent, useState } from "react";
import { Access, href } from "./App";
import { AgentMessage, AuthError, Settings, call } from "./api";
import { usePoll } from "./hooks";

export const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const AGENTS: Record<string, string> = { alerts: "Alerts agent", air: "Air agent", weather: "Weather agent" };
const nameOf = (agent: string) => AGENTS[agent] ?? agent;
type Turn = { q: string; a?: string; error?: string; talk?: AgentMessage[] };

export default function AgentChat({ session, onAuthError, title, path, examples, ready }: Access & {
  title: string; path: string; examples: string[]; ready: boolean;
}) {
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const { data: settings } = usePoll<Settings>(session, "/v1/admin/settings", 0, onAuthError);

  async function ask(q: string) {
    if (!q || busy) return;
    setBusy(true);
    setText("");
    setTurns((t) => [...t, { q }]);
    const done = (result: Omit<Turn, "q">) => setTurns((t) => [...t.slice(0, -1), { q, ...result }]);
    try {
      const r = await call<{ answer: string; talk?: AgentMessage[] }>(session, path, { method: "POST", body: JSON.stringify({ text: q, tz: zone }) });
      done({ a: r.answer, talk: r.talk });
    } catch (e) {
      if (e instanceof AuthError) return onAuthError();
      done({ error: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); void ask(text.trim()); };
  return (
    <section className="card panel">
      <h2>{title}</h2>
      {settings && !settings.home_location && (
        <p className="notice">To compare the air with the weather outside, enter your home town under <a href={href("Settings")}>Settings</a>.</p>
      )}
      {turns.length === 0 && (
        <div className="options">{examples.map((q) => <button key={q} type="button" className="option" disabled={!ready} onClick={() => ask(q)}>{q}</button>)}</div>
      )}
      <ol className="chat" aria-live="polite">
        {turns.map((t, i) => (
          <li key={i}>
            <p className="q">{t.q}</p>
            {t.a ? <><p className="a">{t.a}</p><TalkOf messages={t.talk} /></>
              : t.error ? <p className="error">{t.error}</p>
              : <p className="muted small">Looking it up… If the agents ask each other, it can take half a minute.</p>}
          </li>
        ))}
      </ol>
      <form className="row" onSubmit={submit}>
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Your question" placeholder="Your question" maxLength={2000} disabled={!ready} />
        <button type="submit" disabled={busy || !ready || !text.trim()}>{busy ? "…" : "Ask"}</button>
      </form>
      <p className="muted small">
        The agents only read: they cannot change a setting. What they read goes to OpenAI, without photos, network addresses and your home town.
        Weather and air outside: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> and CAMS, calculated for your town.
      </p>
    </section>
  );
}

/** How the agents found it out together. */
export function TalkOf({ messages }: { messages: AgentMessage[] | undefined }) {
  if (!messages?.length) return null;
  const names = [...new Set(messages.map((m) => nameOf(m.to).toLowerCase()))];
  return (
    <details className="talk">
      <summary className="small">What the agents said to each other ({names.join(", ")})</summary>
      <ol>
        {messages.map((m, i) => (
          <li key={i}>
            <p className="small"><strong>{nameOf(m.from)}</strong> to <strong>{nameOf(m.to).toLowerCase()}</strong>: {m.question}</p>
            {m.error ? <p className="small error"><strong>{nameOf(m.to)}</strong>: {m.error}</p>
              : <p className="small told"><strong>{nameOf(m.to)}</strong>: {m.answer}</p>}
          </li>
        ))}
      </ol>
    </details>
  );
}
