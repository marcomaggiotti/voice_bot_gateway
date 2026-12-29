// The styles of charts that can be put on a page, and what each can show. The names are stored (app/charts.py): do not rename them.
export type Measure = "movement" | "cat" | "other" | "unchecked";
export type By = "day" | "weekday" | "hour" | "part" | "result" | "camera";
export type Chart = {
  id: string; type: string; title: string; by: By; measures: Measure[]; average: boolean; colourful: boolean; wide: boolean; note: string;
};

/** The colour belongs to what is counted, in every chart. */
export const MEASURES: Record<Measure, { name: string; color: string }> = {
  movement: { name: "All movements", color: "var(--c3)" },
  cat: { name: "Cat", color: "var(--c1)" },
  other: { name: "No cat found", color: "var(--c2)" },
  unchecked: { name: "Not checked", color: "var(--c0)" },
};
export const BY: Record<By, string> = {
  day: "Day", weekday: "Day of the week", hour: "Hour of the day", part: "Part of the day", result: "What was in the photo", camera: "Camera",
};

export type Style = {
  type: string; name: string; about: string; by: By[]; measures: [number, number];
  most: number; // rows; with more days than this, some are put together
  fixed?: string; // said in place of "compare by", when the style decides it
  share?: true; // parts of a whole: it does not matter whether they are totals or averages
  recolour?: true; // can have a colour for each row
};
const FEW: By[] = ["part", "weekday", "result", "camera"], ALL: By[] = ["day", "hour", "weekday", "part", "result", "camera"], ORDER: By[] = ["day", "hour", "weekday", "part"];

/** In the order of the user's picture; the plain columns are added. */
export const STYLES: Style[] = [
  { type: "circular", name: "Circular bar chart", about: "Bars bent to rings, for a few values", by: FEW, measures: [1, 1], most: 8, recolour: true },
  { type: "combination", name: "Combination chart", about: "Columns with a line: a second value, or the average of three neighbours", by: ORDER, measures: [1, 2], most: 31 },
  { type: "speedometer", name: "Speedometer chart", about: "The newest day against the highest one", by: ["day"], measures: [1, 1], most: 366, fixed: "The newest day, on a scale up to the highest one" },
  { type: "stacked", name: "Stacked column chart", about: "What the total is made of", by: ALL, measures: [2, 3], most: 31 },
  { type: "curved", name: "Curved bar chart", about: "Columns as soft hills", by: ORDER, measures: [1, 1], most: 24, recolour: true },
  { type: "triangle", name: "Triangle bar chart", about: "Columns as peaks", by: ALL, measures: [1, 1], most: 24, recolour: true },
  { type: "cycle", name: "Process cycle", about: "The round of a day or a week, with a value at each step", by: ["part", "weekday"], measures: [1, 1], most: 8, recolour: true },
  { type: "grouped", name: "Grouped bar chart", about: "Values side by side", by: ALL, measures: [2, 4], most: 14 },
  { type: "donut", name: "Donut chart", about: "Shares of a whole, with the total in the middle", by: FEW, measures: [1, 1], most: 7, share: true },
  { type: "bar", name: "Bar chart", about: "Lying bars, best for comparing exactly", by: ALL, measures: [1, 1], most: 24, recolour: true },
  { type: "tornado", name: "Tornado chart", about: "Two values back to back", by: ALL, measures: [2, 2], most: 24 },
  { type: "pyramid", name: "Pyramid chart", about: "Shares as layers, the largest at the bottom", by: FEW, measures: [1, 1], most: 7, share: true },
  { type: "bubbles", name: "Bubbles chart", about: "Circles within each other, the area is the value", by: FEW, measures: [1, 1], most: 6 },
  { type: "timeline", name: "Timeline", about: "The newest times, each a link to its photo", by: ["day"], measures: [1, 1], most: 366, fixed: "The newest times" },
  { type: "radial", name: "Radial histogram", about: "The 24 hours as a clock", by: ["hour"], measures: [1, 1], most: 24, fixed: "The hours of the day" },
  { type: "line", name: "Line chart", about: "How it develops", by: ORDER, measures: [1, 4], most: 92 },
  { type: "histogram", name: "Histogram", about: "How much time passes until the next one", by: ["day"], measures: [1, 1], most: 366, fixed: "The time from one to the next" },
  { type: "stepped", name: "Stepped line graph", about: "A line that holds each value", by: ORDER, measures: [1, 4], most: 92 },
  { type: "pie", name: "Pie chart", about: "Shares of a whole", by: FEW, measures: [1, 1], most: 7, share: true },
  { type: "spline", name: "Spline graph", about: "A line with soft bends", by: ORDER, measures: [1, 4], most: 92 },
  { type: "isoline", name: "Isoline map", about: "A map of the week: the hours across, the days down, the height is how much", by: ["weekday"], measures: [1, 1], most: 7, fixed: "Each hour of each day of the week" },
  { type: "area", name: "Proportional area chart", about: "Cats of different sizes, the area is the value", by: FEW, measures: [1, 1], most: 7, recolour: true },
  { type: "fraction", name: "Pictorial fraction chart, rows", about: "Twenty cats, each is 5%", by: FEW, measures: [1, 1], most: 7, share: true },
  { type: "figure", name: "Pictorial fraction chart, figure", about: "One cat, filled layer by layer", by: FEW, measures: [1, 1], most: 7, share: true },
  { type: "half", name: "Half circle chart", about: "Two values as half circles, the area is the value", by: FEW, measures: [2, 2], most: 8 },
  { type: "columns", name: "Column chart", about: "Plain columns", by: ALL, measures: [1, 1], most: 92, recolour: true },
];
export const styleOf = (type: string) => STYLES.find((s) => s.type === type);

/** The same choices in another style, changed only where that one cannot have them. */
export function fitted(c: Chart, style: Style, fallback: Measure): Chart {
  const by = style.by.includes(c.by) ? c.by : style.by[0];
  if (by === "result") return { ...c, type: style.type, by, measures: style.measures[0] > 1 ? several(c.measures, style, fallback) : ["movement"] };
  return { ...c, type: style.type, by, measures: several(c.measures, style, fallback) };
}
/** Those that may be chosen: in a stack nothing may be counted twice. */
export const allowed = (style: Style): Measure[] => (Object.keys(MEASURES) as Measure[]).filter((m) => style.type !== "stacked" || m !== "movement");
function several(now: Measure[], style: Style, fallback: Measure): Measure[] {
  const can = allowed(style), [least, most] = style.measures;
  const kept = now.filter((m) => can.includes(m)).slice(0, most);
  const more = [fallback, "cat", "other", "unchecked", "movement"] as Measure[];
  for (const m of more) if (kept.length < (style.type === "stacked" ? most : least) && can.includes(m) && !kept.includes(m)) kept.push(m);
  return kept;
}

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join("");
const chart = (id: string, type: string, by: By, measures: Measure[], more: Partial<Chart> = {}): Chart =>
  ({ id, type, by, measures, title: "", average: false, colourful: false, wide: false, note: "", ...more });

/** What the page shows until the user changes something. */
export const FIRST: Chart[] = [
  chart("days", "stacked", "day", ["cat", "other", "unchecked"], { title: "Movements per day" }),
  chart("hours", "stacked", "hour", ["cat", "other", "unchecked"], { title: "Rush hours" }),
  chart("clock", "radial", "hour", ["movement"], { title: "Movements around the clock" }),
  chart("week", "isoline", "weekday", ["movement"], { title: "Map of the week" }),
];

/** In place of a title that the user did not write. */
export function titleOf(c: Chart): string {
  if (c.title) return c.title;
  const what = c.by === "result" ? "Movements" : c.measures.map((m) => MEASURES[m].name).join(", ");
  if (c.type === "histogram") return `${what}: time until the next one`;
  if (c.type === "timeline") return `${what}: the newest`;
  if (c.type === "speedometer") return `${what}: newest day`;
  if (c.type === "isoline") return `${what} in the week`;
  return `${what} by ${BY[c.by].charAt(0).toLowerCase()}${BY[c.by].slice(1)}`;
}
