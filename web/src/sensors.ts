// What a device can have: its options, chosen when it is added, and the pages about its sensors.
//
// A page about a sensor only has to name it in App.tsx (`sensor: "microphones"`): it then gets the
// device picker, and a session whose calls are about the chosen device.
import type { Device, DeviceList } from "./api";
import type { IconName } from "./Icon";

/** The program that does the work on the device: the repo sentinel_sensor_gear, or drago_bot. */
export type Software = "sentinel" | "assistant";
type FeatureInfo = { name: string; one: string; what: string; icon: IconName; software: Software };

/** As the gateway calls them: FEATURES in app/tools/registry.py. */
export const FEATURES = {
  camera: { name: "Camera", one: "a camera", what: "Pictures, movement alerts, live view", icon: "camera", software: "sentinel" },
  air: { name: "Air sensor", one: "an air sensor", what: "Fine dust, PM2.5 and PM10 (SDS011)", icon: "air", software: "sentinel" },
  temperature: { name: "Temperature sensor", one: "a temperature sensor", what: "With some sensors also humidity and air pressure",
                 icon: "temperature", software: "sentinel" },
  network: { name: "Network monitor", one: "a network monitor", what: "Finds risky devices on your network", icon: "network", software: "sentinel" },
  bioreactor: { name: "Pioreactor", one: "a Pioreactor", what: "Cell density, growth, temperature and stirring of your experiments",
                icon: "flask", software: "sentinel" },
  microphones: { name: "Microphones", one: "microphones", what: "Audio: voice commands and sound alerts", icon: "microphone", software: "assistant" },
  ledstrip: { name: "LED strip", one: "an LED strip", what: "Alarm lights and music colours", icon: "lights", software: "assistant" },
} satisfies Record<string, FeatureInfo>;
export type FeatureName = keyof typeof FEATURES;
export const FEATURE_NAMES = Object.keys(FEATURES) as FeatureName[];
/** Those that measure something. */
export type Sensor = Exclude<FeatureName, "ledstrip">;

/** Whether a sentinel sends alerts itself: movements, the air alarm, trouble with the air sensor. */
export const sendsAlerts = (features: FeatureName[]) => features.includes("camera") || features.includes("air");

/** Other programs of a device, as they report themselves. */
const PROGRAMS: Record<string, string> = {
  sentinel: "Sentinel program", assistant: "Voice assistant", net: "Network monitor", alerts: "Alert program",
  alarm_lights: "Alarm lights", music: "Music colours", update: "Updates",
};
/** A feature or a program in words; one newer than this dashboard keeps the name it has on the device. */
export const partName = (part: string) => (part in FEATURES ? FEATURES[part as FeatureName].name : PROGRAMS[part] ?? part);

/** "Camera and microphones": the parts named in an outage. */
export function partsText(parts: Record<string, string>): string {
  const names = Object.keys(parts).map((p, i) => (i ? partName(p).toLowerCase().replace(/^led/, "LED") : partName(p)));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** In a page's address instead of a device: the form for a new one, or all of them together. No device can have such a name. */
export const NEW_DEVICE = "+add", ALL_DEVICES = "+all";
const isDevice = (name: string) => !name.startsWith("+");

/** The devices with a sensor, the ones no longer in use last. Null when that is not known: the list
 * is not loaded, or the gateway could not read it. */
export function withSensor(list: DeviceList | null, sensor: Sensor): Device[] | null {
  if (!list) return null;
  const found = list.devices.filter((d) => d.sensors.includes(sensor));
  if (!found.length && list.error) return null;
  return found.sort((a, b) => Number(a.retired) - Number(b.retired));
}

/** Those that have reported, without the ones that were put away. */
export const inUse = (devices: Device[]) => devices.filter((d) => !d.retired && d.ts);

/** The device to show until one is chosen: the one looked at last, or else one that is online. */
export function preferred(devices: Device[]): Device | undefined {
  const used = inUse(devices);
  const last = recent().map((name) => used.find((d) => d.name === name)).find((d) => d);
  return last ?? used.find((d) => d.online && d.selected) ?? used.find((d) => d.online)
    ?? used.find((d) => d.selected) ?? used[0] ?? devices[0];
}

const STORE = "voicebot.devices"; // the names of the devices looked at, the last one first

export function remember(name: string) {
  if (!isDevice(name)) return;
  try {
    localStorage.setItem(STORE, JSON.stringify([name, ...recent().filter((n) => n !== name)].slice(0, 10)));
  } catch { /* the browser keeps nothing: each page starts with a device that is online */ }
}

function recent(): string[] {
  try {
    const names = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(names) ? names : [];
  } catch {
    return [];
  }
}
