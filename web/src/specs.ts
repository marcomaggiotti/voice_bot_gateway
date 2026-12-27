// The data sheets of the sensors that we know, by the model that the device reports. A model that is not here
// is shown by its name alone: nothing is guessed.
import type { PiAgent } from "./api";
import type { FeatureName } from "./sensors";

export type Spec = { model?: string; connection?: string; facts: [string, string][]; source?: string };
const DATA_SHEET = "From the maker's data sheet, not measured on yours.";

const SDS011: Spec = {
  model: "Nova Fitness SDS011", source: DATA_SHEET,
  facts: [
    ["Measures", "Fine dust: PM2.5 and PM10"], ["How", "Laser light scattered by the dust; a fan draws in the air"],
    ["Range", "0 to 999.9 µg/m³"], ["Smallest step", "0.3 µg/m³"], ["Accuracy", "±15% and ±10 µg/m³"],
    ["Works at", "−10 to 50 °C, up to 70% humidity"], ["Life of the laser", "about 8,000 hours of measuring"], ["Power", "5 V, about 70 mA"],
  ],
};

const CAMERAS: Record<string, { name: string; facts: [string, string][] }> = {
  ov5647: { name: "OmniVision OV5647", facts: [["Resolution", "5 megapixels, 2592 × 1944"], ["Size of the chip", "1/4 inch"], ["Size of a pixel", "1.4 µm"]] },
  imx219: { name: "Sony IMX219", facts: [["Resolution", "8 megapixels, 3280 × 2464"], ["Size of the chip", "1/4 inch"], ["Size of a pixel", "1.12 µm"]] },
  imx477: { name: "Sony IMX477", facts: [["Resolution", "12.3 megapixels, 4056 × 3040"], ["Size of the chip", "1/2.3 inch"], ["Size of a pixel", "1.55 µm"]] },
  imx708: { name: "Sony IMX708", facts: [["Resolution", "11.9 megapixels, 4608 × 2592"], ["Size of the chip", "1/2.43 inch"], ["Size of a pixel", "1.4 µm"]] },
};

const THERMOMETERS: Record<string, Spec> = {
  DS18B20: { model: "DS18B20", connection: "1-Wire", facts: [["Measures", "Temperature"], ["Range", "−55 to 125 °C"], ["Accuracy", "±0.5 °C from −10 to 85 °C"]] },
  BME280: {
    model: "Bosch BME280", connection: "I²C",
    facts: [["Measures", "Temperature, humidity and air pressure"], ["Range", "−40 to 85 °C, 0 to 100% humidity, 300 to 1100 hPa"],
      ["Accuracy", "±1 °C, ±3% humidity, ±1 hPa"]],
  },
};

const RESPEAKER: Spec = {
  model: "ReSpeaker 4-mic array", connection: "The Pi's pin header", source: DATA_SHEET,
  facts: [["Microphones", "4, one in each corner"], ["Converter", "AC108, 4 channels"], ["Lights", "12 LEDs in a ring"]],
};

export function specOf(feature: FeatureName, agent: PiAgent | undefined): Spec {
  const { model, pixels, photo } = agent?.hardware ?? {};
  switch (feature) {
    case "air": return SDS011; // the only one that the sentinel can read
    case "camera": {
      const known = CAMERAS[(model ?? "").split("_")[0]]; // "imx708_wide_noir"
      const facts: [string, string][] = known ? [...known.facts] : pixels ? [["Resolution", `${pixels[0]} × ${pixels[1]}`]] : [];
      if (photo) facts.push(["Pictures are taken in", `${photo[0]} × ${photo[1]}`]);
      return { model: known?.name ?? model, connection: "Camera cable", facts, source: known && DATA_SHEET };
    }
    case "temperature": {
      const name = agent?.sensor ? String(agent.sensor) : undefined;
      const known = name && THERMOMETERS[name];
      return known ? { ...known, source: DATA_SHEET } : { model: name, facts: [] };
    }
    // Drago says how many it uses together, which it does with this array only.
    case "microphones": return /^4 microphones/.test(agent?.detail ?? "") ? RESPEAKER : { facts: [] };
    case "network": return {
      model: "Part of the sentinel program", connection: "The Pi's own network",
      facts: [["Finds", "New devices, risky open ports, address conflicts, port scans, unusual traffic"], ["How", "Listens to the network, and searches it gently from time to time"],
        ["Where", "Only on networks that you allowed"]],
    };
    case "ledstrip": return { connection: "Bluetooth", facts: [["Shows", "Alarm lights in white and red; colours that fit the music"]] };
  }
}
