// What the Overview says about the whole system: what needs attention, and the latest updates.
// Plain functions of the gateway's answers, so the page itself only draws.
import type {
  AlarmLights, MotionAlert, NetEvent, Outage, PiHealth, PmAlarm, RequestLog, SensorAlert, Sentinel, SentinelSettings, Severity,
} from "./api";
import type { IconName } from "./Icon";
import type { Tab } from "./App";
import { duration } from "./hooks";

export type Level = "critical" | "high" | "medium";
export type Issue = { id: string; level: Level; text: string; tab: Tab };
export type Update = {
  id: string; ts: number; icon: IconName; title: string; detail?: string; level?: Level | "good"; tab: Tab; thumb?: string;
};

const METRIC = { pm25: "PM2.5", pm10: "PM10" };
const AGENTS: Record<string, { name: string; tab: Tab }> = {
  air: { name: "air sensor", tab: "Air" }, camera: { name: "camera", tab: "Camera" },
  net: { name: "network", tab: "Network" }, alerts: { name: "alerts", tab: "Devices" },
};
const HOT = 80, DISK_LOW = 10;

const minutes = (from: number, to: number) => duration(Math.max(1, (to - from) / 60));
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function piIssues(h: PiHealth | undefined): string[] {
  if (!h) return [];
  const list: string[] = [];
  if (h.temperature != null && h.temperature >= HOT) list.push(`The Pi is too hot: ${h.temperature} °C`);
  if (h.undervoltage) list.push("The Pi's power supply is too weak");
  if (h.disk_free_percent != null && h.disk_free_percent < DISK_LOW) list.push(`The Pi's disk is almost full: ${h.disk_free_percent}% free`);
  return list;
}

export function findIssues(now: number, src: {
  settings: SentinelSettings | null; sentinel: Sentinel | null; alarms: PmAlarm[]; sensor: SensorAlert[];
  lights: AlarmLights | null;
}): Issue[] {
  const issues: Issue[] = [];
  const add = (id: string, level: Level, text: string, tab: Tab) => issues.push({ id, level, text, tab });
  const { settings, sentinel } = src;

  const offline = settings != null && settings.status_ts != null && !settings.online;
  if (offline) add("offline", "critical", `The Pi is offline: nothing from it for ${minutes(settings.status_ts!, now)}`, "Devices");
  if (settings && settings.status_ts == null) add("never", "medium", `No report from a Pi called "${settings.device_id}"`, "Devices");
  if (src.lights?.alarm) add("lights", "critical", "The alarm lights are flashing", "Camera");
  for (const a of src.alarms) {
    if (a.active) add(a.id, "high", `${METRIC[a.metric]} is above your limit: ${a.value} µg/m³, limit ${a.threshold}`, "Air");
  }
  for (const a of src.sensor) if (a.active) add(a.id, "high", `Air sensor: ${a.label}`, "Camera");
  if (!offline) {
    // An offline Pi's last words about itself are old news.
    for (const a of sentinel?.status?.agents ?? []) {
      const known = AGENTS[a.agent];
      if (a.state === "error" && known) add(`agent-${a.agent}`, "high", `The Pi's ${known.name} program has an error`, known.tab);
    }
    piIssues(sentinel?.status?.health).forEach((text, i) => add(`health-${i}`, "medium", text, "Devices"));
  }
  for (const n of sentinel?.networks ?? []) {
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

/** Everything that happened, newest first. Movements in a row are one line, or they hide the rest. */
export function latestUpdates(src: {
  motions: MotionAlert[]; alarms: PmAlarm[]; sensor: SensorAlert[]; outages: Outage[]; events: NetEvent[]; requests: RequestLog[];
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
  for (const o of src.outages) {
    items.push({ id: `${o.id}-start`, ts: o.start, icon: "pi", title: "Pi offline", level: "critical", tab: "Devices" });
    if (o.end) items.push({ id: `${o.id}-end`, ts: o.end, icon: "pi", title: "Pi back online", detail: `After ${minutes(o.start, o.end)}`, level: "good", tab: "Devices" });
  }
  src.events.forEach((e, i) => {
    if (e.severity !== "info") items.push({ id: `event-${e.ts}-${i}`, ts: e.ts, icon: "network", title: "Network", detail: e.message, level: EVENT_LEVEL[e.severity], tab: "Network" });
  });
  for (const r of src.requests) {
    items.push({ id: `request-${r.id}`, ts: new Date(r.at).getTime() / 1000, icon: "ask", title: r.error ? "Question failed" : "Question",
      detail: r.question || "(nothing heard)", level: r.error ? "high" : undefined, tab: "Activity" });
  }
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
