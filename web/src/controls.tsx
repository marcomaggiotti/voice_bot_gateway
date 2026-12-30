// The parts of forms that save themselves: switches, choices and numbers.
import { ReactNode, useId, useState } from "react";

export function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="switch" disabled={disabled} onClick={() => onChange(!on)}>
      <span className="switch-label">{label}</span>
      <span className="muted small">{on ? "On" : "Off"}</span>
      <span className="switch-track" aria-hidden="true"><span /></span>
    </button>
  );
}

export function Setting({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div className="setting" role="group" aria-labelledby={id}>
      <span className="label" id={id}>{label}</span>
      {children}
      {hint && <span className="muted small">{hint}</span>}
    </div>
  );
}

/** How far back the pages about a sensor go. */
export const PERIODS = [{ hours: 24, label: "24 h" }, { hours: 168, label: "7 days" }, { hours: 720, label: "30 days" }];
export const periodText = (hours: number) => PERIODS.find((p) => p.hours === hours)?.label ?? `${hours} h`;

export function Period({ hours, onChange }: { hours: number; onChange: (hours: number) => void }) {
  return (
    <div className="row ranges" role="group" aria-label="Period">
      {PERIODS.map((p) => (
        <button key={p.hours} className={p.hours === hours ? "tab active" : "tab"} aria-pressed={p.hours === hours}
                onClick={() => onChange(p.hours)}>{p.label}</button>
      ))}
    </div>
  );
}

/** Midnight of a date field's day ("2026-12-19"), in this browser's time zone, as unix time. */
export const midnight = (day: string, plusDays = 0) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d + plusDays).getTime() / 1000;
};
export const dayOf = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const today = () => dayOf(Date.now() / 1000);
const dayName = (day: string) => new Date(midnight(day) * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** The days from `from` to `to`; an empty `to` is that one day, an empty `from` no dates. */
export type Days = { from: string; to: string };
export const NO_DATES: Days = { from: "", to: "" };
export const spanOf = ({ from, to }: Days) => `start=${midnight(from)}&end=${midnight(to || from, 1)}`;
export const duringText = ({ from, to }: Days) => !to || to === from ? `on ${dayName(from)}` : `from ${dayName(from)} to ${dayName(to)}`;
/** `typing`: a year is half typed. */
export const wrongDates = ({ from, to }: Days) => ({ typing: [from, to].some((d) => !!d && d < "2020"), wrong: !!from && !!to && to < from });

export function Dates({ days: { from, to }, onChange }: { days: Days; onChange: (days: Days) => void }) {
  return (
    <>
      <label>From <input type="date" value={from} max={today()} onChange={(e) => onChange({ from: e.target.value, to: e.target.value && to })} /></label>
      <label>To <input type="date" value={to} min={from} max={today()} disabled={!from} onChange={(e) => onChange({ from, to: e.target.value })} /></label>
      {from && <button type="button" className="ghost" onClick={() => onChange(NO_DATES)}>Clear dates</button>}
    </>
  );
}

export type Option<T> = { value: T; label: string };

export function Choice<T extends string | number | boolean>({ options, value, disabled, onChange, children }: {
  options: Option<T>[]; value: T | undefined; disabled?: boolean; onChange: (value: T) => void; children?: ReactNode;
}) {
  return (
    <div className="options">
      {options.map((o) => (
        <button type="button" key={String(o.value)} className={o.value === value ? "option active" : "option"}
                aria-pressed={o.value === value} disabled={disabled} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
      {children}
    </div>
  );
}

/** A number that counts once it is complete: on Enter, or on leaving the field. */
export function NumberBox({ label, unit, value, min, max, step = 1, disabled, focus, onChange }: {
  label: string; unit: string; value: number; min: number; max: number; step?: number; disabled?: boolean; focus?: boolean; onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null); // while typing
  const n = Number(text);
  const bad = text !== null && (text.trim() === "" || !(n >= min && n <= max));
  const commit = () => {
    if (text !== null && !bad) {
      const rounded = Number((Math.round(n / step) * step).toFixed(1));
      if (rounded !== value) onChange(Math.max(min, rounded));
    }
    setText(null);
  };
  return (
    <span className="number-box">
      <input type="number" inputMode="decimal" aria-label={label} aria-invalid={bad} title={`${min} to ${max}`} min={min} max={max} step={step}
             disabled={disabled} autoFocus={focus} value={text ?? value} onChange={(e) => setText(e.target.value)} onBlur={commit}
             onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
      <span className="muted">{unit}</span>
      {bad && <span className="error small">{min} to {max}</span>}
    </span>
  );
}

/** The usual values as buttons, and any other one behind "Other". */
export function Amount({ label, options, value, unit, min, max, disabled, onChange }: {
  label: string; options: Option<number>[]; value: number; unit: string; min: number; max: number; disabled?: boolean; onChange: (value: number) => void;
}) {
  const [asked, setAsked] = useState(false);
  const other = asked || !options.some((o) => o.value === value);
  return (
    <Choice options={options} value={other ? undefined : value} disabled={disabled} onChange={(v) => { setAsked(false); onChange(v); }}>
      {other ? <NumberBox label={label} unit={unit} value={value} min={min} max={max} disabled={disabled} focus={asked} onChange={onChange} />
        : <button type="button" className="option" disabled={disabled} onClick={() => setAsked(true)}>Other…</button>}
    </Choice>
  );
}
