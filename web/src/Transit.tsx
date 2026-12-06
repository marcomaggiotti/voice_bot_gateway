import type { ViewProps } from "./App";
import { TransitBoard } from "./api";
import { usePoll } from "./hooks";

export default function Transit({ session, onAuthError }: ViewProps) {
  const { data, error, loading, reload } = usePoll<TransitBoard>(session, "/v1/admin/transit", 30000, onAuthError);
  const board = data?.board;
  const alerts = data?.disruptions;

  return (
    <div className="split even">
      <section className="card">
        <h2>
          Departures {board?.station ? <>from <strong>{board.station}</strong></> : null}
          <button className="ghost small" onClick={reload} disabled={loading}>{loading ? "…" : "Refresh"}</button>
        </h2>
        {error && <p className="error">{error}</p>}
        {board && !board.station && <p className="muted">No home stop set. Choose one under Settings.</p>}
        {board?.error && <p className="error">{board.error}</p>}
        {board?.note && <p className="muted">{board.note}</p>}
        {board && board.departures.length > 0 && (
          <table className="board">
            <thead><tr><th>Line</th><th>Direction</th><th className="num">Leaves</th><th className="num">In</th></tr></thead>
            <tbody>
              {board.departures.map((d, i) => (
                <tr key={i}>
                  <td><span className="line-badge">{d.line}</span> <span className="muted small">{d.kind}</span></td>
                  <td>{d.to}</td>
                  <td className="num">{d.planned ?? "—"}</td>
                  <td className="num">
                    {d.in_minutes === null ? "—" : d.in_minutes === 0 ? "now" : `${d.in_minutes} min`}
                    {d.delay_min > 0 && <span className="badge warning" title="delay">▲ +{d.delay_min}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted small">Live data from transport.opendata.ch, refreshed every 30 s.</p>
      </section>
      <section className="card">
        <h2>Disruptions and accidents</h2>
        {alerts?.error && <p className="muted">{alerts.error}</p>}
        {alerts && !alerts.error && alerts.alerts.length === 0 && (
          <p><span className="badge good">✓ None reported</span> for the area right now.</p>
        )}
        <ul className="alerts">
          {alerts?.alerts.map((a, i) => (
            <li key={i}>
              <span className={`badge ${a.cause === "ACCIDENT" ? "critical" : "warning"}`}>
                {a.cause === "ACCIDENT" ? "✕ Accident" : "▲ " + (a.effect || "Disruption").toLowerCase().replace(/_/g, " ")}
              </span>
              <strong>{a.summary}</strong>
              {a.details && <p>{a.details}</p>}
            </li>
          ))}
        </ul>
        <p className="muted small">Service alerts from opentransportdata.swiss.</p>
      </section>
    </div>
  );
}
