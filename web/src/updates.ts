// What the Overview says about the whole system: what needs attention, and the latest updates.
// Plain functions of the gateway's answers, so the page itself only draws.
import type {
  AlarmLights, Device, MicEvent, MotionAlert, NetEvent, NetSummary, Outage, PmAlarm, RequestLog, SensorAlert, Severity,
} from "./api";
import type { IconName } from "./Icon";
import type { Tab } from "./App";
import { describe, isAlert } from "./Microphones";
import { duration } from "./hooks";

export type Level = "critical" | "high" | "medium";
export type Issue = { id: string; level: Level; text: string; tab: Tab; device?: string };
export type Update = {
  id: string; ts: number; icon: IconName; title: string; detail?: string; level?: Level | "good"; tab: Tab; device?: string;
  thumb?: string;
};

const METRIC = { pm25: "PM2.5", pm10: "PM10" };
/** The programs whose failure matters: "<device> has a problem with ..." */
const AGENTS: Record<string, { what: string; tab: Tab }> = {
  air: { what: "its air sensor", tab: "Air" }, camera: { what: "its camera", tab: "Camera" },
  net: { what: "watching the network", tab: "Network" }, alerts: { what: "sending alerts", tab: "Devices" },
  microphones: { what: "its microphones", tab: "Microphones" },
};
const HOT = 80, DISK_LOW = 10;

const minutes = (from: number, to: number) => duration(Math.max(1, (to - from) / 60));
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function healthIssues({ name, health: h }: Device): string[] {
  if (!h) return [];
  const list: string[] = [];
  if (h.temperature != null && h.temperature >= HOT) list.push(`${name} is too hot: ${h.temperature} °C`);
  if (h.undervoltage) list.push(`The power supply of ${name} is too weak`);
  if (h.disk_free_percent != null && h.disk_free_percent < DISK_LOW) list.push(`The disk of ${name} is almost full: ${h.disk_free_percent}% free`);
  return list;
}

export function findIssues(now: number, src: {
  devices: Device[]; networks: NetSummary[]; alarms: PmAlarm[]; sensor: SensorAlert[]; lights: AlarmLights | null;
}): Issue[] {
  const issues: Issue[] = [];
  const add = (id: string, level: Level, text: string, tab: Tab, device?: string) => issues.push({ id, level, text, tab, device });

  // The sentinels have to be on all the time; the voice assistant may be switched off.
  const sentinels = src.devices.filter((d) => d.kind === "sentinel" && !d.retired);
  for (const d of sentinels) {
    if (d.ts && !d.online) add(`offline-${d.name}`, "critical", `${d.name} is offline: nothing from it for ${minutes(d.ts, now)}`, "Devices", d.name);
  }
  if (sentinels.length && !sentinels.some((d) => d.ts)) {
    add("never", "medium", `No report from a Pi called "${sentinels[0].name}"`, "Devices", sentinels[0].name);
  }
  for (const d of src.devices) {
    if (!d.online) continue; // its last words about itself are old news
    for (const a of d.agents) {
      const known = AGENTS[a.agent];
      if (a.state === "error" && known) add(`agent-${d.name}-${a.agent}`, "high", `${d.name} has a problem with ${known.what}`, known.tab, d.name);
    }
    healthIssues(d).forEach((text, i) => add(`health-${d.name}-${i}`, "medium", text, "Devices", d.name));
  }
  if (src.lights?.alarm) add("lights", "critical", "The alarm lights are flashing", "Camera");
  for (const a of src.alarms) {
    if (a.active) add(a.id, "high", `${METRIC[a.metric]} is above your limit: ${a.value} µg/m³, limit ${a.threshold}`, "Air");
  }
  for (const a of src.sensor) if (a.active) add(a.id, "high", `Air sensor: ${a.label}`, "Camera");
  for (const n of src.networks) {
    const risky = n.devices.filter((d) => d.worst === "critical" || d.worst === "high");
    if (risky.length) {
      add(`net-${n.network.id}`, risky.some((d) => d.worst === "critical") ? "critical" : "high",
        `${risky.length} device${risky.length === 1 ? "" : "s"} at high risk on ${n.network.name || n.network.cidr}`, "Network");
    }
  }
  const order: Level[] = ["critical", "high", "medium"];
  return issues.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
}

const EVENT_LEVEL: Partial<Record<Severity, Level>> = { critical: "critical", high: "high", medium: "medium" };

/** Everything that happened, newest first. Movements in a row are one line, or they hide the rest.
 * `sentinel`: the Pi that the outages are of. */
export function latestUpdates(src: {
  motions: MotionAlert[]; alarms: PmAlarm[]; sensor: SensorAlert[]; outages: Outage[]; events: NetEvent[]; requests: RequestLog[];
  sentinel?: string; mics?: { device: string; events: MicEvent[] };
}, limit: number): Update[] {
  const items: (Update & { movement?: MotionAlert })[] = [];
  for (const m of src.motions) items.push({ id: m.id, ts: m.ts, icon: "camera", title: "Movement", tab: "Camera", thumb: m.thumb_url, movement: m });
  for (const a of src.alarms) {
    const limitText = `${METRIC[a.metric]} above ${a.threshold} µg/m³`;
    items.push({ id: `${a.id}-start`, ts: a.start, icon: "air", title: "Air alarm", detail: `${limitText}, peak ${a.peak}`, level: "high", tab: "Air" });
    if (a.end) items.push({ id: `${a.id}-end`, ts: a.end, icon: "air", title: "Air alarm over", detail: `${limitText} for ${minutes(a.start, a.end)}`, level: "good", tab: "Air" });
  }
  for (const a of src.sensor) {
    items.push({ id: `${a.id}-start`, ts: a.start, icon: "air", title: "Air sensor problem", detail: upper(a.label), level: "high", tab: "Camera" });
    if (a.end) items.push({ id: `${a.id}-end`, ts: a.end, icon: "air", title: "Air sensor works again", detail: `After ${minutes(a.start, a.end)}`, level: "good", tab: "Camera" });
  }
  const pi = { icon: "pi", tab: "Devices", device: src.sentinel } as const;
  for (const o of src.outages) {
    items.push({ ...pi, id: `${o.id}-start`, ts: o.start, title: "Pi offline", detail: src.sentinel, level: "critical" });
    if (o.end) items.push({ ...pi, id: `${o.id}-end`, ts: o.end, title: "Pi back online", detail: `After ${minutes(o.start, o.end)}`, level: "good" });
  }
  src.events.forEach((e, i) => {
    if (e.severity !== "info") items.push({ id: `event-${e.ts}-${i}`, ts: e.ts, icon: "network", title: "Network", detail: e.message, level: EVENT_LEVEL[e.severity], tab: "Network" });
  });
  for (const r of src.requests) {
    items.push({ id: `request-${r.id}`, ts: new Date(r.at).getTime() / 1000, icon: "ask", title: r.error ? "Question failed" : "Question",
      detail: r.question || "(nothing heard)", level: r.error ? "high" : undefined, tab: "Activity" });
  }
  src.mics?.events.filter(isAlert).forEach((e, i) => {
    const { title, detail } = describe(e);
    items.push({ id: `mic-${e.t}-${i}`, ts: e.t, icon: "microphone", title, detail: detail ?? undefined, level: "high", tab: "Microphones", device: src.mics?.device });
  });
  items.sort((a, b) => b.ts - a.ts);

  const shown: Update[] = [];
  for (let i = 0; i < items.length && shown.length < limit;) {
    const first = items[i];
    let next = i + 1;
    if (first.movement) while (next < items.length && items[next].movement) next++;
    const count = next - i;
    const { movement, ...update } = first;
    if (movement) {
      const clock = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      if (count > 1) {
        const oldest = items[next - 1].ts;
        const sameDay = new Date(oldest * 1000).toDateString() === new Date(first.ts * 1000).toDateString();
        update.title = `${count} movements`;
        update.detail = sameDay ? `${clock(oldest)} to ${clock(first.ts)}` : `in ${minutes(oldest, first.ts)}`;
      } else if (movement.score != null) update.detail = `${movement.score}% of the picture moved`;
    }
    shown.push(update);
    i = next;
  }
  return shown;
}
