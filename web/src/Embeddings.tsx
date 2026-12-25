import { FormEvent, useEffect, useState } from "react";
import type { Access, ViewProps } from "./App";
import { AuthError, Entry, EntryPage, Knowledge, call } from "./api";
import { usePoll } from "./hooks";

type Search = { q: string; by: "words" | "meaning"; document: string };
const ALL: Search = { q: "", by: "meaning", document: "" };

/** What the knowledge base holds: the text of each entry and its embedding. */
export default function Embeddings({ session, onAuthError }: ViewProps) {
  const base = usePoll<Knowledge>(session, "/v1/admin/knowledge", 0, onAuthError);
  const names = base.data?.collections ?? [];
  const counts = Object.fromEntries((base.data?.summaries ?? []).map((c) => [c.name, c.points_count]));
  const [picked, setPicked] = useState<string | null>(null);
  const collection = picked ?? names[0] ?? null;

  return (
    <section className="card">
      <h2>Stored embeddings</h2>
      <p className="muted small">The texts the assistant searches when you ask about your recipes or documents. Each is stored with its
        embedding: the numbers that stand for its meaning. Nothing can be changed from here.</p>
      {base.error && <p className="error">{base.error}</p>}
      {base.loading && !base.data && <p className="muted">Asking qdrant-manager… if it is asleep, this can take a minute.</p>}
      {base.data && !base.data.reachable && (
        <p className="error">{base.data.error} <button className="ghost small" onClick={base.reload} disabled={base.loading}>Try again</button></p>
      )}
      {base.data?.reachable && !collection && <p className="muted">There are no collections yet.</p>}
      {collection && (
        <>
          <div className="filters" role="group" aria-label="Collection">
            {names.map((n) => (
              <button key={n} className={n === collection ? "tab active" : "tab"} aria-pressed={n === collection} onClick={() => setPicked(n)}>
                {n}{counts[n] != null && ` (${counts[n]})`}
              </button>
            ))}
          </div>
          <Browser key={collection} collection={collection} session={session} onAuthError={onAuthError} />
        </>
      )}
    </section>
  );
}

function Browser({ collection, session, onAuthError }: Access & { collection: string }) {
  const c = encodeURIComponent(collection);
  const docs = usePoll<{ documents: { id: string; title: string; chunks: number }[] }>(
    session, `/v1/admin/knowledge/documents?collection=${c}`, 0, onAuthError);
  const [form, setForm] = useState(ALL);
  const [search, setSearch] = useState(ALL);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const page = (s: Search, offset: string | null) => {
    const p = new URLSearchParams({ collection, q: s.q, by: s.by, document: s.document });
    if (offset) p.set("offset", offset);
    return call<EntryPage>(session, `/v1/admin/knowledge/entries?${p}`);
  };
  useEffect(() => {
    let current = true; // an older search may answer after a newer one
    setBusy(true);
    setError(null);
    setEntries([]);
    setNext(null);
    page(search, null).then(
      (r) => { if (current) { setEntries(r.entries); setNext(r.next); setBusy(false); } },
      (e) => { if (current) { setBusy(false); if (e instanceof AuthError) onAuthError(); else setError((e as Error).message); } });
    return () => { current = false; };
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  async function more() {
    setBusy(true);
    try {
      const r = await page(search, next);
      setEntries((old) => [...old, ...r.entries]);
      setNext(r.next);
      setError(null);
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); setSearch({ ...form, q: form.q.trim() }); };
  const filtered = search.q || search.document;

  return (
    <>
      <form className="filters entry-search" onSubmit={submit}>
        <label>Search
          <input type="search" value={form.q} maxLength={500} placeholder="Everything" onChange={(e) => setForm({ ...form, q: e.target.value })} />
        </label>
        <label>By
          <select value={form.by} onChange={(e) => setForm({ ...form, by: e.target.value as Search["by"] })}>
            <option value="meaning">meaning, as the assistant does</option>
            <option value="words">exact words</option>
          </select>
        </label>
        <label>Document
          <select value={form.document} onChange={(e) => setForm({ ...form, document: e.target.value })}>
            <option value="">All</option>
            {(docs.data?.documents ?? []).map((d) => <option key={d.id} value={d.id}>{d.title} ({d.chunks})</option>)}
          </select>
        </label>
        <button type="submit" disabled={busy}>Search</button>
        {filtered && <button type="button" className="ghost" onClick={() => { setForm(ALL); setSearch(ALL); }}>Clear</button>}
      </form>
      {docs.error && <p className="error small">The list of documents could not be loaded: {docs.error}</p>}
      {error && <p className="error">{error}</p>}
      {!busy && !error && entries.length === 0 && <p className="muted">{filtered ? "Nothing found." : "This collection is empty."}</p>}
      <ul className="entries">
        {entries.map((e) => <EntryCard key={e.id} entry={e} collection={collection} session={session} onAuthError={onAuthError} />)}
      </ul>
      {busy && <p className="muted" role="status">Loading…</p>}
      {next && !busy && <button className="ghost" onClick={more}>Show more</button>}
    </>
  );
}

function EntryCard({ entry: e, collection, session, onAuthError }: Access & { entry: Entry; collection: string }) {
  const [open, setOpen] = useState(false);
  const detail = usePoll<Entry & { vector: number[] }>(
    session, open ? `/v1/admin/knowledge/entries/${e.id}?collection=${encodeURIComponent(collection)}` : null, 0, onAuthError);
  const v = detail.data?.vector;
  const facts = [e.position != null && `part ${e.position + 1}`, e.source, e.category, ...e.tags, e.score != null && `score ${e.score.toFixed(3)}`];
  return (
    <li>
      <strong>{e.title || "(no title)"}</strong>
      <p className="muted small">{facts.filter(Boolean).join(" · ")}</p>
      <p className="entry-text">{e.text || "(no text)"}</p>
      <button className="ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide the embedding" : "Show the embedding"}</button>
      {open && (
        <div className="embedding">
          {detail.error && <p className="error small">{detail.error}</p>}
          {!v && !detail.error && <p className="muted small">Loading…</p>}
          {v && (v.length ? (
            <>
              <p className="small">{v.length} numbers{e.model && `, made by ${e.model}`}. ID {e.id}</p>
              <pre tabIndex={0}>{v.map((n) => n.toFixed(4)).join(", ")}</pre>
            </>
          ) : <p className="muted small">qdrant-manager returned no numbers for this entry.</p>)}
          {Object.keys(e.other).length > 0 && <pre tabIndex={0}>{JSON.stringify(e.other, null, 2)}</pre>}
        </div>
      )}
    </li>
  );
}
