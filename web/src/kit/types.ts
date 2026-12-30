// What a device sends and the kit draws. app/devicekit/__init__.py is the other half: it has the same
// names, explains them, and checks what a device sends.

export type Tone = "good" | "info" | "warning" | "serious" | "critical" | "off";

/** A piece of text that can have a colour, a link, a picture or a moment (`time`, `ago`: unix seconds,
 * shown in the reader's own time). */
export type Part = string | number | null | {
  text?: string; tone?: Tone; title?: string; href?: string; image?: string; time?: number; ago?: number;
};

/** What may take a while: the page is read again until the card's `stamp` changes, for so many seconds. */
export type Wait = { seconds: number; busy: string; late: string };
type Request = { path: string; method?: string; done?: string; wait?: Wait };
export type Action = Request & { label: string; body?: unknown; confirm?: string; main?: boolean; off?: boolean };

export type Value = string | number | boolean | null;
export type Option = { value: Value; label: string };
/** A setting. It saves itself, as {name: value}. `empty`: it may be left empty, and means this then. */
export type Field = {
  name: string; label: string; type: "switch" | "choice" | "select" | "number" | "text"; value: Value;
  options?: Option[]; min?: number; max?: number; step?: number; unit?: string; empty?: string; hint?: string; save?: Request;
};

type Common = {
  title?: string; note?: Part; badge?: Part; text?: string; commands?: string[]; links?: Part[]; actions?: Action[];
  fields?: Field[]; save?: Request; stamp?: string | number | null; half?: boolean; empty?: string;
};
export type Tile = { label: string; value?: Part; unit?: string; digits?: number; badge?: Part; note?: Part; percent?: number; tone?: Tone; href?: string };
/** `of`: not a line of its own, but said next to that line's value (its peak, for instance). */
export type Series = { name: string; short?: string; of?: number };
export type Mark = { value: number; label: string };
/** `card`: opens with a click. */
export type Row = { title: string; tone?: Tone; badge?: Part; text?: string; notes?: Part[]; time?: number; image?: string; href?: string; card?: Card };
export type Shot = { image?: string; href?: string; title: Part; parts?: Part[] };

/** `at`: its column and row, from 0. `text`: what it is doing now. `slot`: 1 to 4, the colour of its icon, as of the lines of a chart. */
export type Node = { id: string; title: string; at: number[]; icon?: string; slot?: number; tone?: Tone; text?: Part; href?: string };
/** `active`: something goes through it now. */
export type Wire = { from: string; to: string; text?: string; active?: boolean };

export type Card = Common & (
  | { kind: "card" }
  | { kind: "tiles"; items: Tile[] }
  | { kind: "chart"; series: Series[]; rows: (number | null)[][]; since: number; until: number; unit?: string; digits?: number;
      span?: number; zero?: boolean; marks?: Mark[] }
  | { kind: "table"; columns: { title: string; number?: boolean }[]; rows: Part[][] }
  | { kind: "rows"; items: Row[]; first?: number } // so many are in sight, the others behind "Show 12 more"
  | { kind: "facts"; items: { label: string; value: Part }[] }
  | { kind: "flow"; nodes: Node[]; wires: Wire[]; rows?: string[] } // `rows`: a title above each row
  | { kind: "log"; lines: string[]; file: string } // the oldest line first; `file`: its name when it is saved, without .txt
  // `src` answers with a picture newer than ?after=<unix time>, or 204. Its headers: X-Frame-Time, X-Frame-Note. `late`: why none may arrive
  | { kind: "live"; src: string; alt: string; late?: string }
  | { kind: "image"; src: string; alt: string }
  | { kind: "gallery"; items: Shot[] }
);

/** A choice about the whole page, such as the period: it is part of the page's address. */
export type Control = { param: string; label: string; value: Value; options: Option[] };
export type Page = { cards: Card[]; controls?: Control[]; every?: number };

/** `quick`: it is in the bar at the bottom of a phone, there as `short`. `custom`: the id of the element that
 * the device's own scripts fill. */
export type Entry = {
  id: string; title: string; short?: string; icon: string; group?: string; about?: string; badge?: Part; quick?: boolean; custom?: string;
};
export type Menu = { title: string; about?: string; icon?: string; pages: Entry[]; headers?: Record<string, string> };
