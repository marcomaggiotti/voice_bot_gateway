import { useState } from "react";
import type { ViewProps } from "./App";
import { Overview, RequestLog } from "./api";
import { ago, compact, seconds, usePoll } from "./hooks";
import NowPlaying from "./NowPlaying";

export default function Activity({ session, onAuthError }: ViewProps) {
  const overview = usePoll<Overview>(session, "/v1/admin/overview", 10000, onAuthError);
  const requests = usePoll<RequestLog[]>(session, "/v1/admin/requests?limit=200", 5000, onAuthError);
  const [selected, setSelected] = useState<number | null>(null);
  const stats = overview.data?.stats;
  const current = requests.data?.find((r) => r.id === selected) ?? null;

  return (
    <div className="stack">
      {(overview.error || requests.error) && <p className="error">{overview.error || requests.error}</p>}
      <NowPlaying session={session} onAuthError={onAuthError} />
      {stats && (
        <section className="tiles">
          <Tile label="Requests" value={compact(stats.requests)} note={`since ${new Date(stats.since).toLocaleString()}`} />
          <Tile label="Errors" value={compact(stats.errors)}
                status={stats.errors ? "critical" : "good"} note={stats.errors ? "see rows marked Error" : "none"} />
          <Tile label="Median answer time" value={seconds(stats.latency_ms.median)} note={`90% under ${seconds(stats.latency_ms.p90)}`} />
          <Tile label="OpenAI tokens" value={compact(stats.tokens.input + stats.tokens.output)}
                note={`${compact(stats.tokens.input)} in · ${compact(stats.tokens.output)} out`} />
        </section>
      )}
      {stats && stats.requests > 0 && (
        <section className="card">
          <h2>Requests by agent</h2>
          <BarList data={stats.by_agent} />
        </section>
      )}
      <section className="split">
        <div className="card table-card">
          <h2>Recent requests <span className="muted small">refreshes every 5 s · kept in memory until the gateway restarts</span></h2>
          {requests.data && requests.data.length === 0 && (
            <p className="muted">No requests yet. Ask Drago something, or use the Ask tab.</p>
          )}
          {requests.data && requests.data.length > 0 && (
            <table className="requests">
              <thead><tr><th>When</th><th>Agent</th><th>Question</th><th className="num">Time</th><th>Status</th></tr></thead>
              <tbody>
                {requests.data.map((r) => (
                  <tr key={r.id} className={r.id === selected ? "selected" : ""} onClick={() => setSelected(r.id)}
                      tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setSelected(r.id)}>
                    <td title={new Date(r.at).toLocaleString()}>{ago(r.at)}</td>
                    <td>{r.agent ?? "—"}</td>
                    <td className="question">{r.question || <em className="muted">(nothing heard)</em>}</td>
                    <td className="num">{seconds(r.timings_ms.total ?? 0)}</td>
                    <td>{r.error ? <span className="badge critical">✕ Error</span> : <span className="badge good">✓ OK</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <aside className="card detail">
          {current ? <Detail r={current} /> : <p className="muted">Select a request to see how it was answered.</p>}
        </aside>
      </section>
    </div>
  );
}

function Tile({ label, value, note, status }: { label: string; value: string; note?: string; status?: "good" | "critical" }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">
        {status && <span className={`dot ${status}`} aria-hidden="true" />}{value}
      </div>
      {note && <div className="muted small">{note}</div>}
    </div>
  );
}

/** Horizontal bars, one series: label and value are written next to each bar. */
function BarList({ data }: { data: Record<string, number> }) {
  const rows = Object.entries(data).sort((a, b) => b[1] - a[1]);
  const max = Math.max(...rows.map(([, v]) => v), 1);
  return (
    <div className="bars" role="table" aria-label="Requests by agent">
      {rows.map(([name, value]) => (
        <div className="bar-row" role="row" key={name} title={`${name}: ${value} request${value === 1 ? "" : "s"}`}>
          <span className="bar-label" role="cell">{name}</span>
          <span className="bar-track" role="cell"><span className="bar" style={{ width: `${(value / max) * 100}%` }} /></span>
          <span className="bar-value" role="cell">{value}</span>
        </div>
      ))}
    </div>
  );
}

function Detail({ r }: { r: RequestLog }) {
  return (
    <div className="stack small-gap">
      <h2>Request #{r.id}</h2>
      <dl className="meta">
        <dt>When</dt><dd>{new Date(r.at).toLocaleString()}</dd>
        <dt>Endpoint</dt><dd>{r.endpoint}</dd>
        <dt>Session</dt><dd>{r.session_id}</dd>
        <dt>Agent</dt><dd>{r.agent ?? "—"}</dd>
        <dt>Tokens</dt><dd>{r.tokens.input} in · {r.tokens.output} out</dd>
      </dl>
      <h3>Question</h3>
      <p className="quote">{r.question || "—"}</p>
      <h3>Answer</h3>
      <p className="quote">{r.answer || "—"}</p>
      {r.error && (<><h3>Error</h3><p className="error">{r.error}</p></>)}
      <h3>Timing</h3>
      <ul className="timings">
        {Object.entries(r.timings_ms).map(([k, v]) => <li key={k}><span>{k}</span><span className="num">{seconds(v)}</span></li>)}
      </ul>
      {r.web_searches.length > 0 && (<><h3>Web searches</h3><ul>{r.web_searches.map((q, i) => <li key={i}>{q}</li>)}</ul></>)}
      <h3>Tool calls</h3>
      {r.tools.length === 0 && <p className="muted">None.</p>}
      {r.tools.map((t, i) => (
        <details key={i} className="tool">
          <summary>
            <code>{t.name}</code> <span className="muted">{seconds(t.ms)}</span>
            {t.error && <span className="badge critical">✕ {t.error}</span>}
          </summary>
          <h4>Arguments</h4>
          <pre>{JSON.stringify(t.arguments, null, 2)}</pre>
          <h4>Result</h4>
          <pre>{pretty(t.result)}</pre>
        </details>
      ))}
    </div>
  );
}

function pretty(s: string) {
  try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; }
}
