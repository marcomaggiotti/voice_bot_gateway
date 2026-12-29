// The window in which a chart is chosen and edited, with a preview from the real numbers.
import { useLayoutEffect, useRef, useState } from "react";
import type { CatData } from "../api";
import { Setting, Switch } from "../controls";
import { Shown } from "./Board";
import { BY, By, Chart, MEASURES, Measure, STYLES, Style, allowed, fitted, styleOf, titleOf } from "./catalogue";
import Drawing from "./Drawing";
import { Table, slot } from "./table";

type Props = { start: Chart; isNew: boolean; d: CatData; usual: Measure; busy: boolean; error: string | null; onSave: (c: Chart) => void; onClose: () => void };

export default function Editor({ start, isNew, d, usual, busy, error, onSave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [c, setC] = useState(start);
  const style = styleOf(c.type)!, set = (change: Partial<Chart>) => setC({ ...c, ...change });
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  const byResult = c.by === "result", can = allowed(style), [least, most] = style.measures;

  function choose(i: number, value: string) {
    const after = [...c.measures];
    if (!value) after.splice(i, 1);
    else {
      const other = after.indexOf(value as Measure);
      if (other >= 0 && i < after.length) after[other] = after[i]; // they change places
      after[i] = value as Measure;
    }
    set({ measures: after });
  }
  return (
    <dialog ref={dialog} className="alert-dialog chart-dialog" aria-label={isNew ? "Add a chart" : "Edit the chart"} onClose={onClose}>
      <header>
        <h2>{isNew ? "Add a chart" : "Edit the chart"}</h2>
        <button className="ghost" onClick={() => dialog.current?.close()}>Cancel</button>
        <button disabled={busy} onClick={() => onSave({ ...c, title: c.title.trim(), note: c.note.trim() })}>{busy ? "Saving…" : isNew ? "Add" : "Save"}</button>
      </header>
      {error && <p className="error chart-error" role="alert">{error}</p>}
      <div className="chart-edit">
        <section className="chart-preview">
          <h3>{titleOf(c)}</h3>
          <Shown chart={c} d={d} bare />
        </section>
        <section className="chart-form">
          <label>Title <input value={c.title} maxLength={80} placeholder={titleOf({ ...c, title: "" })} onChange={(e) => set({ title: e.target.value })} /></label>
          {style.fixed ? <p className="muted small">Shows: {style.fixed.charAt(0).toLowerCase() + style.fixed.slice(1)}.</p> : (
            <label>Compare by
              <select value={c.by} onChange={(e) => setC(fitted({ ...c, by: e.target.value as By }, style, usual))}>{style.by.map((b) => <option key={b} value={b}>{BY[b]}</option>)}</select>
            </label>
          )}
          {!byResult && Array.from({ length: Math.min(most, c.measures.length + (c.measures.length < can.length ? 1 : 0)) }, (_, i) => (
            <label key={i}>{i ? `Value ${i + 1}` : most > 1 ? "Value 1" : "Value"}
              <select value={c.measures[i] ?? ""} onChange={(e) => choose(i, e.target.value)}>
                {i >= least && <option value="">None</option>}
                {can.map((m) => <option key={m} value={m}>{MEASURES[m].name}</option>)}
              </select>
            </label>
          ))}
          {!style.share && !style.fixed && c.by !== "day" && <Setting label="Numbers"><Switch label="Average per day, not the total" on={c.average} onChange={(average) => set({ average })} /></Setting>}
          {(style.recolour && !byResult && c.by !== "hour") && <Switch label="A colour for each, up to 8" on={c.colourful} onChange={(colourful) => set({ colourful })} />}
          <Switch label="Across the whole page" on={c.wide} onChange={(wide) => set({ wide })} />
          <label>Note under the chart <textarea rows={2} maxLength={1000} value={c.note} onChange={(e) => set({ note: e.target.value })} /></label>
        </section>
      </div>
      <h3 className="styles-title">Style</h3>
      <div className="chart-styles" role="group" aria-label="Style">
        {STYLES.map((s) => (
          <button type="button" key={s.type} className={s.type === c.type ? "chart-style active" : "chart-style"} aria-pressed={s.type === c.type}
                  onClick={() => setC(fitted(c, s, usual))}>
            <Example style={s} /><strong>{s.name}</strong><span className="muted small">{s.about}</span>
          </button>
        ))}
      </div>
    </dialog>
  );
}

// ---------------------------------------------------------------- examples

const NAMES = ["A", "B", "C", "D", "E"], VALUES = [4, 7, 9, 6, 11];
const START = new Date(2026, 0, 5).getTime() / 1000;
/** Made-up movements of two weeks, with a morning and an evening rush. */
const MOMENTS = Array.from({ length: 14 }, (_, day) => [7, 7.6, 8.4, 12.8, 18.2, 19, 19.7, 22.5].filter((_, i) => (day * 5 + i * 3) % 4).map((h) => ({
  ts: START + (day * 24 + h) * 3600, device: "example", alert_id: `example-${day}-${h}`, what: "cat" as const }))).flat();

function example(style: Style): { chart: Chart; table: Table } {
  const n = style.type === "stacked" ? 3 : style.type === "combination" ? 1 : ["line", "stepped", "spline", "grouped"].includes(style.type) ? 2 : style.measures[0];
  const measures = (["cat", "other", "movement"] as Measure[]).slice(0, n), hours = Array.from({ length: 24 }, (_, h) => MOMENTS.filter((m) => new Date(m.ts * 1000).getHours() === h).length);
  const rows = style.type === "radial" ? hours.map((v, h) => ({ name: String(h), short: String(h), color: slot(0), values: [v] }))
    : NAMES.map((name, i) => ({ name, short: name, color: slot(i), values: measures.map((_, k) => VALUES[(i + k * 2) % 5]) }));
  return { chart: { id: `example-${style.type}`, type: style.type, title: "", by: "part", measures, average: false, colourful: true, wide: false, note: "" },
           table: { rows, series: measures.map((m) => MEASURES[m]), moments: MOMENTS, days: [], note: "" } };
}
const EXAMPLES = Object.fromEntries(STYLES.map((s) => [s.type, example(s)]));
const Example = ({ style }: { style: Style }) => (
  <span className="chart-example" aria-hidden="true" inert><span><Drawing chart={EXAMPLES[style.type].chart} table={EXAMPLES[style.type].table} label="" /></span></span>
);
