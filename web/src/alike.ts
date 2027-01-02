// Puts together what looks alike in many photos, so that the user can name it at once. It learns nothing and recognises nobody: it
// compares colours, where it is light and dark, the shape, and for things the place. By day and at night (infrared) the same cat
// therefore ends up in two groups.
import type { Box, FoundPhoto, FoundThing } from "./api";
import { overlap } from "./tagging";

export type Look = { colours: number[]; pattern: number[]; mirrored: number[]; shape: number };
/** Something in a photo. `picture`: cut out of it. */
export type Item = { id: string; photo: FoundPhoto; thing: FoundThing; look: Look; picture: string };

const SIDE = 24, CELLS = 8; // of what is compared: pixels, and squares of light and dark
const HUES = 8, GREYS = 6, GREY = 0.18; // less colour than this is a grey
const CUT = 120, MARGIN = 0.08; // the pictures: how high in pixels, and how much around the box
const PLACE = 0.6; // so much of two boxes in common: the same place
const COMPARED = 8; // of a group

/** The photo as it was when the boxes were made: turned clockwise. */
export function upright(image: ImageBitmap, rotate: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas"), sideways = rotate % 180 !== 0;
  canvas.width = sideways ? image.height : image.width;
  canvas.height = sideways ? image.width : image.height;
  const c = canvas.getContext("2d")!;
  c.translate(canvas.width / 2, canvas.height / 2);
  c.rotate((rotate * Math.PI) / 180);
  c.drawImage(image, -image.width / 2, -image.height / 2);
  return canvas;
}

function cut(from: HTMLCanvasElement, [l, t, r, b]: Box, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const c = canvas.getContext("2d", { willReadFrequently: true })!;
  c.imageSmoothingQuality = "high";
  c.drawImage(from, l * from.width, t * from.height, (r - l) * from.width, (b - t) * from.height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function pictureOf(photo: HTMLCanvasElement, [l, t, r, b]: Box): string {
  const x = (r - l) * MARGIN, y = (b - t) * MARGIN, box: Box = [Math.max(0, l - x), Math.max(0, t - y), Math.min(1, r + x), Math.min(1, b + y)];
  const ratio = ((box[2] - box[0]) * photo.width) / ((box[3] - box[1]) * photo.height);
  return cut(photo, box, Math.min(CUT * ratio, CUT * 2), CUT).toDataURL("image/jpeg", 0.8);
}

export function lookOf(photo: HTMLCanvasElement, box: Box): Look {
  const { data } = cut(photo, box, SIDE, SIDE).getContext("2d")!.getImageData(0, 0, SIDE, SIDE);
  const colours = Array<number>(HUES * 2 + GREYS).fill(0), light = Array<number>(CELLS * CELLS).fill(0);
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
    const i = (y * SIDE + x) * 4, [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
    const far = Math.hypot((x + 0.5) / SIDE - 0.5, (y + 0.5) / SIDE - 0.5) * 2; // what is in the corners is rarely part of it
    colours[binOf(r, g, b)] += far <= 1 ? 1 : 0.1;
    light[Math.floor((y * CELLS) / SIDE) * CELLS + Math.floor((x * CELLS) / SIDE)] += 0.3 * r + 0.59 * g + 0.11 * b;
  }
  const all = colours.reduce((a, b) => a + b, 0), mean = light.reduce((a, b) => a + b, 0) / light.length;
  const spread = Math.sqrt(light.reduce((a, b) => a + (b - mean) ** 2, 0)) || 1, pattern = light.map((v) => (v - mean) / spread);
  return {
    colours: colours.map((n) => Math.sqrt(n / all)), pattern, mirrored: pattern.map((_, i) => pattern[i - (i % CELLS) + CELLS - 1 - (i % CELLS)]),
    shape: Math.log(((box[2] - box[0]) * photo.width) / ((box[3] - box[1]) * photo.height)),
  };
}

function binOf(r: number, g: number, b: number): number {
  const high = Math.max(r, g, b), spread = high - Math.min(r, g, b);
  if (!high || spread / high < GREY) return HUES * 2 + Math.min(GREYS - 1, Math.floor(high * GREYS));
  const hue = (high === r ? (g - b) / spread + 6 : high === g ? (b - r) / spread + 2 : (r - g) / spread + 4) % 6;
  return Math.floor((hue / 6) * HUES) % HUES * 2 + (high > 0.5 ? 1 : 0);
}

const times = (a: number[], b: number[]) => { let sum = 0; for (let i = 0; i < a.length; i++) sum += a[i] * b[i]; return sum; };

/** From 0, nothing in common, to 1. */
export function likeness(a: Item, b: Item): number {
  if (a.thing.category !== b.thing.category) return 0;
  const same = a.thing.label === b.thing.label, thing = a.thing.category === "other";
  if (thing && !same && overlap(a.thing.box, b.thing.box) < PLACE) return 0;
  const colours = times(a.look.colours, b.look.colours), pattern = Math.max(0, times(a.look.pattern, b.look.pattern), times(a.look.pattern, b.look.mirrored));
  const look = 0.65 * colours + 0.2 * pattern + 0.15 * Math.exp(-Math.abs(a.look.shape - b.look.shape));
  return thing && same && overlap(a.thing.box, b.thing.box) >= PLACE ? 1 : look; // a piece of furniture, also when the light is another one
}

/** Some of a group, from all over it. */
const some = (group: Item[]) => group.length <= COMPARED ? group : Array.from({ length: COMPARED }, (_, i) => group[Math.floor((i * group.length) / COMPARED)]);
function between(a: Item[], b: Item[]): number {
  const x = some(a), y = some(b);
  return x.reduce((sum, p) => sum + y.reduce((s, q) => s + likeness(p, q), 0), 0) / (x.length * y.length);
}

/** Groups of things that are at least so much alike, the largest first. */
export function groupsOf(items: Item[], least: number): Item[][] {
  const groups: Item[][] = [];
  for (const item of [...items].sort((a, b) => b.thing.confidence - a.thing.confidence)) { // what was seen clearly starts the groups
    let best: Item[] | null = null, most = least;
    for (const g of groups) { const n = between(g, [item]); if (n >= most) { best = g; most = n; } }
    if (best) best.push(item); else groups.push([item]);
  }
  for (let i = 0; i < groups.length; i++) { // some began as two
    for (let j = groups.length - 1; j > i; j--) if (between(groups[i], groups[j]) >= least) groups[i].push(...groups.splice(j, 1)[0]);
  }
  return groups.map((g) => g.sort((a, b) => b.photo.ts - a.photo.ts)).sort((a, b) => b.length - a.length);
}
