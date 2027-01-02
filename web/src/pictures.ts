// The camera's pictures in words, and as files: one by one, together in a ZIP file, or in a PDF.
import { href } from "./App";
import { AuthError, HomeAlert, Picture, PictureTag, Session, callRaw } from "./api";
import { duration } from "./hooks";
import { PerPage, PdfPicture, canShow, cellWidth, pdf } from "./pdf";
import { zip } from "./zip";

// ------------------------------------------------------------------------- in words

export const TAGS: Record<PictureTag, string> = { movement: "Movement", combined: "Combined tasks", air: "Air alarm", sensor: "Air sensor" };
const PM_NAMES: Record<string, string> = { pm25: "PM2.5", pm10: "PM10" };
const SENSOR_PROBLEMS: Record<string, string> = { disconnected: "Air sensor unplugged", identity: "Air sensor swapped" };

/** Why the camera took it, and how serious that is. */
export function tagOf(p: Picture): { text: string; level: "" | "high" | "critical" } {
  if (p.tag === "air" && p.type === "pm_peak") return { text: `${p.label ?? PM_NAMES[p.metric] ?? p.metric} peak`, level: "" };
  if (p.tag === "air") return { text: `${p.label ?? PM_NAMES[p.metric] ?? p.metric} alarm`, level: "high" };
  if (p.tag === "sensor") return { text: SENSOR_PROBLEMS[p.problem] ?? "Air sensor problem", level: "critical" };
  return { text: TAGS[p.tag], level: "" };
}

/** `parts` in one line, which can break between them but not between a number and its unit. */
const line = (...parts: (string | false | 0 | null | undefined)[]) => parts.filter(Boolean).join(" · ").replace(/(\d) (?=[a-zµ])/g, "$1\u00a0");

export function details(p: Picture): string {
  if (p.tag === "movement") return line(what(p), p.duration && `${Math.round(p.duration)} s`);
  if (p.tag === "combined") return what(p);
  return line(what(p), p.active || !p.end ? "ongoing" : duration((p.end - p.start) / 60));
}
function what(p: Picture): string {
  if (p.tag === "movement") return line(p.mode === "night" ? "night" : "day", p.score != null && `${p.score}% of the picture moved`);
  if (p.tag === "combined") return `${p.label}: ${p.detail}`;
  if (p.tag === "sensor") return p.label;
  return line(`Peak ${p.peak.toFixed(1)} µg/m³, ${p.type === "pm_peak" ? "photo from" : "alarm at"} ${p.threshold}`);
}

/** The alert that a picture belongs to. */
export function alertOf(p: Picture, device: string): HomeAlert {
  const { text, level } = tagOf(p), span = p.tag === "movement" || p.tag === "combined" ? { ts: p.ts, end: null, active: false } : { ts: p.start, end: p.end, active: p.active };
  return { id: `${device}/${p.alert_id}`, alert_id: p.alert_id, device, kind: p.tag, level: level || "info", title: text, code: p.code, detail: what(p), ...span,
           thumb_url: p.thumb_url, image_url: p.image_url };
}

/** The name of an alert: 29122026_1233_MOVE2, its local date, time and type (app/tools/alerts.py). What it is in words is its tag. */
export function nameOf({ ts, code, title }: Pick<HomeAlert, "ts" | "code" | "title">): string {
  const d = new Date(ts * 1000);
  return code ? `${two(d.getDate())}${two(d.getMonth() + 1)}${d.getFullYear()}_${two(d.getHours())}${two(d.getMinutes())}_${code}` : title;
}
export const pictureName = (p: Picture) => nameOf(alertOf(p, ""));

/** Where a photo is in the gallery of its camera. Everything that shows a photo leads there. */
export const inGallery = (device: string | null | undefined, alertId: string) => href("Camera", device, alertId);

/** What there is to know about the clip of a movement when it cannot be played here. */
export function clipNote(p: Picture): string {
  if (p.tag !== "movement" || p.clip_url) return "";
  if (p.recording) return "Its clip is being recorded";
  if (p.clip_deleted) return "Its clip was deleted: clips are kept as long as on the Pi";
  return p.clip ? "Its clip was recorded on the Pi and is not uploaded" : p.clip === false ? "No clip was recorded" : "";
}

const text = (ts: number, options: Intl.DateTimeFormatOptions) => new Date(ts * 1000).toLocaleString(undefined, options);
const TIME = { hour: "2-digit", minute: "2-digit" } as const, DAY = { day: "numeric", month: "short" } as const;
export const stamp = (ts: number) => text(ts, { weekday: "short", ...DAY, ...TIME, second: "2-digit" });
export const shortStamp = (ts: number) => text(ts, { ...DAY, ...TIME });

// -------------------------------------------------------------------------- as files

const AT_ONCE = 4, TRIES = 3;
/** Wide enough to be sharp on paper: about 200 dots per inch. The files stay small enough to send. */
const PRINT_WIDTH = (perPage: PerPage) => Math.round(cellWidth(perPage) / 72 * 200);

/** How a file was made: from how many pictures, and which are missing in it. */
export type Saved = { count: number; notUploaded: number; failed: number };
export type Job = { session: Session; pictures: Picture[]; signal: AbortSignal; onProgress: (done: number) => void };

const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (ts: number) => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const clockOf = (ts: number) => { const d = new Date(ts * 1000); return `${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`; };

/** One picture as it is, several in a ZIP file. */
export async function download(job: Job): Promise<Saved> {
  const { made, saved } = await collect(job, async (photo) => photo);
  const used = new Set<string>();
  const entries = made.map(({ picture: p, result: data }) => {
    const name = pictureName(p).replace(/[^\w.-]+/g, "-");
    let unique = name;
    for (let n = 2; used.has(unique); n++) unique = `${name}_${n}`;
    used.add(unique);
    return { name: `${unique}.jpg`, data, time: new Date(p.ts * 1000) };
  });
  if (entries.length === 1) save(entries[0].data, entries[0].name);
  else if (entries.length) save(await zip(entries), `${fileName(job)}.zip`);
  return saved;
}

export async function makePdf(job: Job, perPage: PerPage): Promise<Saved> {
  const { made, saved } = await collect(job, (photo, p) => forPrint(photo, p, PRINT_WIDTH(perPage)));
  if (made.length) {
    const taken = made.map((m) => m.picture.ts), [first, last] = [taken[0], taken[taken.length - 1]];
    const count = made.length === 1 ? "1 picture" : `${made.length} pictures`;
    save(pdf(`Pictures of ${cameraOf(job)}`, `${count}, ${first === last ? longStamp(first) : `${longStamp(first)} to ${longStamp(last)}`}`,
             made.map((m) => m.result), perPage), `${fileName(job)}.pdf`);
  }
  return saved;
}

const cameraOf = (job: Job) => job.session.device ?? "camera";

function fileName(job: Job): string {
  const days = job.pictures.map((p) => dayOf(p.ts)).sort(), [first, last] = [days[0], days[days.length - 1]];
  return `${cameraOf(job)}_pictures_${first}${first === last ? "" : `_to_${last}`}`;
}

/** With the year. In a script that the PDF's font lacks, as numbers. */
function longStamp(ts: number): string {
  const local = text(ts, { weekday: "short", ...DAY, year: "numeric", ...TIME, second: "2-digit" });
  return canShow(local) ? local : `${dayOf(ts)} ${clockOf(ts).replace(/-/g, ":")}`;
}

async function forPrint(photo: Blob, p: Picture, maxWidth: number): Promise<PdfPicture> {
  const image = await createImageBitmap(photo), scale = Math.min(1, maxWidth / image.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", .85));
  if (!jpeg) throw new Error("the browser could not convert it");
  return { jpeg, width: canvas.width, height: canvas.height, title: pictureName(p), lines: [`${longStamp(p.ts)} · ${tagOf(p).text}`, details(p)] };
}

/** Loads the photos, a few at a time, and makes something of each, the oldest first. A photo that is missing or broken is left out. */
async function collect<T>({ session, pictures, signal, onProgress }: Job, make: (photo: Blob, p: Picture) => Promise<T>) {
  const sorted = [...pictures].sort((a, b) => a.ts - b.ts), results = new Map<Picture, T>();
  const saved: Saved = { count: 0, notUploaded: 0, failed: 0 };
  let next = 0, done = 0;
  const work = async () => {
    while (next < sorted.length) {
      const p = sorted[next++];
      const photo = await load(session, p, signal);
      try {
        if (photo) results.set(p, await make(photo, p));
        else if (photo === null) saved.notUploaded++;
        else saved.failed++;
      } catch {
        saved.failed++;
      }
      signal.throwIfAborted();
      onProgress(++done);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  saved.count = results.size;
  return { saved, made: sorted.filter((p) => results.has(p)).map((picture) => ({ picture, result: results.get(picture)! })) };
}

/** Null: the Pi has not uploaded it yet. Undefined: it could not be loaded, also when tried again. */
async function load(session: Session, p: Picture, signal: AbortSignal): Promise<Blob | null | undefined> {
  for (let n = 1; n <= TRIES; n++) {
    try {
      const res = await callRaw(session, `/v1/admin/sentinel/alerts/${encodeURIComponent(p.alert_id)}/image?variant=full`, signal);
      if (res.ok) return await res.blob();
      if (res.status === 404) return null;
    } catch (e) {
      if (signal.aborted || e instanceof AuthError) throw e;
    }
    if (n < TRIES) await new Promise((r) => setTimeout(r, n * 1000));
    signal.throwIfAborted();
  }
  return undefined;
}

export function save(file: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
