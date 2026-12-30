// Draws what a device describes (types.ts). It knows nothing about sensors: names, colours and
// thresholds come from the device.
import { ReactNode, useState } from "react";
import LineChart, { Line } from "./LineChart";
import Flow from "./Flow";
import LivePicture from "./LivePicture";
import Log from "./Log";
import { Picture, Show, safe, wordsOf } from "./Part";
import { Setting } from "./controls";
import { moment } from "./format";
import type { Action, Card, Page, Row, Shot, Value } from "./types";

/** The way to the device. Without it (a copy that the device sent) nothing can be pressed. */
export type Live = {
  send: (method: string, path: string, body: unknown) => Promise<void>; // throws an Error that can be shown
  reload: () => Promise<Page | null>;
};
type Of<K extends Card["kind"]> = Extract<Card, { kind: K }>;
/** The same card after the page was read again. */
type Find = (page: Page) => Card | undefined;
const EVERY = 2; // seconds between two looks while waiting for a card to change

export default function Cards({ page, live }: { page: Page; live?: Live }) {
  const seen = new Map<string, number>();
  return (
    <div className="k-cards">
      {page.cards.map((card) => {
        const n = seen.get(keyOf(card)) ?? 0;
        seen.set(keyOf(card), n + 1);
        return <CardView key={`${keyOf(card)} ${n}`} card={card} live={live} find={(p) => p.cards.find((c) => keyOf(c) === keyOf(card))} />;
      })}
    </div>
  );
}
const keyOf = (card: Card) => `${card.kind} ${card.title ?? ""}`;

function CardView({ card, live, find, inside }: { card: Card; live?: Live; find: Find; inside?: boolean }) {
  const work = useWork(card, find, live);
  const { title, note, badge, text, commands = [], links = [], actions = [], fields = [], half } = card;
  const bare = card.kind === "tiles"; // tiles are cards themselves
  const row = actions.length > 0 || links.length > 0;
  return (
    <section className={inside ? "k-inside" : `${bare ? "k-group" : "k-card"}${half ? " k-half" : ""}`}>
      {(title || badge != null || note != null) && (
        <h2>{title}{badge != null && <Show part={badge} />}{note != null && <span className="k-note"><Show part={note} /></span>}</h2>
      )}
      {text?.split("\n").map((line, i) => <p key={i}>{line}</p>)}
      {commands.map((c) => <Command key={c} text={c} />)}
      {inside && <Content card={card} live={live} find={find} />}
      {fields.length > 0 && (
        <div className="k-settings">
          {fields.map((f) => (
            <Setting key={f.name} field={f} value={work.pending(f.name, f.value)} disabled={work.waiting || !live}
                     onChange={(value) => work.save(f.name, value, f.save ?? card.save)} />
          ))}
        </div>
      )}
      {row && (
        <div className="k-row">
          {actions.map((a) => (
            <button key={a.label} type="button" className={a.main ? "k-button main" : "k-button"} disabled={a.off || !live || work.busy !== null} onClick={() => work.press(a)}>{a.label}</button>
          ))}
          {links.map((l, i) => <span className="k-link" key={i}><Show part={l} /></span>)}
        </div>
      )}
      <p className={work.said?.bad ? "k-said k-error" : "k-said"} role="status">{work.busy ?? work.said?.text}</p>
      {!inside && <Content card={card} live={live} find={find} />}
    </section>
  );
}

/** What a card's buttons and settings do: ask the device, read the page again, and say what came of it. */
function useWork(card: Card, find: Find, live?: Live) {
  const [busy, setBusy] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const [mine, setMine] = useState<Record<string, Value>>({}); // chosen, not confirmed by the device yet

  async function ask({ path, method, body, done, wait }: Omit<Action, "label">, words: string) {
    if (!live) return;
    const before = card.stamp;
    setBusy(wait?.busy ?? words);
    setWaiting(!!wait);
    setSaid(null);
    try {
      await live.send(method ?? "POST", path, body);
      let stamp = await stampAfter(live, find);
      for (let left = wait?.seconds ?? 0; left > 0 && stamp === before; left -= EVERY) {
        await new Promise((later) => setTimeout(later, EVERY * 1000));
        stamp = await stampAfter(live, find);
      }
      const late = wait && stamp === before;
      setSaid(late ? { text: wait.late, bad: true } : done ? { text: done } : null);
    } catch (e) {
      setSaid({ text: (e as Error).message, bad: true });
    } finally {
      setBusy(null);
      setWaiting(false);
    }
  }
  return {
    busy, waiting, said,
    pending: (name: string, value: Value) => (name in mine ? mine[name] : value),
    press: (a: Action) => { if (!a.confirm || window.confirm(a.confirm)) void ask(a, "One moment…"); },
    async save(name: string, value: Value, to: Omit<Action, "label"> | undefined) {
      if (!to) return;
      setMine((m) => ({ ...m, [name]: value }));
      await ask({ method: "PUT", ...to, body: { [name]: value } }, "Saving…");
      setMine(({ [name]: _, ...rest }) => rest);
    },
  };
}
async function stampAfter(live: Live, find: Find) {
  const page = await live.reload();
  return page ? find(page)?.stamp : undefined;
}

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  // Without https a browser has no clipboard: the text is then marked, to copy by hand.
  const copy = (e: { currentTarget: HTMLElement }) => {
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => setCopied(true), () => {});
    else getSelection()?.selectAllChildren(e.currentTarget.previousElementSibling!);
  };
  return <div className="k-command"><code>{text}</code><button type="button" className="k-button" onClick={copy}>{copied ? "Copied" : "Copy"}</button></div>;
}

// ---------------------------------------------------------------- the kinds

function Content({ card, live, find }: { card: Card; live?: Live; find: Find }): ReactNode {
  switch (card.kind) {
    case "card": return null;
    case "tiles": return <Tiles card={card} />;
    case "chart": return <Chart card={card} />;
    case "table": return card.rows.length ? <Table columns={card.columns} rows={card.rows} /> : <Empty card={card} />;
    case "rows": return card.items.length ? <Rows card={card} live={live} find={find} /> : <Empty card={card} />;
    case "facts": return (
      <dl className="k-facts">{card.items.map((f) => <div key={f.label}><dt>{f.label}</dt><dd><Show part={f.value} /></dd></div>)}</dl>
    );
    case "flow": return <Flow card={card} />;
    case "live": return live ? <LivePicture card={card} /> : <p className="k-muted">Only on the device’s own page.</p>;
    case "log": return card.lines.length ? <Log lines={card.lines} file={card.file} /> : <Empty card={card} />;
    case "image": return card.src ? <Picture src={card.src} alt={card.alt} className="k-image" /> : <Empty card={card} />;
    case "gallery": return card.items.length ? <ul className="k-gallery">{card.items.map((s, i) => <Photo key={s.image ?? i} shot={s} />)}</ul> : <Empty card={card} />;
    default: return <p className="k-muted">This part is newer than the dashboard: open the device’s own page.</p>;
  }
}
export const Empty = ({ card }: { card: Card }) => <p className="k-muted">{card.empty ?? "Nothing yet."}</p>;

function Tiles({ card }: { card: Of<"tiles"> }) {
  return (
    <div className="k-tiles">
      {card.items.map((t) => {
        const href = safe(t.href);
        const inner = (
          <>
            <span className="k-label">{t.label}</span>
            <span className="k-value"><Show part={t.value} digits={t.digits} />{t.unit && t.value != null && <small> {t.unit}</small>}</span>
            {t.percent != null && <span className="k-meter"><span className={t.tone} style={{ width: `${Math.min(100, Math.max(0, t.percent))}%` }} /></span>}
            {t.badge != null && <Show part={t.badge} />}
            {t.note != null && <span className="k-hint"><Show part={t.note} /></span>}
          </>
        );
        return href ? <a className="k-tile" href={href} key={t.label}>{inner}</a> : <div className="k-tile" key={t.label}>{inner}</div>;
      })}
    </div>
  );
}

function Chart({ card }: { card: Of<"chart"> }) {
  const { series, rows, unit = "", digits = 1, span = 1, zero, marks, since, until } = card;
  if (rows.length < 2) return <Empty card={{ ...card, empty: rows.length ? "The line starts with the second reading." : card.empty }} />;
  const at = (row: (number | null)[], i: number) => row[i + 1];
  const lines: Line[] = series.flatMap((s, i) => {
    if (s.of != null) return [];
    const more = series.flatMap((e, k) => (e.of === i ? [{ name: e.short ?? e.name, k }] : []));
    const points = rows.flatMap((row) => {
      const ts = row[0], value = at(row, i);
      if (ts == null || value == null) return [];
      return [{ ts, value, also: more.filter((m) => at(row, m.k) != null).map((m) => `${m.name} ${wordsOf(at(row, m.k), digits)}`).join(", ") }];
    });
    return points.length ? [{ name: s.name, short: s.short, slot: i, points }] : [];
  });
  return (
    <>
      <LineChart lines={lines} label={`${card.title ?? "Values"}, ${wordsOf(card.note ?? unit)}`} {...{ since, until, unit, digits, span, zero, marks }} />
      <details className="k-details">
        <summary>Show as table</summary>
        <Table scroll columns={[{ title: "Time" }, ...series.map((s) => ({ title: s.name, number: true }))]}
               rows={[...rows].reverse().map((row) => [{ time: row[0] ?? undefined }, ...series.map((_, i) => wordsOf(at(row, i), digits))])} />
      </details>
    </>
  );
}

function Table({ columns, rows, scroll }: { columns: Of<"table">["columns"]; rows: Of<"table">["rows"]; scroll?: boolean }) {
  return (
    <div className={scroll ? "k-table k-scroll" : "k-table"}>
      <table>
        <thead><tr>{columns.map((c) => <th key={c.title} className={c.number ? "k-num" : undefined}>{c.title}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, i) => <tr key={i}>{columns.map((c, k) => <td key={c.title} className={c.number ? "k-num" : undefined}><Show part={row[k]} digits={1} /></td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

function Rows({ card: { items, first = items.length }, live, find }: { card: Of<"rows">; live?: Live; find: Find }) {
  const others = items.length - first;
  return (
    <>
      {first > 0 && <List items={items.slice(0, first)} live={live} find={find} />}
      {others > 0 && <details className="k-details"><summary>Show {others}{first > 0 && " more"}</summary><List items={items.slice(first)} live={live} find={find} /></details>}
    </>
  );
}

function List({ items, live, find }: { items: Row[]; live?: Live; find: Find }) {
  return (
    <ul className="k-rows">
      {items.map((r, i) => {
        if (!r.card) return <li key={i}><RowLine row={r} /></li>;
        const again: Find = (page) => {
          const list = find(page);
          return list?.kind === "rows" ? list.items.find((o) => o.title === r.title)?.card : undefined;
        };
        return ( // it stays open when the list is sorted anew
          <li key={r.title} className="k-opens">
            <details>
              <summary><RowLine row={r} /></summary>
              <CardView card={r.card} live={live} find={again} inside />
            </details>
          </li>
        );
      })}
    </ul>
  );
}

function RowLine({ row: r }: { row: Row }) {
  const href = safe(r.href);
  return (
    <>
      {r.tone && <span className={`k-dot ${r.tone}`} />}
      <span className="k-row-text">
        <strong>{href ? <a href={href}>{r.title}</a> : r.title}</strong>
        {r.text && <span>{r.text}</span>}
        {r.notes && r.notes.length > 0 && <span className="k-hint k-notes">{r.notes.map((n, k) => <span key={k}><Show part={n} /></span>)}</span>}
      </span>
      {r.image && <Picture src={r.image} alt="" className="k-thumb" />}
      <span className="k-row-end">
        {r.badge != null && <Show part={r.badge} />}
        {r.time != null && <span className="k-hint">{moment(r.time)}</span>}
      </span>
    </>
  );
}

function Photo({ shot }: { shot: Shot }) {
  const href = safe(shot.href), words = wordsOf(shot.title);
  const picture = <Picture src={shot.image ?? ""} alt={words} />;
  return (
    <li>
      {href ? <a href={href} target="_blank" rel="noopener noreferrer">{picture}</a> : picture}
      <span className="k-shot-title">{words}</span>
      {shot.parts && shot.parts.length > 0 && <span className="k-hint k-notes">{shot.parts.map((p, i) => <span key={i}><Show part={p} /></span>)}</span>}
    </li>
  );
}
