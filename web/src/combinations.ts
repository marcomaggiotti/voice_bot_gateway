// Tasks for the cameras, and what they mean together (app/tools/combinations.py): the choices, in words, and ideas to start from.

/** What a camera can be asked. The names are stored, and the cameras know them (sentinel_sensor_gear, recognise.py and watch.py): do not rename them. */
const LIVING = { person: "Person", animal: "Cat or dog", cat: "Cat", dog: "Dog", bird: "Bird" };
const THINGS = {
  car: "Car", bicycle: "Bicycle", motorcycle: "Motorcycle", backpack: "Backpack", handbag: "Handbag", suitcase: "Suitcase", umbrella: "Umbrella",
  bottle: "Bottle", cup: "Cup", laptop: "Laptop", phone: "Mobile phone", book: "Book", chair: "Chair", sofa: "Sofa", bed: "Bed", tv: "TV", plant: "Plant",
};
const STATES = { dark: "Night or day", movement: "Movement", blocked: "The view itself" };
export type See = keyof typeof LIVING | keyof typeof THINGS | keyof typeof STATES;
export const GROUPS: [string, Partial<Record<See, string>>][] = [["Living", LIVING], ["The picture", STATES], ["Things", THINGS]];
const NAMES: Record<See, string> = { ...LIVING, ...THINGS, ...STATES };
/** Of what has no number and no place: what yes and no are called. */
const YES_NO: Partial<Record<See, [string, string]>> = {
  dark: ["It is dark", "It is light"], movement: ["Something moves", "Nothing moves"], blocked: ["The view is blocked", "The view is free"],
};
export const isState = (see: See) => see in STATES;
export const yesNo = (see: See): [string, string] => YES_NO[see] ?? ["Is there", "Is not there"];

export type Condition = { device: string; see: See; absent: boolean; count: number; area: number[]; seconds: number };
export type Combination = {
  id: string; name: string; on: boolean; how: "all" | "any" | "order"; conditions: Condition[]; within: number;
  start: string | null; end: string | null; zone: string; pause: number; telegram: boolean; lights: boolean;
};
/** `holds`: whether each task is so now; null: not known. */
export type Shown = Combination & { fired: number | null; true: boolean; holds: (boolean | null)[] };
export type CombinationPage = {
  version: number; most: number; telegram: boolean; items: Shown[]; cameras: Record<string, { at: number; silent: boolean; error: string | null }>;
};
export const HOW = { all: "All at the same time", any: "One of them is enough", order: "One after the other" } as const;

const units: [number, string][] = [[86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
export function long(seconds: number): string {
  const [size, unit] = units.find(([s]) => seconds % s === 0 && seconds >= s) ?? units[3];
  return `${seconds / size} ${unit}${seconds === size ? "" : "s"}`;
}

/** "No person for 30 minutes" */
export function taskText(c: Condition): string {
  const name = NAMES[c.see], what = isState(c.see) ? yesNo(c.see)[c.absent ? 1 : 0]
    : `${c.absent ? `No ${name.replace(/^[A-Z](?=[a-z])/, (l) => l.toLowerCase())}` : name}${c.count > 1 ? `, ${c.count} or more` : ""}`;
  return `${what}${c.area.length ? " in a part of the picture" : ""}${c.seconds ? ` for ${long(c.seconds)}` : ""}`;
}

export const newTask = (device: string, more: Partial<Condition> = {}): Condition => ({ device, see: "person", absent: false, count: 1, area: [], seconds: 0, ...more });

type Idea = { name: string; about: string; two?: boolean; make: (a: string, b: string, all: string[]) => Partial<Combination> & { conditions: Condition[] } };
const night = { see: "dark" } as const, nobody = { see: "person", absent: true } as const;

/** What is in use in home security, pet and care systems, with the values usual there. All of it can be changed. */
export const IDEAS: Idea[] = [
  { name: "A cat at night", about: "One camera tells whether it is dark, the other looks for the cat.", two: true,
    make: (a, b) => ({ conditions: [newTask(a, night), newTask(b, { see: "cat" })] }) },
  { name: "Somebody there at night", about: "A person while it is dark. The classic of every alarm system.",
    make: (a, b) => ({ conditions: [newTask(a, night), newTask(b)], lights: true }) },
  { name: "From one room to the next", about: "A person at the first camera, then at the second within 2 minutes: shows the way, and ignores who only passes by.", two: true,
    make: (a, b) => ({ how: "order", within: 120, conditions: [newTask(a), newTask(b)] }) },
  { name: "Pet where it should not be", about: "A cat or dog stays 10 seconds in a part of the picture, such as the table. Choose the part.",
    make: (a) => ({ conditions: [newTask(a, { see: "animal", area: [3, 4, 5], seconds: 10 })] }) },
  { name: "Pet alone", about: "A cat or dog is there, and nobody for 30 minutes.",
    make: (a, b) => ({ conditions: [newTask(a, { see: "animal" }), newTask(b, { ...nobody, seconds: 1800 })], pause: 6 * 3600 }) },
  { name: "Bag left behind", about: "A backpack is there for 5 minutes, and nobody with it for 2 minutes. Known from stations and airports.",
    make: (a) => ({ conditions: [newTask(a, { see: "backpack", seconds: 300 }), newTask(a, { ...nobody, seconds: 120 })], pause: 3600 }) },
  { name: "Light left on", about: "It is light, and nobody was there for 30 minutes. Set the hours, as daylight counts too.",
    make: (a, b) => ({ conditions: [newTask(a, { see: "dark", absent: true }), newTask(b, { ...nobody, seconds: 1800 })], start: "22:00", end: "06:00", pause: 3 * 3600 }) },
  { name: "Somebody stays", about: "A person for a whole minute, not only passing by: at a door, for example.",
    make: (a) => ({ conditions: [newTask(a, { seconds: 60 })] }) },
  { name: "Nobody seen for long", about: "No person at any camera for 12 hours. For somebody who lives alone.",
    make: (_a, _b, all) => ({ conditions: all.slice(0, 4).map((d) => newTask(d, { ...nobody, seconds: 12 * 3600 })), pause: 12 * 3600 }) },
  { name: "Camera covered", about: "The view of one of the cameras is blocked for 30 seconds: something hangs or stands in front of it.",
    make: (_a, _b, all) => ({ how: "any", conditions: all.slice(0, 4).map((d) => newTask(d, { see: "blocked", seconds: 30 })), pause: 3600 }) },
  { name: "Several people", about: "Three or more persons at once.",
    make: (a) => ({ conditions: [newTask(a, { count: 3 })], pause: 3600 }) },
  { name: "Car has arrived", about: "A car stands there for a minute, then a person comes within 3 minutes.",
    make: (a, b) => ({ how: "order", within: 180, conditions: [newTask(a, { see: "car", seconds: 60 }), newTask(b)] }) },
];

export function newCombination(cameras: string[], idea?: Idea): Combination {
  const [a, b = a] = cameras;
  return {
    id: Math.random().toString(36).slice(2, 10).padEnd(6, "0"), name: idea?.name ?? "", on: true, how: "all", within: 120, start: null, end: null,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", pause: 600, telegram: true, lights: false,
    ...(idea?.make(a, b, cameras) ?? { conditions: [newTask(a), newTask(b, night)] }),
  };
}
