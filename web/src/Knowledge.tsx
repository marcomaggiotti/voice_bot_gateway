import { ViewProps, href } from "./App";
import { Knowledge as K } from "./api";
import { usePoll } from "./hooks";

export default function Knowledge({ session, onAuthError }: ViewProps) {
  const { data, error, loading, reload } = usePoll<K>(session, "/v1/admin/knowledge", 0, onAuthError);
  return (
    <section className="card">
      <h2>Knowledge base <button className="ghost small" onClick={reload} disabled={loading}>{loading ? "…" : "Refresh"}</button></h2>
      {loading && !data && <p className="muted">Asking qdrant-manager… a sleeping free instance can take a minute.</p>}
      {error && <p className="error">{error}</p>}
      {data && !data.reachable && <p><span className="badge critical">✕ Unreachable</span> {data.url} ({data.error})</p>}
      {data?.reachable && (
        <>
          <p><span className="badge good">✓ Reachable</span> <a href={data.url} target="_blank" rel="noreferrer">{data.url}</a></p>
          <table>
            <thead><tr><th>Collection</th><th className="num">Chunks</th></tr></thead>
            <tbody>
              {(data.summaries?.length ? data.summaries : (data.collections ?? []).map((name) => ({ name, points_count: null })))
                .map((c) => <tr key={c.name}><td>{c.name}</td><td className="num">{c.points_count ?? "—"}</td></tr>)}
            </tbody>
          </table>
          <p className="small"><a href={href("Embeddings")}>See what is stored</a></p>
        </>
      )}
    </section>
  );
}
