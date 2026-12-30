// Under the live view of all cameras: a task for each camera, and what they mean together.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Access } from "./App";
import { AuthError, call } from "./api";
import { Choice, Setting, Switch } from "./controls";
import { usePoll, useVisible } from "./hooks";
import { Combination, CombinationPage, Condition, GROUPS, HOW, IDEAS, See, Shown, isState, long, newCombination, newTask, taskText, yesNo } from "./combinations";
import { shortStamp } from "./pictures";

const PATH = "/v1/admin/combinations";
const MOST_TASKS = 4;
const plain = ({ fired: _f, true: _t, holds: _h, ...c }: Shown): Combination => c;

export default function Combinations({ session, onAuthError, cameras }: Access & { cameras: string[] }) {
  const visible = useVisible();
  const { data, error, reload } = usePoll<CombinationPage>(session, PATH, visible ? 5000 : 0, onAuthError);
  const [edited, setEdited] = useState<{ start: Combination; isNew: boolean } | null>(null);
  const [ideas, setIdeas] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function save(change: (items: Combination[]) => Combination[]) {
    if (!data) return false;
    setBusy(true);
    setFailed(null);
    try {
      await call(session, PATH, { method: "PUT", body: JSON.stringify({ items: change(data.items.map(plain)), version: data.version }) });
      return true;
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setFailed((e as Error).message);
      return false;
    } finally {
      await reload();
      setBusy(false);
    }
  }
  const replace = (c: Combination) => save((items) => items.some((i) => i.id === c.id) ? items.map((i) => (i.id === c.id ? c : i)) : [...items, c]);
  const open = (start: Combination, isNew: boolean) => { setFailed(null); setEdited({ start, isNew }); };
  const full = !!data && data.items.length >= data.most, choosing = !!data && !full && (ideas || !data.items.length);

  return (
    <section className="card combinations">
      <header>
        <h2>Combined tasks</h2>
        {!!data?.items.length && !full && <button className={ideas ? "ghost" : ""} aria-expanded={ideas} onClick={() => setIdeas(!ideas)}>{ideas ? "Close" : "Add"}</button>}
      </header>
      <p className="muted">Give each camera something to look out for. When the tasks come true together, you get an alert with a photo of the cameras.</p>
      {(failed || error) && !edited && <p className="error" role="alert">{failed ?? error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {choosing && (
        <div className="ideas">
          {IDEAS.map((idea) => (
            <button type="button" className="idea" key={idea.name} onClick={() => open(newCombination(cameras, idea), true)}>
              <strong>{idea.name}</strong><span className="muted small">{idea.about}{idea.two && cameras.length < 2 && " Made for two cameras."}</span>
            </button>
          ))}
          <button type="button" className="idea own" onClick={() => open(newCombination(cameras), true)}>
            <strong>+ Your own</strong><span className="muted small">Choose the cameras and their tasks yourself.</span>
          </button>
        </div>
      )}
      {!!data?.items.length && (
        <ul className="combination-list">
          {data.items.map((c) => (
            <Item key={c.id} c={c} page={data} busy={busy} onEdit={() => open(plain(c), false)} onSwitch={(on) => replace({ ...plain(c), on })}
                  onRemove={() => save((items) => items.filter((i) => i.id !== c.id))} />
          ))}
        </ul>
      )}
      {edited && data && (
        <Editor {...edited} cameras={cameras} telegram={data.telegram} busy={busy} error={failed} onClose={() => setEdited(null)}
                onSave={async (c) => { if (await replace(c)) { setEdited(null); setIdeas(false); } }} />
      )}
    </section>
  );
}

function Item({ c, page, busy, onEdit, onSwitch, onRemove }: {
  c: Shown; page: CombinationPage; busy: boolean; onEdit: () => void; onSwitch: (on: boolean) => void; onRemove: () => void;
}) {
  const [sure, setSure] = useState(false);
  const wrong = [...new Set(c.conditions.map((t) => t.device))].map((name) => [name, page.cameras[name]] as const)
    .filter(([, camera]) => !camera || camera.silent || camera.error);
  return (
    <li className={c.on ? "" : "off"}>
      <div className="combination-head">
        <strong>{c.name}</strong>
        {c.on && c.true && <span className="badge sev medium">true now</span>}
        <span className="muted small">{c.fired ? `Last alert ${shortStamp(c.fired)}` : c.on ? "No alert yet" : ""}</span>
      </div>
      <p className="small">
        {c.conditions.length > 1 ? HOW[c.how] : "One task"}{c.how === "order" && `, within ${long(c.within)}`}
        {c.start && c.end && ` · ${c.start} to ${c.end}`} · at most one alert every {long(c.pause).replace(/^1 /, "")}
        {c.telegram && page.telegram && " · Telegram"}{c.lights && " · alarm lights"}
      </p>
      <ol className="tasks">
        {c.conditions.map((t, i) => (
          <li key={i}>
            <span className={`dot ${c.on && c.holds[i] ? "good" : ""}`} aria-hidden="true" />
            <span><strong>{t.device}</strong> {taskText(t)}</span>
            {c.on && <span className="muted small">{c.holds[i] == null ? "not known yet" : c.holds[i] ? "yes" : "no"}</span>}
          </li>
        ))}
      </ol>
      {c.on && wrong.map(([name, camera]) => (
        <p className="notice" key={name}>
          <strong>{name}</strong>: {camera?.error && !camera.silent ? camera.error
            : camera ? "has not said for a while what it sees." : "has not said yet what it sees. This takes up to a minute. If it stays so, update its sentinel program."}
        </p>
      ))}
      <div className="combination-actions">
        <Switch label="On" on={c.on} disabled={busy} onChange={onSwitch} />
        <button className="ghost" disabled={busy} onClick={onEdit}>Edit</button>
        {sure ? <><button className="danger" disabled={busy} onClick={onRemove}>Remove it</button><button className="ghost" onClick={() => setSure(false)}>Keep</button></>
          : <button className="ghost" disabled={busy} onClick={() => setSure(true)}>Remove</button>}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- the window

const LASTS = [0, 10, 30, 60, 120, 300, 600, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400];
const WITHIN = [10, 30, 60, 120, 180, 300, 600, 1800, 3600], PAUSES = [60, 300, 600, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400];

function Seconds({ label, value, options, onChange }: { label: string; value: number; options: number[]; onChange: (v: number) => void }) {
  const all = options.includes(value) ? options : [...options, value].sort((a, b) => a - b);
  return (
    <label>{label}
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>{all.map((s) => <option key={s} value={s}>{s ? long(s) : "at once"}</option>)}</select>
    </label>
  );
}

function Editor({ start, isNew, cameras, telegram, busy, error, onSave, onClose }: {
  start: Combination; isNew: boolean; cameras: string[]; telegram: boolean; busy: boolean; error: string | null; onSave: (c: Combination) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), message = useRef<HTMLParagraphElement>(null);
  const [c, setC] = useState(start);
  const set = (change: Partial<Combination>) => setC({ ...c, ...change });
  const setTasks = (conditions: Condition[]) => set({ conditions, how: conditions.length < 2 ? "all" : c.how });
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { if (error) message.current?.scrollIntoView({ block: "nearest" }); }, [error]);
  const names = [...new Set([...cameras, ...c.conditions.map((t) => t.device)])];
  return (
    <dialog ref={dialog} className="alert-dialog combination-dialog" aria-label={isNew ? "New combination" : "Edit the combination"} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave({ ...c, name: c.name.trim() }); }}>
        <header>
          <h2>{isNew ? "New combination" : "Edit the combination"}</h2>
          <button type="button" className="ghost" onClick={() => dialog.current?.close()}>Cancel</button>
          <button disabled={busy || !c.name.trim()}>{busy ? "Saving…" : isNew ? "Add" : "Save"}</button>
        </header>
        {error && <p ref={message} className="error" role="alert">{error}</p>}
        <label>Name <input value={c.name} maxLength={80} required onChange={(e) => set({ name: e.target.value })} /></label>
        <ol className="task-forms">
          {c.conditions.map((t, i) => (
            <li key={i}>
              <Task n={i + 1} task={t} cameras={names} onChange={(task) => setTasks(c.conditions.map((o, k) => (k === i ? task : o)))}
                    onRemove={c.conditions.length > 1 ? () => setTasks(c.conditions.filter((_, k) => k !== i)) : undefined} />
            </li>
          ))}
        </ol>
        {c.conditions.length < MOST_TASKS && (
          <button type="button" className="ghost add-task" onClick={() => setTasks([...c.conditions, newTask(cameras[c.conditions.length % cameras.length])])}>+ Another task</button>
        )}
        {c.conditions.length > 1 && (
          <Setting label="Alert when they are true">
            <Choice options={Object.entries(HOW).map(([value, label]) => ({ value: value as Combination["how"], label }))} value={c.how} onChange={(how) => set({ how })} />
            {c.how === "order" && <Seconds label="From one to the next, at most" value={c.within} options={WITHIN} onChange={(within) => set({ within })} />}
          </Setting>
        )}
        <Setting label="When and how">
          <Switch label="Only at certain hours" on={c.start !== null} onChange={(on) => set(on ? { start: "22:00", end: "06:00" } : { start: null, end: null })} />
          {c.start !== null && (
            <div className="hours">
              <label>From <input type="time" required value={c.start} onChange={(e) => set({ start: e.target.value })} /></label>
              <label>To <input type="time" required value={c.end ?? ""} onChange={(e) => set({ end: e.target.value })} /></label>
            </div>
          )}
          <Seconds label="At most one alert every" value={c.pause} options={PAUSES} onChange={(pause) => set({ pause })} />
          <Switch label="Telegram message with the photo" on={c.telegram} onChange={(on) => set({ telegram: on })} />
          {c.telegram && !telegram && <span className="muted small">Telegram is not set up on the gateway, so no message is sent. The alert is on the Alerts page.</span>}
          <Switch label="Alarm lights, white and red" on={c.lights} onChange={(lights) => set({ lights })} />
        </Setting>
      </form>
    </dialog>
  );
}

const PARTS = ["top left", "top", "top right", "left", "middle", "right", "bottom left", "bottom", "bottom right"];

function Task({ n, task: t, cameras, onChange, onRemove }: { n: number; task: Condition; cameras: string[]; onChange: (t: Condition) => void; onRemove?: () => void }) {
  const set = (change: Partial<Condition>) => onChange({ ...t, ...change }), thing = !isState(t.see), somewhere = t.area.length > 0;
  return (
    <fieldset>
      <legend>Task {n}</legend>
      <div className="task-fields">
        <label>Camera <select value={t.device} onChange={(e) => set({ device: e.target.value })}>{cameras.map((name) => <option key={name}>{name}</option>)}</select></label>
        <label>Looks for
          <select value={t.see} onChange={(e) => { const see = e.target.value as See; set({ see, ...(isState(see) ? { count: 1, area: [] } : {}) }); }}>
            {GROUPS.map(([group, all]) => <optgroup key={group} label={group}>{Object.entries(all).map(([see, name]) => <option key={see} value={see}>{name}</option>)}</optgroup>)}
          </select>
        </label>
        <label>True when
          <select value={String(t.absent)} onChange={(e) => set({ absent: e.target.value === "true" })}>{yesNo(t.see).map((text, i) => <option key={text} value={String(i === 1)}>{text}</option>)}</select>
        </label>
        {thing && (
          <label>How many, at least
            <select value={t.count} onChange={(e) => set({ count: Number(e.target.value) })}>
              {Array.from({ length: Math.max(6, t.count) }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
            </select>
          </label>
        )}
        <Seconds label="For how long" value={t.seconds} options={LASTS} onChange={(seconds) => set({ seconds })} />
      </div>
      {thing && (
        <div className="task-area">
          <label className="check"><input type="checkbox" checked={somewhere} onChange={(e) => set({ area: e.target.checked ? [4] : [] })} />Only in a part of the picture</label>
          {somewhere && (
            <div className="area" role="group" aria-label="Parts of the picture">
              {PARTS.map((name, i) => {
                const on = t.area.includes(i);
                return <button type="button" key={name} aria-label={name} title={name} aria-pressed={on} disabled={on && t.area.length === 1}
                               onClick={() => set({ area: on ? t.area.filter((a) => a !== i) : [...t.area, i].sort((a, b) => a - b) })} />;
              })}
            </div>
          )}
        </div>
      )}
      {onRemove && <button type="button" className="link small" onClick={onRemove}>Remove this task</button>}
    </fieldset>
  );
}
