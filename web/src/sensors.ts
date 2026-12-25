// The sensors a device can have, and which device a page about one of them shows.
//
// A page about a sensor only has to name it in App.tsx (`sensor: "microphones"`): it then gets the
// device picker, and a session whose calls are about the chosen device.
import type { Device, DeviceList } from "./api";

/** As the gateway calls them: SENSORS in app/tools/devices.py. */
export type Sensor = "camera" | "air" | "network" | "microphones";
export const SENSORS: Record<Sensor, { name: string; one: string }> = {
  camera: { name: "Camera", one: "a camera" },
  air: { name: "Air sensor", one: "an air sensor" },
  network: { name: "Network", one: "a network monitor" },
  microphones: { name: "Microphones", one: "microphones" },
};

/** The devices with a sensor, the ones no longer in use last. Null when that is not known: the list
 * is not loaded, or the gateway could not read it or is too old to say. */
export function withSensor(list: DeviceList | null, sensor: Sensor): Device[] | null {
  if (!list || list.devices.some((d) => !d.sensors)) return null;
  const found = list.devices.filter((d) => d.sensors.includes(sensor));
  if (!found.length && list.error) return null;
  return found.sort((a, b) => Number(a.retired) - Number(b.retired));
}

/** The device to show until one is chosen: the one looked at last, or else one that is online. */
export function preferred(devices: Device[]): Device | undefined {
  const used = devices.filter((d) => !d.retired);
  const last = recent().map((name) => used.find((d) => d.name === name)).find((d) => d);
  return last ?? used.find((d) => d.online && d.selected) ?? used.find((d) => d.online)
    ?? used.find((d) => d.selected) ?? used[0] ?? devices[0];
}

const STORE = "voicebot.devices"; // the names of the devices looked at, the last one first

export function remember(name: string) {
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
