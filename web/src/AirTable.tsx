// The readings as a table: rows to choose, for the statistics and the files.
import { useMemo, useRef, useState } from "react";
import type { Access } from "./App";
import { NAMES, fmt } from "./Air";
import { COLUMNS, Column, METRICS, STATISTICS, cell, rowsCsv, sheetTime, statisticsCsv, stepOf } from "./air-table";
import type { AirRow, Metric } from "./api";
import { usePoll } from "./hooks";
import { useKept } from "./kept";
import Pager from "./Pager";

const STEPS = [{ minutes: 0, name: "each reading" }, { minutes: 5, name: "5 minutes" }, { minutes: 15, name: "15 minutes" }, { minutes: 60, name: "an hour" }, { minutes: 1440, name: "a day" }];
const PAGE = 15, LONGEST = 31 * 86400;
const toggled = <T,>(list: T[], item: T, order: T[]) => order.filter((o) => o === item ? !list.includes(o) : list.includes(o));

/** `during`: the period of the page, as a query, for as long as no other time is entered here. */
export default function AirTable({ session, onAuthError, during, hours }: Access & { during: string; hours: number }) {
  const [from, setFrom] = useKept("air table from", ""), [to, setTo] = useKept("air table to", "");
  const [step, setStep] = useKept<number | null>("air table step", null);
  const [metrics, setMetrics] = useKept<Metric[]>("air table metrics", METRICS);
  const [columns, setColumns] = useKept<Column[]>("air table columns", ["mean", "max"]);
  const [statistics, setStatistics] = useKept<string[]>("air table statistics", ["mean", "median", "min", "max", "sd"]);
  const start = new Date(from).getTime() / 1000, end = to ? new Date(to).getTime() / 1000 : null;
  const typing = [from, to].some((d) => d && d < "2020"); // the year is half typed
  const wrong = !from || typing ? null : end != null && end < start ? "“To” is before “From”." : (end ?? Date.now() / 1000) - start > LONGEST ? "At most 31 days." : null;
  const length = from ? ((end ?? Date.now() / 1000) - start) / 3600 : hours;
  const minutes = step ?? (length <= 48 ? 15 : 60);
  // "To" is a minute, and the whole of it counts.
  const query = `/v1/admin/air/table?${from ? `start=${start}${end == null ? "" : `&end=${end + 59}`}` : during}&step=${minutes}&tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`;
  const { data, error, stale, loading } = usePoll<{ rows: AirRow[] }>(session, typing || wrong ? null : query, 5 * 60_000, onAuthError);
  const rows = useMemo(() => data?.rows ?? [], [data]);

  const [choice, setChoice] = useState<{ of: string; times: Set<number> }>({ of: "", times: new Set() });
  const times = choice.of === query ? choice.times : new Set<number>(); // other rows: nothing is chosen yet
  const chosen = rows.filter((r) => times.has(r.ts)), used = chosen.length ? chosen : rows;
  const last = useRef<number | null>(null);
  const choose = (list: number[], on: boolean) => {
    const next = new Set(times);
    for (const ts of list) if (on) next.add(ts); else next.delete(ts);
    setChoice({ of: query, times: next });
  };
  const [at, setPage] = useState(0);
  const pages = Math.ceil(rows.length / PAGE), page = Math.max(0, Math.min(at, pages - 1));
  const gap = useMemo(() => stepOf(rows), [rows]);
  const newest = rows.map((_, i) => rows.length - 1 - i), shown = newest.slice(page * PAGE, (page + 1) * PAGE);

  /** With Shift, all from the one before to this one. */
  function tick(i: number, on: boolean, shift: boolean) {
    const before = shift ? rows.findIndex((r) => r.ts === last.current) : -1;
    const [a, b] = before < 0 ? [i, i] : [Math.min(before, i), Math.max(before, i)];
    choose(rows.slice(a, b + 1).map((r) => r.ts), on);
    last.current = rows[i].ts;
  }
  function save(name: string, text: string) {
    const stamp = (ts: number) => sheetTime(ts).slice(0, 16).replace(/[ :]/g, "-"), link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/csv" }));
    link.download = `${name}_${session.device ? `${session.device}_` : ""}${stamp(used[0].ts)}_to_${stamp(used[used.length - 1].ts)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }
  const all = rows.length > 0 && chosen.length === rows.length;
  const empty = !rows.length || stale;
  return (
    <div className="air-table">
      <div className="row pager-start alert-dates" role="group" aria-label="Rows of the table">
        <label>From <input type="datetime-local" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0); }} /></label>
        <label>To <input type="datetime-local" value={to} min={from} disabled={!from} onChange={(e) => { setTo(e.target.value); setPage(0); }} /></label>
        {from && <button className="ghost" onClick={() => { setFrom(""); setTo(""); setPage(0); }}>Clear dates</button>}
        <label>One row for <select value={minutes} onChange={(e) => { setStep(Number(e.target.value)); setPage(0); }}>
          {STEPS.map((s) => <option key={s.minutes} value={s.minutes}>{s.name}</option>)}
        </select></label>
      </div>
      <Options label="Fine dust" all={METRICS} chosen={metrics} name={(m) => NAMES[m]} onChange={setMetrics} atLeastOne />
      <Options label="Columns" all={Object.keys(COLUMNS) as Column[]} chosen={columns} name={(c) => COLUMNS[c].name} what={(c) => COLUMNS[c].what} onChange={setColumns} atLeastOne />
      {(wrong || error) && <p className="error" role="alert">{wrong ?? error}</p>}
      <div className="row pager-start">
        <strong role="status">{stale || (loading && !data) ? "Loading…" : `${rows.length} rows${chosen.length ? `, ${chosen.length} selected` : ""}`}</strong>
        <button className="ghost" disabled={empty || all} onClick={() => choose(rows.map((r) => r.ts), true)}>Select all</button>
        <button className="ghost" disabled={!chosen.length} onClick={() => setChoice({ of: query, times: new Set() })}>Select none</button>
        <button disabled={empty} onClick={() => save("air", rowsCsv(rows, (ts) => !chosen.length || times.has(ts), metrics, columns))}>
          {chosen.length ? `Export ${chosen.length} selected (CSV)` : "Export all (CSV)"}
        </button>
      </div>
      {data && !rows.length && !stale && <p className="muted">No readings in this time.</p>}
      {rows.length > 0 && (
        <div className="table-scroll whole" aria-busy={stale}>
          <table className="requests">
            <thead>
              <tr>
                <th><input type="checkbox" aria-label="Select this page" checked={shown.every((i) => times.has(rows[i].ts))} onChange={(e) => choose(shown.map((i) => rows[i].ts), e.target.checked)} /></th>
                <th>Time</th><th className="num">Readings</th>
                {metrics.flatMap((m) => columns.map((c) => <th key={`${m} ${c}`} className="num" title={COLUMNS[c].what}>{NAMES[m]} {COLUMNS[c].name.toLowerCase()}</th>))}
              </tr>
            </thead>
            <tbody>
              {shown.map((i) => {
                const r = rows[i], on = times.has(r.ts), time = new Date(r.ts * 1000).toLocaleString();
                return (
                  <tr key={r.ts} className={on ? "selected" : ""}>
                    <td><input type="checkbox" aria-label={`Select ${time}`} checked={on} onChange={(e) => tick(i, e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)} /></td>
                    <td className="time">{time}</td><td className="num">{r.n}</td>
                    {metrics.flatMap((m) => columns.map((c) => {
                      const v = cell(rows, i, m, c, gap);
                      return <td key={`${m} ${c}`} className="num">{c === "change" && v != null ? (Math.abs(v) < 0.05 ? "0.0" : `${v > 0 ? "+" : ""}${fmt(v)}`) : fmt(v)}</td>;
                    }))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && <Pager of="readings" page={page} pages={pages} onPage={setPage} />}
      <h3>Statistics <span className="muted small">{chosen.length ? `of the ${chosen.length} selected rows` : `of all ${rows.length} rows`}</span></h3>
      <Options label="Show" all={Object.keys(STATISTICS)} chosen={statistics} name={(k) => STATISTICS[k].name} what={(k) => STATISTICS[k].what} onChange={setStatistics} />
      {rows.length > 0 && statistics.length > 0 && (
        <>
          <div className="table-scroll whole">
            <table>
              <thead><tr><th>Statistic</th>{metrics.map((m) => <th key={m} className="num">{NAMES[m]}</th>)}</tr></thead>
              <tbody>
                {statistics.map((k) => (
                  <tr key={k}><td>{STATISTICS[k].name}<div className="muted small">{STATISTICS[k].what}</div></td>
                    {metrics.map((m) => <td key={m} className="num">{STATISTICS[k].of(used, m) ?? "—"}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
          <div><button className="ghost" disabled={empty} onClick={() => save("air_statistics", statisticsCsv(used, metrics, statistics))}>Export the statistics (CSV)</button></div>
        </>
      )}
    </div>
  );
}

function Options<T extends string>({ label, all, chosen, name, what, onChange, atLeastOne }: {
  label: string; all: T[]; chosen: T[]; name: (item: T) => string; what?: (item: T) => string; onChange: (chosen: T[]) => void; atLeastOne?: boolean;
}) {
  return (
    <div className="options" role="group" aria-label={label}>
      <span className="muted small">{label}</span>
      {all.map((item) => {
        const on = chosen.includes(item);
        return <button key={item} type="button" className={on ? "option active" : "option"} aria-pressed={on} title={what?.(item)}
                       disabled={atLeastOne && on && chosen.length === 1} onClick={() => onChange(toggled(chosen, item, all))}>{name(item)}</button>;
      })}
    </div>
  );
}
