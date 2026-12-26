// What the Overview checks, and what of it needs attention. One list for both, so the headline and
// the list under it cannot disagree. Plain functions of the gateway's answers; null = no answer.
import type { AlarmLights, Device, NetSummary, PiAgent, PmAlarm, SensorAlert, SentinelSettings } from "./api";
import type { Tab } from "./App";
import { duration, when } from "./hooks";

export type Level = "critical" | "high" | "medium";
export type Issue = { id: string; level: Level; text: string; tab: Tab; device?: string };
/** `off`: not set up or switched off, which may be on purpose. `unknown`: it could not be checked. */
export type Check = {
  id: string; group: string; name: string; state: Level | "good" | "off" | "unknown"; detail: string; tab: Tab; device?: string;
  issues: Issue[];
};
export type Option = { name: string; value: string; tab: Tab; device?: string };

export const METRIC = { pm25: "PM2.5", pm10: "PM10" };
const ORDER: Level[] = ["critical", "high", "medium"];
/** The programs whose failure matters: "<device> has a problem with ..." The air sensor has its own checks. */
const PROGRAMS: Record<string, { name: string; what: string; tab: Tab }> = {
  camera: { name: "Camera", what: "its camera", tab: "Camera" },
  net: { name: "Network monitor", what: "watching the network", tab: "Network" },
  alerts: { name: "Sending alerts", what: "sending alerts", tab: "Devices" },
  microphones: { name: "Microphones", what: "its microphones", tab: "Microphones" },
};
const HOT = 80, DISK_LOW = 10, WIFI_WEAK = -75;
const NO_ANSWER = "No answer from the gateway yet";

export const minutes = (from: number, to: number) => duration(Math.max(1, (to - from) / 60));
const seconds = (iso: unknown) => (typeof iso === "string" ? new Date(iso).getTime() / 1000 || null : null);

export function healthIssues({ name, health: h }: Device): string[] {
  if (!h) return [];
  const list: string[] = [];
  if (h.temperature != null && h.temperature >= HOT) list.push(`${name} is too hot: ${h.temperature} °C`);
  if (h.undervoltage) list.push(`The power supply of ${name} is too weak`);
  if (h.disk_free_percent != null && h.disk_free_percent < DISK_LOW) list.push(`The disk of ${name} is almost full: ${h.disk_free_percent}% free`);
  return list;
}

/** When the air agent last delivered a reading, and whether that is too long ago. Both times are the
 * Pi's own clock. It also notices an agent that hangs or was stopped: it then says nothing itself. */
export function airReadings(d: Device): { last: number | null; late: boolean } {
  const agent = d.agents.find((a) => a.agent === "air");
  const last = seconds(agent?.last_upload);
  const since = last ?? seconds(agent?.updated); // none since the agent started
  const { publish_seconds = 60, working_period_min = 0 } = d.collection ?? {};
  const allowed = 300 + 2 * (publish_seconds + working_period_min * 60);
  return { last, late: since != null && d.ts != null && d.ts - since > allowed };
}

export type Source = {
  devices: Device[] | null; networks: NetSummary[] | null; lights: AlarmLights | null;
  /** The alarms and sensor alerts are those of `airDevice`; without one, of the gateway's default device. */
  airDevice?: string; alarms: PmAlarm[] | null; sensor: SensorAlert[] | null;
  /** Whether the gateway itself can send Telegram messages. */
  gatewayTelegram: boolean | null;
};

export function runChecks(now: number, src: Source): Check[] {
  const checks: Check[] = [];
  /** Adds a check: as bad as its worst issue, or else in the state given. */
  const add = (check: Omit<Check, "issues" | "state">, issues: Omit<Issue, "tab" | "device">[], state: Check["state"] = "good") => {
    const { tab, device } = check;
    const worst = ORDER.find((level) => issues.some((i) => i.level === level));
    checks.push({ ...check, state: worst ?? state, issues: issues.map((i) => ({ ...i, tab, device })) });
  };
  const devices = (src.devices ?? []).filter((d) => !d.retired);
  if (!src.devices) add({ id: "devices", group: "Raspberry Pis", name: "Raspberry Pis", detail: NO_ANSWER, tab: "Devices" }, [], "unknown");
  for (const d of devices) deviceChecks(d, now, src, add);
  if (!devices.some((d) => d.name === src.airDevice)) {
    // The list of devices is missing or incomplete; what the sensor's guard reported still counts.
    const issues = sensorIssues(src);
    if (issues.length) add({ id: "sensor", group: "Air sensor", name: "Sensor", detail: "It reported a problem", tab: "Camera" }, issues);
  }

  const active = src.alarms?.filter((a) => a.active) ?? [];
  if (active.length || !src.devices || devices.some((d) => d.agents.some((a) => a.agent === "air"))) {
    add({ id: "pm", group: "Home", name: "Air quality", tab: "Air",
          detail: !src.alarms ? NO_ANSWER : active.length ? "Above your limit" : "No alarm going on" },
      active.map((a) => ({ id: a.id, level: "high", text: `${METRIC[a.metric]} is above your limit: ${a.value} µg/m³, limit ${a.threshold}` })),
      src.alarms ? "good" : "unknown");
  }
  for (const n of src.networks ?? []) {
    const risky = n.devices.filter((d) => d.worst === "critical" || d.worst === "high");
    const name = n.network.name || n.network.cidr;
    add({ id: `net-${n.network.id}`, group: "Home", name: `Devices on ${name}`, tab: "Network",
          detail: `${n.devices.length} found, ${risky.length || "none"} at high risk` },
      risky.length ? [{ id: `net-${n.network.id}`, level: risky.some((d) => d.worst === "critical") ? "critical" : "high",
                        text: `${risky.length} device${risky.length === 1 ? "" : "s"} at high risk on ${name}` }] : []);
  }
  const strips = src.lights?.strips.filter((s) => !s.away).length;
  add({ id: "lights", group: "Home", name: "Alarm lights", tab: "Camera",
        detail: !src.lights ? NO_ANSWER : src.lights.alarm ? "Flashing" : strips ? "Connected, not flashing" : "No LED strip connected" },
    src.lights?.alarm ? [{ id: "lights", level: "critical", text: "The alarm lights are flashing" }] : [],
    !src.lights ? "unknown" : strips ? "good" : "off");
  add({ id: "telegram", group: "Home", name: "Message when a Pi goes offline", tab: "Camera",
        detail: src.gatewayTelegram == null ? NO_ANSWER : src.gatewayTelegram ? "Telegram is set up on the gateway" : "Not sent: Telegram is not set up on the gateway" },
    [], src.gatewayTelegram == null ? "unknown" : src.gatewayTelegram ? "good" : "off");
  return checks;
}

type Add = (check: Omit<Check, "issues" | "state">, issues: Omit<Issue, "tab" | "device">[], state?: Check["state"]) => void;

function deviceChecks(d: Device, now: number, src: Source, add: Add) {
  const at = { group: d.name, device: d.name };
  // The sentinels have to be on all the time; the voice assistant may be switched off.
  const sentinel = d.kind === "sentinel";
  if (!d.online) {
    const text = d.ts ? `${d.name} is offline: nothing from it for ${minutes(d.ts, now)}` : `No report from a Pi called "${d.name}"`;
    const alone = !src.devices!.some((o) => o.kind === "sentinel" && !o.retired && o.ts);
    add({ ...at, id: `online-${d.name}`, name: "Reporting", tab: "Devices", detail: d.ts ? `Last report ${when(d.ts)}` : "Never reported" },
      sentinel && d.ts ? [{ id: `offline-${d.name}`, level: "critical", text }]
        : sentinel && alone ? [{ id: "never", level: "medium", text }] : [], "off");
    if (d.name === src.airDevice) airChecks(d, src, add);
    if (d.ts) add({ ...at, id: `rest-${d.name}`, name: "Its sensors and programs", tab: "Devices", detail: "Not known while it is offline" }, [], "unknown");
    return; // its last words about itself are old news
  }
  add({ ...at, id: `online-${d.name}`, name: "Reporting", tab: "Devices", detail: d.ts ? `Last report ${when(d.ts)}` : "Its LED strip is connected" }, []);
  const facts = healthFacts(d);
  if (facts) {
    add({ ...at, id: `health-${d.name}`, name: "Power, heat and disk", tab: "Devices", detail: facts },
      healthIssues(d).map((text, i) => ({ id: `health-${d.name}-${i}`, level: "medium", text })));
  }
  airChecks(d, src, add);
  for (const a of d.agents) {
    const known = PROGRAMS[a.agent];
    if (known) add({ ...at, id: `agent-${d.name}-${a.agent}`, name: known.name, tab: known.tab, detail: programDetail(a) },
      a.state === "error" ? [{ id: `agent-${d.name}-${a.agent}`, level: "high", text: `${d.name} has a problem with ${known.what}` }] : [],
      a.state === "running" ? "good" : "off");
    if (a.agent === "alerts" && typeof a.telegram === "string") messageCheck(d, a.telegram, add);
  }
}

/** `telegram`: as the alert agent reports it, "ok", "on", "not set up" or "error: ...". Not being set up may be a choice. */
function messageCheck(d: Device, telegram: string, add: Add) {
  const failed = telegram.startsWith("error"), off = telegram === "not set up";
  add({ id: `telegram-${d.name}`, group: d.name, device: d.name, name: "Telegram messages", tab: "Devices",
        detail: failed ? telegram.replace(/^error: */, "Not arriving: ") : off ? "Not sent: Telegram is not set up on this Pi" : "Movement, air and sensor alerts are sent" },
    failed ? [{ id: `telegram-${d.name}`, level: "medium", text: `Telegram messages from ${d.name} do not arrive` }] : [], off ? "off" : "good");
}

const sensorIssues = (src: Source): Omit<Issue, "tab" | "device">[] =>
  (src.sensor ?? []).filter((a) => a.active).map((a) => ({ id: a.id, level: "high", text: `Air sensor: ${a.label}` }));

/** The sensor itself, and whether its readings arrive. One fault is one issue: the first that explains it. */
function airChecks(d: Device, src: Source, add: Add) {
  const at = { group: d.name, device: d.name };
  const agent = d.agents.find((a) => a.agent === "air");
  const problem = d.online && agent?.sensor_problem ? String(agent.sensor_problem) : null;
  let issues = d.name === src.airDevice ? sensorIssues(src) : [];
  if (!issues.length && problem) issues = [{ id: `sensor-${d.name}`, level: "high", text: `Air sensor of ${d.name}: ${problem}` }];
  if (!issues.length && d.online && agent?.state === "error") {
    issues = [{ id: `agent-${d.name}-air`, level: "high", text: `${d.name} has a problem with its air sensor` }];
  }
  if (issues.length || (agent && d.online)) {
    // What the guard reports is listed on the Camera page, an agent's error on the Air page.
    const tab: Tab = issues.length && !issues[0].id.startsWith("agent-") ? "Camera" : "Air";
    add({ ...at, id: `air-${d.name}`, name: "Air sensor", tab, detail: problem ?? (agent?.state === "error" ? programDetail(agent) : issues.length ? "It reported a problem" : "Connected, no problem reported") }, issues);
  }
  if (!agent || !d.online) return;
  const { last, late } = airReadings(d);
  add({ ...at, id: `readings-${d.name}`, name: "Air readings", tab: "Air",
        detail: `${last ? `Last one stored ${when(last)}` : "None since its program started"}${late && issues.length ? ", because of the sensor problem" : ""}` },
    late && !issues.length ? [{ id: `late-${d.name}`, level: "high",
      text: last ? `No air readings from ${d.name} for ${minutes(last, d.ts!)}` : `No air readings from ${d.name} since its program started` }] : [],
    late ? "high" : "good");
}

function programDetail(a: PiAgent): string {
  return a.state === "error" ? `Failed: ${a.last_error || "no reason given"}` : a.state === "running" ? "Running" : `Not running (${a.state})`;
}

function healthFacts({ health: h }: Device): string {
  if (!h) return "";
  return [
    h.undervoltage != null && (h.undervoltage ? "power too weak" : "power fine"),
    h.temperature != null && `${h.temperature} °C`,
    h.disk_free_percent != null && `${h.disk_free_percent}% disk free`,
    h.wifi_dbm != null && `Wi-Fi ${h.wifi_dbm < WIFI_WEAK ? "weak" : "good"}`,
    h.boot != null && `on for ${duration((Date.now() / 1000 - h.boot) / 60)}`,
  ].filter(Boolean).join(" · ").replace(/^p/, "P");
}

export function issuesOf(checks: Check[]): Issue[] {
  return checks.flatMap((c) => c.issues).sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
}

/** The settings that decide what is recorded and reported, as they are on the Pi. */
export function optionsOf(view: SentinelSettings | null, air: Device | undefined, camera: string | undefined): Option[] {
  const list: Option[] = [];
  const s = view?.settings;
  const add = (name: string, value: string | null | undefined, tab: Tab, device?: string) => { if (value) list.push({ name, value, tab, device }); };
  if (s) {
    const every = s.motion_every_minutes;
    add("Movement alerts", s.armed == null ? null : s.armed ? `On${every ? `, at most one every ${every} min` : ""}` : "Off", "Camera", camera);
    add("Movement needed", s.motion_min_percent != null ? `${s.motion_min_percent}% of the picture` : s.motion_sensitivity && `Sensitivity ${s.motion_sensitivity}`, "Camera", camera);
    add("Lights flash on a movement", s.lights_on_motion == null ? null : !s.lights_on_motion ? "Off" : s.lights_only_at_night ? "Only at night" : "On", "Camera", camera);
    add("Camera mode", s.camera_mode && s.camera_mode.replace(/^./, (c) => c.toUpperCase()), "Camera", camera);
  }
  const limits = air?.settings;
  if (limits) add("Air alarm", `PM2.5 ${limits.pm25_alarm ?? "off"} · PM10 ${limits.pm10_alarm ?? "off"}${limits.pm25_alarm != null || limits.pm10_alarm != null ? " µg/m³" : ""}`, "Air", air?.name);
  if (air?.collection) {
    const { publish_seconds: every, working_period_min: period } = air.collection;
    add("Air reading stored", `Every ${every < 60 ? `${every} s` : duration(every / 60)}${period ? `, sensor wakes every ${period} min` : ""}`, "Air", air.name);
  }
  return list;
}
