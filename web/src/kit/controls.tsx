// Settings that save themselves: a switch, a choice, a list, a number or a text.
import { ReactNode, useId, useState } from "react";
import type { Field, Option, Value } from "./types";

type Change = (value: Value) => void;

export function Setting({ field, value, disabled, onChange }: { field: Field; value: Value; disabled?: boolean; onChange: Change }) {
  const id = useId(), hint = field.hint && <span className="k-hint" id={`${id}-hint`}>{field.hint}</span>;
  if (field.type === "switch") {
    return <div className="k-setting"><Switch label={field.label} on={value === true} disabled={disabled} onChange={onChange} />{hint}</div>;
  }
  const shared = { value, disabled, onChange, id: `${id}-input` };
  return (
    <div className="k-setting">
      {field.type === "choice" ? <span className="k-label" id={id}>{field.label}</span> : <label className="k-label" htmlFor={shared.id}>{field.label}</label>}
      {field.type === "choice" ? <Choice options={field.options ?? []} labelled={id} {...shared} />
        : field.type === "select" ? <Select options={field.options ?? []} {...shared} />
        : <Typed field={field} {...shared} />}
      {hint}
    </div>
  );
}

function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: Change }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="k-switch" disabled={disabled} onClick={() => onChange(!on)}>
      <span className="k-switch-label">{label}</span>
      <span className="k-hint">{on ? "On" : "Off"}</span>
      <span className="k-switch-track" aria-hidden="true"><span /></span>
    </button>
  );
}

export function Choice({ options, value, label, labelled, disabled, onChange }: {
  options: Option[]; value: Value; label?: string; labelled?: string; disabled?: boolean; onChange: Change;
}) {
  return (
    <div className="k-options" role="group" aria-label={label} aria-labelledby={labelled}>
      {options.map((o) => (
        <button type="button" key={String(o.value)} className="k-option" aria-pressed={o.value === value} disabled={disabled}
                onClick={() => { if (o.value !== value) onChange(o.value); }}>{o.label}</button>
      ))}
    </div>
  );
}

/** One of several, of which the device may have set another one: that one is in the list too. */
function Select({ options, value, id, disabled, onChange }: { options: Option[]; value: Value; id: string; disabled?: boolean; onChange: Change }) {
  const all = options.some((o) => o.value === value) ? options : [...options, { value, label: String(value ?? "–") }];
  return (
    <select id={id} className="k-input" disabled={disabled} value={all.findIndex((o) => o.value === value)}
            onChange={(e) => onChange(all[Number(e.currentTarget.value)].value)}>
      {all.map((o, i) => <option key={i} value={i}>{o.label}</option>)}
    </select>
  );
}

/** A number or a text. It counts once it is complete: on Enter, or on leaving the field. */
function Typed({ field, value, id, disabled, onChange }: { field: Field; value: Value; id: string; disabled?: boolean; onChange: Change }) {
  const [text, setText] = useState<string | null>(null); // while typing
  const { min = -Infinity, max = Infinity, step = 1, unit, empty } = field, number = field.type === "number";
  const blank = text !== null && text.trim() === "", n = Number(text);
  const bad = text !== null && (blank ? empty == null : number && !(n >= min && n <= max));
  const range = number && Number.isFinite(min) && Number.isFinite(max) ? `${min} to ${max}` : undefined;
  const commit = () => {
    if (text !== null && !bad) {
      const next = blank ? null : number ? Number((Math.round(n / step) * step).toFixed(3)) : text.trim();
      if (next !== value) onChange(next);
    }
    setText(null);
  };
  let after: ReactNode = unit && <span className="k-muted">{unit}</span>;
  if (bad) after = <>{after}<span className="k-error" role="alert">{blank ? "Needs a value" : range}</span></>;
  return (
    <span className="k-typed">
      <input id={id} className={number ? "k-input k-number" : "k-input"} type={number ? "number" : "text"} inputMode={number ? "decimal" : undefined}
             aria-invalid={bad} title={range} min={field.min} max={field.max} step={number ? step : undefined} placeholder={empty} disabled={disabled}
             value={text ?? String(value ?? "")} onChange={(e) => setText(e.currentTarget.value)} onBlur={commit}
             onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setText(null); }} />
      {after}
    </span>
  );
}
