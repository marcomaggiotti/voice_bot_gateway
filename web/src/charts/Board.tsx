// The report: charts that the user adds, edits, moves and removes. Which ones is kept by the gateway, so every browser shows the same.
import { useCallback, useEffect, useState } from "react";
import type { Access } from "../App";
import { AuthError, CatData, call } from "../api";
import { Chart, FIRST, STYLES, fitted, newId, styleOf, titleOf } from "./catalogue";
import Drawing, { show } from "./Drawing";
import Editor from "./Editor";
import Statistics from "./Statistics";
import { Table, csv, tableOf } from "./table";

const URL_ = "/v1/admin/charts/cat";
type Kept = { charts: Chart[] | null; version: number };

export default function Board({ session, onAuthError, d }: Access & { d: CatData }) {
  const [kept, setKept] = useState<Kept | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [edited, setEdited] = useState<{ chart: Chart; isNew: boolean } | null>(null);
  const [removed, setRemoved] = useState<{ chart: Chart; at: number } | null>(null);

  const failed = useCallback((e: unknown) => { if (e instanceof AuthError) onAuthError(); else setError((e as Error).message); }, [onAuthError]);
  const load = useCallback(() => { setError(null); call<Kept>(session, URL_).then(setKept, failed); }, [session, failed]);
  useEffect(load, [load]);

  /** Shown once it is stored. */
  async function store(charts: Chart[] | null): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      setKept(await call<Kept>(session, URL_, { method: "PUT", body: JSON.stringify({ charts, version: kept!.version }) }));
      return true;
    } catch (e) {
      failed(e);
      return false;
    } finally {
      setBusy(false);
    }
  }
  if (!kept) return error ? <section className="card"><p className="error" role="alert">{error}</p><button className="ghost" onClick={load}>Try again</button></section> : <p className="muted">Loading the charts…</p>;

  const charts = (kept.charts ?? FIRST).filter((c) => styleOf(c.type));
  const usual = d.checked ? "cat" : "movement"; // what a new chart counts
  const add = () => setEdited({ isNew: true, chart: fitted({ ...FIRST[0], id: newId(), title: "", by: "part", measures: [usual], colourful: true }, STYLES.find((s) => s.type === "donut")!, usual) });
  async function remove(chart: Chart) {
    const at = charts.indexOf(chart);
    if (await store(charts.filter((c) => c !== chart))) setRemoved({ chart, at });
  }
  async function save(chart: Chart) {
    const after = edited!.isNew ? [...charts, chart] : charts.map((c) => (c.id === chart.id ? chart : c));
    if (!await store(after)) return;
    setEdited(null);
    setRemoved(null);
    if (edited!.isNew) setTimeout(() => document.getElementById(`chart-${chart.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 50);
  }
  function move(chart: Chart, by: 1 | -1) {
    const after = [...charts], at = after.indexOf(chart);
    [after[at], after[at + by]] = [after[at + by], after[at]];
    setRemoved(null);
    store(after);
  }
  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff", csv(d)], { type: "text/csv" }));
    link.download = `cat_${d.days[0].day}_to_${d.days[d.days.length - 1].day}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }

  return (
    <>
      <section className="board-bar">
        <h2>Report <span className="muted small">{dayText(d.days[0].day)}{d.days.length > 1 && ` to ${dayText(d.days[d.days.length - 1].day)}`} · {d.device ?? "all cameras"} · {d.checked.toLocaleString()} of {d.photos.toLocaleString()} photos checked for a cat</span></h2>
        <button onClick={add} disabled={busy}>Add a chart</button>
        <button className="ghost" onClick={() => window.print()}>Print or save as PDF</button>
        <button className="ghost" onClick={download} disabled={!d.moments.length}>Data (CSV)</button>
        {kept.charts && <button className="ghost" disabled={busy} onClick={() => { if (confirm("Replace your charts by those that the page started with?")) store(null).then(() => setRemoved(null)); }}>First charts again</button>}
      </section>
      {error && !edited && <p className="error" role="alert">{error} <button className="ghost" onClick={load}>Reload the charts</button></p>}
      {removed && (
        <p className="removed" role="status">Removed “{titleOf(removed.chart)}”.{" "}
          <button className="ghost" disabled={busy} onClick={async () => { if (await store([...charts.slice(0, removed.at), removed.chart, ...charts.slice(removed.at)])) setRemoved(null); }}>Undo</button></p>
      )}
      {!charts.length && <section className="card"><p className="muted">There are no charts on this page. Add one, in any of {STYLES.length} styles.</p></section>}
      <div className="board">
        {charts.map((c, i) => (
          <section className={c.wide ? "card chart-card wide" : "card chart-card"} key={c.id} id={`chart-${c.id}`}>
            <header>
              <h3>{titleOf(c)}</h3>
              <button className="ghost" disabled={busy || !i} onClick={() => move(c, -1)} aria-label={`Move up: ${titleOf(c)}`}>↑</button>
              <button className="ghost" disabled={busy || i === charts.length - 1} onClick={() => move(c, 1)} aria-label={`Move down: ${titleOf(c)}`}>↓</button>
              <button className="ghost" disabled={busy} onClick={() => { setError(null); setEdited({ chart: c, isNew: false }); }} aria-label={`Edit: ${titleOf(c)}`}>Edit</button>
              <button className="ghost" disabled={busy} onClick={() => remove(c)} aria-label={`Remove: ${titleOf(c)}`}>Remove</button>
            </header>
            <Shown chart={c} d={d} />
          </section>
        ))}
      </div>
      <Statistics d={d} />
      {edited && <Editor key={edited.chart.id} start={edited.chart} isNew={edited.isNew} d={d} usual={usual} busy={busy} error={error} onSave={save} onClose={() => { setError(null); setEdited(null); }} />}
    </>
  );
}

const dayText = (day: string) => new Date(`${day}T12:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** A chart with its note and its numbers, or why there is nothing to draw. */
export function Shown({ chart: c, d, bare }: { chart: Chart; d: CatData; bare?: boolean }) {
  const t = tableOf(c, d), own = ["histogram", "timeline", "isoline"].includes(c.type);
  const any = t.rows.some((r) => r.values.some((v) => v));
  const unknown = t.rows.filter((r) => r.values.some((v) => v == null)).length;
  const needsCheck = c.by !== "result" && c.measures.every((m) => m === "cat" || m === "other");
  return (
    <>
      {any ? <Drawing chart={c} table={t} label={titleOf(c)} />
        : <p className="muted nothing">{!d.photos ? "No movement in this period." : needsCheck && !d.checked ? "No photo of this period is checked for a cat yet. “All movements” can be shown without that." : "None in this period."}</p>}
      {any && c.average && c.by !== "day" && !own && !styleOf(c.type)!.share && <p className="muted small">On average per day.</p>}
      {any && t.note && c.type !== "speedometer" && !own && <p className="muted small">{t.note}</p>}
      {any && unknown > 0 && unknown < t.rows.length && !own && c.type !== "speedometer" && <p className="muted small">For {unknown} of {t.rows.length} no photo was checked: the cat may have been there too.</p>}
      {c.note && <p className="chart-note">{c.note}</p>}
      {any && !bare && !own && <Numbers t={t} />}
    </>
  );
}

const Numbers = ({ t }: { t: Table }) => (
  <details className="small no-print">
    <summary>Numbers</summary>
    <div className="table-scroll">
      <table>
        <thead><tr><th /> {t.series.map((s) => <th key={s.name} className="num">{s.name}</th>)}</tr></thead>
        <tbody>{t.rows.map((r, i) => <tr key={i}><td>{r.name}</td>{r.values.map((v, k) => <td key={k} className="num">{show(v)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  </details>
);
