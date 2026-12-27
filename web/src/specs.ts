// The data sheets of the sensors that we know, by the model that the device reports or the user entered.
// A model that is not here is shown by its name alone: nothing is guessed.
import type { PiAgent } from "./api";
import type { FeatureName } from "./sensors";

type Sheet = { brand: string; model: string; connection?: string; brief: string; facts: [string, string][] };
export type Spec = Partial<Sheet> & { facts: [string, string][] };

const KNOWN: Record<FeatureName, Record<string, Sheet>> = {
  air: {
    sds011: {
      brand: "Nova Fitness", model: "SDS011", connection: "USB", brief: "0 to 999.9 µg/m³, ±15% and ±10 µg/m³, laser with fan",
      facts: [
        ["Measures", "Fine dust: PM2.5 and PM10"], ["How", "Laser light scattered by the dust; a fan draws in the air"],
        ["Range", "0 to 999.9 µg/m³"], ["Smallest step", "0.3 µg/m³"], ["Accuracy", "±15% and ±10 µg/m³"],
        ["Works at", "−10 to 50 °C, up to 70% humidity"], ["Life of the laser", "about 8,000 hours of measuring"], ["Power", "5 V, about 70 mA"],
      ],
    },
  },
  camera: {
    ov5647: chip("OmniVision", "OV5647", "5 megapixels", "2592 × 1944", "1/4 inch", "1.4 µm"),
    imx219: chip("Sony", "IMX219", "8 megapixels", "3280 × 2464", "1/4 inch", "1.12 µm"),
    imx477: chip("Sony", "IMX477", "12.3 megapixels", "4056 × 3040", "1/2.3 inch", "1.55 µm"),
    imx708: chip("Sony", "IMX708", "11.9 megapixels", "4608 × 2592", "1/2.43 inch", "1.4 µm"),
  },
  temperature: {
    ds18b20: {
      brand: "Analog Devices (Maxim)", model: "DS18B20", connection: "1-Wire", brief: "−55 to 125 °C, ±0.5 °C",
      facts: [["Measures", "Temperature"], ["Range", "−55 to 125 °C"], ["Accuracy", "±0.5 °C from −10 to 85 °C"]],
    },
    bme280: {
      brand: "Bosch", model: "BME280", connection: "I²C", brief: "−40 to 85 °C, ±1 °C; 0 to 100% humidity; 300 to 1100 hPa",
      facts: [["Measures", "Temperature, humidity and air pressure"], ["Range", "−40 to 85 °C, 0 to 100% humidity, 300 to 1100 hPa"],
        ["Accuracy", "±1 °C, ±3% humidity, ±1 hPa"]],
    },
  },
  microphones: {
    "respeaker4mic": {
      brand: "Seeed Studio", model: "ReSpeaker 4-Mic", connection: "The Pi's pin header", brief: "4 microphones, 12 LEDs in a ring",
      facts: [["Microphones", "4, one in each corner"], ["Converter", "AC108, 4 channels"], ["Lights", "12 LEDs in a ring"]],
    },
  },
  network: {},
  ledstrip: {},
};

/** `brand`: of the chip. The camera around it can be of another one, which the user can enter. */
function chip(brand: string, model: string, megapixels: string, pixels: string, size: string, pixel: string): Sheet {
  return {
    brand, model, connection: "Camera cable", brief: `${megapixels}, ${pixels}`,
    facts: [["Resolution", `${megapixels}, ${pixels}`], ["Size of the chip", size], ["Size of a pixel", pixel]],
  };
}

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
/** "imx708_wide_noir" is an IMX708. */
const sheetOf = (feature: FeatureName, model: string | undefined): Sheet | undefined =>
  model ? Object.entries(KNOWN[feature]).find(([key]) => plain(model).includes(key))?.[1] : undefined;
export const knownModels = (feature: FeatureName) => Object.values(KNOWN[feature]).map((s) => s.model);

function reportedModel(feature: FeatureName, agent: PiAgent | undefined): string | undefined {
  switch (feature) {
    case "air": return "SDS011"; // the only one that the sentinel can read
    case "camera": return agent?.hardware?.model;
    case "temperature": return agent?.sensor ? String(agent.sensor) : undefined;
    // Drago says how many it uses together, which it does with this array only.
    case "microphones": return /^4 microphones/.test(agent?.detail ?? "") ? "ReSpeaker 4-Mic" : undefined;
  }
}

/** `entered`: the model that the user says it is, which counts more than the one that is reported. */
export function specOf(feature: FeatureName, agent: PiAgent | undefined, entered?: string): Spec {
  if (feature === "network") {
    return {
      brand: "Sentinel program", connection: "The Pi's own network", brief: "Software: finds new devices, open ports and unusual traffic",
      facts: [["Finds", "New devices, risky open ports, address conflicts, port scans, unusual traffic"],
        ["How", "Listens to the network, and searches it gently from time to time"], ["Where", "Only on networks that you allowed"]],
    };
  }
  if (feature === "ledstrip") {
    return { connection: "Bluetooth", brief: "Alarm lights and music colours", facts: [["Shows", "Alarm lights in white and red; colours that fit the music"]] };
  }
  const model = entered || reportedModel(feature, agent), sheet = sheetOf(feature, model);
  const { pixels, photo } = agent?.hardware ?? {};
  const spec: Spec = sheet ? { ...sheet, facts: [...sheet.facts] } : { model, facts: [] };
  if (feature === "camera") {
    spec.connection = "Camera cable";
    if (!sheet && pixels) {
      spec.brief = `${pixels[0]} × ${pixels[1]}`;
      spec.facts.push(["Resolution", spec.brief]);
    }
    if (photo) spec.facts.push(["Pictures are taken in", `${photo[0]} × ${photo[1]}`]);
  }
  return spec;
}
