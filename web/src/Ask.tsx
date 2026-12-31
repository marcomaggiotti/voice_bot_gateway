import type { FormEvent } from "react";
import type { ViewProps } from "./App";
import { AuthError, call } from "./api";
import { useWork } from "./kept";

type Reply = { agent: string; answer: string; request_id: number };

export default function Ask({ session, onAuthError }: ViewProps) {
  const [text, setText] = useWork("ask text", "");
  const [history, setHistory] = useWork<{ q: string; r?: Reply; error?: string }[]>("ask history", []);
  const [asked, setAsked] = useWork<string | null>("ask now", null), busy = asked !== null;

  async function send(e: FormEvent) {
    e.preventDefault();
    const q = text.trim();
    if (!q) return;
    setAsked(q);
    setText("");
    try {
      const r = await call<Reply>(session, "/v1/ask", { method: "POST", body: JSON.stringify({ text: q, session_id: "dashboard" }) });
      setHistory((h) => [...h, { q, r }]);
    } catch (err) {
      if (err instanceof AuthError) return onAuthError();
      setHistory((h) => [...h, { q, error: (err as Error).message }]);
    } finally {
      setAsked(null);
    }
  }

  return (
    <section className="card stack">
      <h2>Ask the bot</h2>
      <p className="muted small">Same agents as Drago, in a separate conversation ("dashboard"). Requests show up under Activity.</p>
      <ol className="chat">
        {history.map((h, i) => (
          <li key={i}>
            <p className="q">{h.q}</p>
            {h.r && <p className="a"><span className="muted small">{h.r.agent} · #{h.r.request_id}</span><br />{h.r.answer}</p>}
            {h.error && <p className="error">{h.error}</p>}
          </li>
        ))}
        {asked && <li><p className="q">{asked}</p><p className="muted small">Thinking…</p></li>}
      </ol>
      <form className="row" onSubmit={send}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="When is the next tram?" disabled={busy} />
        <button type="submit" disabled={busy}>{busy ? "Thinking…" : "Ask"}</button>
      </form>
    </section>
  );
}
