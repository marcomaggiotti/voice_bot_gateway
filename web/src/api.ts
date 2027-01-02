// Thin client for the gateway's admin API. The key lives in sessionStorage,
// so it is asked for again whenever the browser tab is closed.
import type { FeatureName, Sensor, Software } from "./sensors";

export type ToolCall = { name: string; arguments: Record<string, unknown>; result: string; error: string | null; ms: number };
export type RequestLog = {
  id: number; at: string; endpoint: string; session_id: string; question: string;
  agent: string | null; answer: string; error: string | null; status: number;
  tools: ToolCall[]; web_searches: string[]; timings_ms: Record<string, number>;
  tokens: { input: number; output: number };
};
export type Stats = {
  since: string; requests: number; errors: number; by_agent: Record<string, number>;
  by_endpoint: Record<string, number>; tools: Record<string, number>;
  latency_ms: { median: number; p90: number }; tokens: { input: number; output: number };
};
export type Settings = {
  home_stop: string; home_location: string; transit_area: string; disruption_feed: boolean;
  models: { router: string; agent: string; stt: string; tts: string | null };
  qdrant_manager_url: string; collections: { cooking: string; general: string }; timezone: string;
};
export type Overview = { stats: Stats; settings: Settings; agents: { name: string; description: string }[] };
export type Departure = { line: string; kind: string; to: string; planned: string | null; in_minutes: number | null; delay_min: number; platform: string | null };
export type Alert = { summary: string; details: string; cause: string | null; effect: string | null };
export type TransitBoard = {
  board: { station: string; departures: Departure[]; note?: string; error?: string };
  disruptions: { alerts: Alert[]; count?: number; error?: string };
};
export type Knowledge = {
  url: string; reachable: boolean; error?: string; collections?: string[];
  summaries?: { name: string; points_count: number | null }[];
};

// ---- Raspberry Pi sentinel (air quality, agents, network) ----
export type Severity = "info" | "low" | "medium" | "high" | "critical";
export type AirPoint = { ts: number; pm25: number; pm10: number; pm25_max: number; pm10_max: number };
/** GET /v1/admin/air/table: one row of the readings, `n` of them (app/tools/air_table.py). */
export type AirRow = { ts: number; n: number } & Record<"pm25" | "pm10", { mean: number; min: number; max: number; median: number; p95: number; sd: number | null }>;
export type AirStat = { avg: number; max: number } | null;
export type Metric = "pm25" | "pm10";
export type AirReading = { ts: number; pm25: number; pm10: number; pm25_max?: number; pm10_max?: number };
export type AirFilter = {
  metric: Metric; min: number | null; max: number | null; count: number; minutes: number; share: number;
  rows: AirReading[]; truncated: boolean;
};
export type Air = {
  device_id: string; hours: number; since: number; until: number; count: number;
  latest: { ts: number; pm25: number; pm10: number } | null;
  summary: { pm25: AirStat; pm10: AirStat }; points: AirPoint[]; filter?: AirFilter;
};
export type Finding = { severity: Severity; title: string; text: string; links?: string[] };
export type NetPort = { port: number; proto: string; service: string | null; product: string | null };
export type NetDevice = {
  ip: string | null; mac: string; vendor: string | null; hostname: string | null; label: string | null;
  first_seen: number | null; last_seen: number | null; ports: NetPort[] | null; last_portscan: number | null;
  findings: Finding[]; worst: Severity | null;
  device?: string | null; // the user's device that this is
};
export type NetSummary = {
  id: string; ts: number; counts: Record<Severity, number>; devices: NetDevice[];
  network: { id: string; name: string | null; cidr: string; gateway_ip: string; authorized_owner: string | null;
             authorized_at: number | null; last_discovery: number | null; last_portscan: number | null };
};
export type NetEvent = { network_id: string; ts: number; severity: Severity; kind: string; message: string; ip: string | null; mac: string | null; source?: NetSource | null };
/** Whose the addresses of a network alert are (app/tools/net_source.py). `device`: one of the user's own, recognised `by` its hardware or only by its IP
 * address. `address_of`: other hardware uses the address of that device. `network`: what the monitor knows. */
export type NetSource = {
  ip: string | null; mac: string | null; by: "hardware" | "address" | null; address_of: string | null;
  device: { name: string; model: string | null; hostname: string | null; online: boolean; ts: number; features: FeatureName[]; login: string | null; scans: boolean } | null;
  network: { label: string | null; hostname: string | null; vendor: string | null; first_seen: number | null; last_seen: number | null; ip: string | null; worst: Severity | null; ports: number[] } | null;
};
export type PiAgent = {
  agent: string; state: string; updated?: string; last_error?: string | null; detail?: string | null;
  hardware?: { model?: string; id?: string; address?: string; pixels?: [number, number]; photo?: [number, number]; port?: string; usb?: string; usb_name?: string };
  version?: ScriptVersion | null; // of its own scripts
  [key: string]: unknown;
};
/** The last change of a program, or of the scripts of a part of it, and when that was made. */
export type ScriptVersion = { commit: string; at: number };
/** A Raspberry Pi at the moment of its last report. What it cannot read is null; an older program sends less. */
export type PiHealth = {
  boot: number | null; temperature: number | null; undervoltage: boolean | null; disk_free_percent: number | null;
  wifi_dbm: number | null; memory_percent?: number | null; model?: string | null; hostname?: string | null; ip?: string | null;
  undervoltage_now?: boolean | null; slowed?: boolean | null; slowed_now?: boolean | null; cpu_percent?: number | null; cpu_mhz?: number | null;
  cpu_max_mhz?: number | null; cores?: number | null; load?: number[] | null; memory_mb?: number | null; swap_percent?: number | null;
  disk_gb?: number | null; disk_read_only?: boolean | null; written_gb?: number | null; clock_synced?: boolean | null;
  os?: string | null; kernel?: string | null; bits?: number | null; python?: string | null;
};
/** A device was silent or, with `parts`, on but those did not work (and why). */
export type Outage = {
  id: string; deviceId: string; start: number; end: number | null; active: boolean; parts?: Record<string, string> | null;
  cause: "restarted" | "connection" | null; home: "online" | "silent" | null; air?: boolean;
};
export type OutageList = { outages: Outage[]; telegram: boolean; offline_minutes: number };
export type Sentinel = {
  device_id: string;
  status: { ts: number; collection: { publish_seconds: number; working_period_min: number }; agents: PiAgent[]; health?: PiHealth } | null;
  networks: NetSummary[]; events: NetEvent[];
};

// ---- sentinel alerts: movement, PM alarms, settings sent to the Pi, live view ----
export type MotionAlert = {
  id: string; alert_id: string; ts: number; code?: string; time: string; local_time?: string; score?: number;
  mode?: "day" | "night"; duration?: number | null; recording?: boolean; clip?: boolean;
  thumb_url?: string; image_url?: string;
  clip_uploaded?: boolean; clip_deleted?: boolean;
  clip_url?: string | null; clip_download_url?: string | null; // straight to the media storage, for an hour or two
};
export type PmAlarm = {
  id: string; type?: "pm_alarm" | "pm_peak"; code?: string; alert_id: string; ts: number; metric: Metric; label?: string; threshold: number; start: number;
  end: number | null; active: boolean; peak: number; peak_ts?: number; value: number; readings: number;
  image?: boolean; photo_time?: string | null; photo_mode?: string | null; thumb_url?: string; image_url?: string;
};
/** A peak of the air chart, with the photos of that time: the best one first. */
export type AirPeak = { ts: number; start: number; end: number; metric: Metric; value: number; photos: HomeAlert[] };
export type SensorAlert = {
  id: string; alert_id: string; ts: number; problem: string; label: string; detail?: string; start: number;
  end: number | null; active: boolean; image?: boolean; photo_mode?: string | null; thumb_url?: string; image_url?: string;
};
/** Who or what moved, and whether the user should look at it (app/tools/checks.py). `verdict`: what the user said. */
export type MovementCheck = {
  alert_id: string; ts: number; who: "person" | "pet" | "nothing" | "unknown"; names: string[]; verdict: "intrusion" | "fine" | null; needed: boolean;
};
export type Checks = { last: (MovementCheck & { score?: number | null; mode?: "day" | "night" | null }) | null; open: string[] };
/** Tasks of the cameras that came true together; the photo shows their cameras side by side. */
export type CombinedAlert = {
  id: string; type: "combination_alert"; alert_id: string; ts: number; label: string; detail: string; devices: string[]; thumb_url?: string; image_url?: string;
};
export type AlertKind = "movement" | "combined" | "air" | "sensor" | "device" | "network";
/** An alert of any kind, from any device: GET /v1/admin/alerts. */
export type HomeAlert = {
  id: string; alert_id: string; device: string; kind: AlertKind; level: "info" | "medium" | "high" | "critical"; title: string; detail: string;
  code?: string; // the type of alert, for its name; the title is the kind in words
  ts: number; end: number | null; active: boolean; thumb_url?: string; image_url?: string;
  source?: NetSource | null; // of a network alert
};
/** A part of the details that can be missing without the others; `error` says why. Both null: there is nothing. */
export type Part<T> = { data: T | null; error: string | null };
/** Left, top, right, bottom, each a part (0 to 1) of the photo. */
export type Box = [number, number, number, number];
export type Point = [number, number];
export type Turn = 0 | 90 | 180 | 270;
export type Detection = { label: string; category: "person" | "pet" | "other"; confidence: number; box: Box; outline: Point[] };
/** What the detection program on the user's PC stored next to a photo. Boxes are parts of the photo turned clockwise by `rotate`. */
export type PhotoResult = {
  description: string; finding: string; reason: string; action: string; detections: Detection[]; processed: string | null;
  wish: { objects: string[]; instructions: string; closely: boolean }; detector: string; vision: string; rotate: Turn;
};
/** What the user says about a photo on the Tagging page (app/tools/photo_tags.py). A person is "person", "person-1"...: see people.ts. */
export type ThingKind = Detection["category"];
export type Thing = { name: string; kind: ThingKind; box: Box; outline: Point[]; drawn: boolean };
export type Tags = { things: Thing[]; behaviours: string[]; secure: boolean | null; note: string; rotate: Turn };
/** The same without the places, as the gallery shows it. */
export type TagsShown = Omit<Tags, "things" | "rotate"> & { things: Pick<Thing, "name" | "kind">[] };
/** What is added to the tags of a photo, without having seen them. `only_unsaid`: `secure` only where nothing is said yet. */
export type MoreTags = { things?: Omit<Thing, "outline" | "drawn">[]; rotate?: Turn; behaviours?: string[]; secure?: boolean; only_unsaid?: boolean };
/** Something that can happen in front of the cameras, and whether it is normal there. */
export type Behaviour = { name: string; secure: boolean };
export type NamedKind = ThingKind | "behaviour";
/** How often something is tagged, and at which hours of the day. `key` stands for it in an address. */
export type TaggedName = {
  what: NamedKind; name: string; key: string; examples: number; photos: number; hours: number[];
  rare: { hour: number; photos: { alert_id: string; ts: number; thumb_url: string }[] }[];
};
export type AllTags = {
  device_id: string; now: number; behaviours: Behaviour[]; version: number; tagged: number; secure: number; insecure: number; names: TaggedName[]; rotate: Turn | null;
};
/** One photo on that page: what the detection program found in it (null: not processed yet), and what the user said. */
export type PhotoToTag = { alert_id: string; found: Part<PhotoResult>; tags: Tags };
/** What the detection program found in the photos of a period. `name`: how the user calls it, if they said so. */
export type FoundThing = { label: string; category: ThingKind; confidence: number; box: Box; name: string | null; kind: ThingKind | null };
export type FoundPhoto = { alert_id: string; ts: number; rotate: Turn; thumb_url: string; things: FoundThing[] };
export type FoundThings = { pictures: number; processed: number; unreadable: number; photos: FoundPhoto[] };
type Dust = { ts: number; pm25: number | null; pm10: number | null };
export type AlertDetails = {
  alert: HomeAlert; metric: "pm25" | "pm10" | null; threshold: number | null; peak: number | null; peak_ts: number | null; score: number | null;
  mode: string | null; duration: number | null; clip_url: string | null; clip_download_url: string | null;
  photo: Part<PhotoResult>;
  air: Part<{ since: number; until: number; at: Dust | null; highest: Omit<Dust, "ts">; points: { ts: number; pm25: number; pm10: number }[] }>;
  room: Part<{ ts: number; temperature: number | null; humidity?: number | null; pressure?: number | null }>;
  weather: Part<{ ts: number; town: string; temperature: number | null; humidity: number | null; rain: number | null; wind: number | null;
                  pressure: number | null; pm25?: number | null; pm10?: number | null }>;
};
type ReportLevel = "good" | "medium" | "high" | "critical";
/** What the agent wrote. `stale`: something happened since. */
export type AlertReport = {
  headline: string; level: ReportLevel; summary: string; advice: string[]; at: number; stale: boolean; talk?: AgentMessage[];
  findings: { title: string; text: string; level: ReportLevel; alerts: HomeAlert[] }[];
};
export type DescribedPhoto = HomeAlert & { description: string };
/** GET /v1/admin/cat. `checked`: the movement photos that the detection program looked at for a cat; the others say nothing about it.
 * `perhaps`: only the description has the word. */
export type CatData = {
  start: number; end: number; device: string | null; total: number; photos: number; checked: number; looked: number; unreadable: number;
  days: { day: string; cat: number; checked: number; photos: number }[]; hours: { cat: number; checked: number }[];
  per_day: number | null; busiest_day: { day: string; cat: number } | null; rush_hours: number[]; seen: HomeAlert[]; perhaps: HomeAlert[];
  moments: { ts: number; device: string; alert_id: string; what: "cat" | "perhaps" | "none" | "unknown" }[]; // every movement, oldest first
};
/** POST /v1/admin/photos/summary. `looked`: how many of the pictures, the newest, it looked for a description of. */
export type PhotoSummary = {
  start: number; end: number; device: string | null; pictures: number; looked: number; unreadable: number; photos: DescribedPhoto[];
  summary: { headline: string; summary: string; moments: { title: string; text: string; photos: DescribedPhoto[] }[]; unusual: string[] } | null;
};
/** An agent of the home, as it is defined now. `needs`: sources that cannot be taken from it. */
export type AgentFields = { title: string; about: string; role: string; report: string; data: string[]; services: string[]; asks: string[] };
export type HomeAgent = AgentFields & { key: string; needs: string[]; original: boolean; changed: boolean };
export type AgentSource = { key: string; kind: "data" | "service"; title: string; about: string; where: string; tools: string[] };
export type AgentPage = { agents: HomeAgent[]; sources: AgentSource[]; always: string; stored: boolean; ready: boolean; added: string | null };

/** What one agent asked another, in the order in which they talked. */
export type AgentMessage = { from: string; to: string; question: string; answer: string | null; error: string | null };
export type AlertPage = {
  alerts: HomeAlert[]; total: number; active: number; counts: Record<AlertKind, number>; report: AlertReport | null; agent: boolean;
};
/** A picture that the camera took. Its tag says why: a movement, tasks of the cameras that came true together, an air alarm that began, or trouble with the air sensor. */
/** `tags`: only on the Tagging page; null: nothing said about it. */
export type Picture = ((MotionAlert & { tag: "movement" }) | (CombinedAlert & { tag: "combined" }) | (PmAlarm & { tag: "air" }) | (SensorAlert & { tag: "sensor" }))
  & { code?: string; tags?: TagsShown | null };
export type PictureTag = Picture["tag"];
export type PicturePage = { pictures: Picture[]; counts: Partial<Record<PictureTag, number>> };
export type Sensitivity = "low" | "medium" | "high";
export type CameraMode = "auto" | "day" | "night";
export type PiSettings = {
  armed: boolean; motion_sensitivity: Sensitivity; motion_min_percent: number | null; motion_every_minutes: number; lights_on_motion: boolean; lights_seconds: number;
  lights_only_at_night: boolean; pm25_alarm: number | null; pm10_alarm: number | null; pm_photo: number | null; camera_mode: CameraMode;
  publish_seconds: number; working_period_min: number;
};
export type SentinelSettings = {
  device_id: string; online: boolean; status_ts: number | null; settings: Partial<PiSettings>;
  pending: Partial<PiSettings> | null; pending_since: number | null;
  channels: {
    telegram?: boolean; gateway?: boolean; motion_detection?: boolean; clips?: boolean;
  };
  camera: PiAgent | null; live_until: number; live_frame: { seq: number; taken: number | null; received: number | null };
};

export const noReport = (deviceId: string) => `No report from a Pi called "${deviceId}". A Pi that is running shows up under `
  + "Devices, with the name set as SENTINEL_DEVICE_ID on it.";

// ---- the Raspberry Pis at home ----
/** What an online device should do but does not. `part`: a feature, a program or its software. */
export type Problem = { part: string; text: string; kind: "fault" | "setup" | "starting" };
export type Device = {
  name: string; kind: Software; software: Software[]; sensors: Sensor[];
  features: FeatureName[]; // what it should have...
  chosen: boolean; // ... as the user chose, or as it reported itself
  applied: FeatureName[] | null; // what its sentinel program has switched on; null: none reported, or it is too old to say
  watch: boolean; // say so when it goes silent or a part stops working
  added: number | null; added_by: "user" | "device" | null;
  ts: number | null; // when the gateway last heard from it
  reported: number | null; // its last report; `ts` also counts the pictures that its sentinel sends
  clock: number | null; // when its sentinel last reported, by the Pi's own clock
  online: boolean; problems: Problem[];
  off?: FeatureName[]; // switched off in the device's own settings, so not missing; undefined: an older gateway
  refused: number | null; // when it last tried with a wrong key
  selected: boolean; // it is the gateway's AIR_DEVICE_ID
  retired: boolean; // not on the list, and silent for long: renamed or put away
  health: PiHealth | null; agents: PiAgent[]; settings?: Partial<PiSettings> | null;
  collection?: { publish_seconds: number; working_period_min: number } | null;
  strip?: { name: string; seen: string; away: boolean };
  identities?: Partial<Record<FeatureName, Identity>>; // what the user entered
  versions?: Partial<Record<Software, ScriptVersion>>;
  login?: Login | null; // how the user logs in to it at home; undefined: an older gateway
};
export type Login = { address: string; user: string; port: number };
/** When a Pi was not connected: `state` says why, `to` is null while it goes on, `times` how often it was lost in that time. */
export type Interruption = {
  from: number; to: number | null; minutes: number; times: number; state: "internet" | "home" | "connection" | "off" | "stopped" | "silent";
};
type Average = { avg: number; min: number; max: number } | null;
/** How a Pi did over time: GET /v1/admin/devices/<name>/health. `recorded_since`: before that there is only what the gateway noticed. */
export type HealthHistory = {
  hours: number; since: number; until: number; recorded_since: number | null;
  summary: Record<"temperature" | "cpu" | "memory" | "wifi_dbm" | "disk_free", Average>;
  points: { ts: number; temperature: number | null; temperature_max: number | null; cpu: number | null; cpu_max: number | null; memory: number | null; wifi_dbm: number | null }[];
  connection: {
    times: number; offline_minutes: number; off_minutes: number; restarts: number | null; online_percent: number | null;
    bars: { ts: number; online: number; offline: number; off: number }[]; interruptions: Interruption[];
  };
  weak_power_minutes: number | null; slowed_minutes: number | null;
};
/** Which sensor it is. */
export type Identity = { id?: string; brand?: string; model?: string };
export type DeviceList = {
  air_device_id: string; cosmos_endpoint?: string; error: string | null;
  list_error?: string | null; // why the list of devices itself cannot be kept
  devices: Device[];
  ready?: { gateway: string; cosmos: boolean; sentinel_key: boolean; assistant_key: boolean }; // what a device needs on the gateway
};
/** The dashboard and the gateway are deployed separately: for some minutes one is newer than the other. */
export const complete = (list: DeviceList): DeviceList =>
  ({ ...list, devices: list.devices.map((d) => ({ ...fromOlderGateway(d), ...d })) });
const fromOlderGateway = (d: Device): Partial<Device> => ({
  software: [d.kind], sensors: [], features: d.sensors ?? [], chosen: false, applied: null, watch: d.kind === "sentinel", added: null,
  added_by: null, clock: d.ts, refused: null,
  problems: d.agents.filter((a) => a.state === "error").map((a) => ({ part: a.agent, text: a.last_error || "it failed", kind: "fault" })),
});

// ---- temperature sensors ----
export type Quantity = "temperature" | "humidity" | "pressure";
export type TemperatureData = {
  device_id: string; hours: number; since: number; until: number;
  latest: ({ ts: number; sensor?: string } & Partial<Record<Quantity, number>>) | null;
  summary: Record<Quantity, { avg: number; min: number; max: number } | null>;
  points: ({ ts: number } & Record<Quantity, number | null>)[];
};

// ---- what the knowledge base stores ----
export type Entry = {
  id: string; score: number | null; title: string; text: string; document_id: string | null; source: string | null;
  category: string | null; tags: string[]; model: string | null; position: number | null; other: Record<string, unknown>;
};
export type EntryPage = { entries: Entry[]; next: string | null };

const STORE = "voicebot.session";

export type MusicColor = { name: string; rgb: [number, number, number] };
export type MusicStyle = { id: string; label: string; colors: MusicColor[]; hold: number; fade: number; keywords?: string[] };
export type MusicMatched = "category" | "station" | "title" | "ai" | "default";
export type MusicSong = { at: number; station: string | null; title: string | null; style: string | null };
export type NowPlaying = {
  player: string | null; playing: boolean; paused: boolean; stale: boolean;
  station: string | null; category: string | null; title: string | null;
  since: number | null; updated: number | null;
  style: MusicStyle | null; matched: MusicMatched | null; history: MusicSong[];
};
export type Alarm = {
  colors: [number, number, number][]; flash: number; seconds_left: number; until: string; started: string | null;
  alert_id: string | null; source: string | null;
};
export type AlarmLights = {
  seq: number; alarm: Alarm | null;
  last: { started: string | null; until: string | null; ended: string | null; alert_id: string | null;
          source: string | null; stopped_by?: string } | null;
  strips: { name: string; seen: string; away: boolean }[];
};
/** With a `device`, the calls are about that one; otherwise about the gateway's AIR_DEVICE_ID. */
export type Session = { url: string; key: string; device?: string };

/** What a device's microphones do: GET /v1/admin/microphones. Levels are in dB, 0 the loudest possible. */
export type MicState = {
  channels: number; beamforming?: boolean; levels_db?: number[]; dead_mics?: number[]; clipping_mics?: number[];
  error?: string; recording: boolean;
  alert_mode: { available: boolean; enabled: boolean; reason?: string; people?: number; sources: { kind: string; where: string }[] };
};
export type MicEvent = { t: number; kind: string; ok?: boolean; station?: string; label?: string; where?: string; people?: number };
export type MicPoint = { ts: number; level: number; peak: number; sound: number };
export type MicBar = { ts: number; understood: number; missed: number; alerts: number };
export type MicData = {
  device_id: string; hours: number; since: number; until: number; now: MicState | null; now_ts: number | null;
  summary: {
    listened: number; sound: number; level: number | null; loudest: { ts: number; peak: number } | null;
    commands: number; not_understood: number; questions: number; questions_failed: number; alerts: number;
  };
  points: MicPoint[]; timeline: { hourly: boolean; bars: MicBar[] }; by_hour: number[];
  kinds: { kind: string; label: string | null; count: number }[];
  events: MicEvent[]; events_total: number;
};

export function loadSession(): Session | null {
  const raw = sessionStorage.getItem(STORE);
  return raw ? (JSON.parse(raw) as Session) : null;
}
export function saveSession(s: Session | null) {
  if (s) sessionStorage.setItem(STORE, JSON.stringify(s));
  else sessionStorage.removeItem(STORE);
}

export class AuthError extends Error {}

/** Absolute URL of a gateway path, e.g. for an <img> with a signed link. */
export function gatewayUrl(s: Session, path: string): string {
  return s.url.replace(/\/$/, "") + path;
}

function callUrl(s: Session, path: string): string {
  const device = s.device ? `${path.includes("?") ? "&" : "?"}device=${encodeURIComponent(s.device)}` : "";
  return gatewayUrl(s, path + device);
}

/** The raw response, for images; only a rejected key is turned into an error. */
export async function callRaw(s: Session, path: string, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(callUrl(s, path), { headers: { "X-API-Key": s.key }, cache: "no-store", signal });
  if (res.status === 401) throw new AuthError("The API key was not accepted.");
  return res;
}

export function saveSentinelSettings(s: Session, changes: Partial<PiSettings>): Promise<SentinelSettings> {
  return call<SentinelSettings>(s, "/v1/admin/sentinel/settings", { method: "PUT", body: JSON.stringify(changes) });
}

export async function call<T>(s: Session, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(callUrl(s, path), {
    ...init,
    headers: { "X-API-Key": s.key, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  if (res.status === 401) throw new AuthError("The API key was not accepted.");
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try { detail = (await res.json()).detail ?? detail; } catch { /* not JSON */ }
    // The gateway's own errors say what is missing. This one means that it does not know the address at all.
    if (detail === "Not Found") detail = "The gateway does not offer this yet. If it is just being updated, it works in a few minutes.";
    throw new Error(String(detail));
  }
  return res.json() as Promise<T>;
}
