// The Overview's latest updates: what happened last, from all features.
// Plain functions of the gateway's answers, so the page itself only draws.
import type {
  MicEvent, MotionAlert, NetEvent, Outage, PmAlarm, RequestLog, SensorAlert, Severity,
} from "./api";
import type { IconName } from "./Icon";
import type { Tab } from "./App";
import { describe, isAlert } from "./Microphones";
import { Level, METRIC, minutes } from "./checks";
import { partsText } from "./sensors";

export type Update = {
  id: string; ts: number; icon: IconName; title: string; detail?: string; level?: Level | "good"; tab: Tab; device?: string;
  thumb?: string; photo?: string; // its alert id: the update then leads to it in the gallery
};

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const EVENT_LEVEL: Partial<Record<Severity, Level>> = { critical: "critical", high: "high", medium: "medium" };

/** Everything that happened, newest first. Movements in a row are one line, or they hide the rest. */
export function latestUpdates(src: {
  motions: MotionAlert[]; alarms: PmAlarm[]; sensor: SensorAlert[]; outages: Outage[]; events: NetEvent[]; requests: RequestLog[];
  mics?: { device: string; events: MicEvent[] }; camera?: string;
}, limit: number): Update[] {
  const items: (Update & { movement?: MotionAlert })[] = [];
  for (const m of src.motions) items.push({ id: m.id, ts: m.ts, icon: "camera", title: "Movement", tab: "Camera", device: src.camera, thumb: m.thumb_url, photo: m.thumb_url && m.alert_id, movement: m });
  for (const a of src.alarms) {
    const limitText = `${METRIC[a.metric]} above ${a.threshold} µg/m³`;
    items.push({ id: `${a.id}-start`, ts: a.start, icon: "air", title: "Air alarm", detail: `${limitText}, peak ${a.peak}`, level: "high", tab: "Air" });
    if (a.end) items.push({ id: `${a.id}-end`, ts: a.end, icon: "air", title: "Air alarm over", detail: `${limitText} for ${minutes(a.start, a.end)}`, level: "good", tab: "Air" });
  }
  for (const a of src.sensor) {
    items.push({ id: `${a.id}-start`, ts: a.start, icon: "air", title: "Air sensor problem", detail: upper(a.label), level: "high", tab: "Air" });
    if (a.end) items.push({ id: `${a.id}-end`, ts: a.end, icon: "air", title: "Air sensor works again", detail: `After ${minutes(a.start, a.end)}`, level: "good", tab: "Air" });
  }
  for (const o of src.outages) {
    const pi = { icon: "pi", tab: "Devices", device: o.deviceId } as const;
    const what = o.parts ? `${partsText(o.parts)} of ${o.deviceId}` : o.deviceId;
    items.push({ ...pi, id: `${o.id}-start`, ts: o.start, title: o.parts ? "Not working" : "Device offline", detail: what, level: o.parts ? "high" : "critical" });
    if (o.end) items.push({ ...pi, id: `${o.id}-end`, ts: o.end, title: o.parts ? "Works again" : "Back online", detail: `${what}, after ${minutes(o.start, o.end)}`, level: "good" });
  }
  src.events.forEach((e, i) => {
    if (e.severity !== "info") items.push({ id: `event-${e.ts}-${i}`, ts: e.ts, icon: "network", title: e.source?.device ? `Network: ${e.source.device.name}` : "Network", detail: e.message, level: EVENT_LEVEL[e.severity], tab: "Network" });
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
