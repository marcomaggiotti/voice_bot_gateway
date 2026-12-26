// How a new Raspberry Pi gets its program: every command, ready to copy, for the options chosen.
import { ReactNode, useRef, useState } from "react";
import type { Device } from "./api";
import { Choice, Option } from "./controls";
import { FEATURES, FeatureName, Software } from "./sensors";

export const needsProgram = (d: Device): Software[] =>
  d.ts || d.strip ? d.problems.filter((p) => p.kind === "setup").map((p) => p.part as Software) : d.software;

const REPOS: Record<Software, string> = { sentinel: "sentinel_sensor_gear", assistant: "drago_bot" };
const OWNER = "marcomaggiotti";
// As GitHub publishes it, for the question that ssh asks the first time.
const GITHUB_KEY = "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU";

/** An argument of a command: in quotes when the shell would take it apart. */
const quoted = (s: string) => (/^[\w.:/@%+=,][\w.:/@%+=,-]*$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

/** Which parts to install: an option of both installers. */
const withParts = (features: FeatureName[]) => (features.length ? ` --with ${features.join(",")}` : "");

export type Addresses = { gateway: string; cosmos?: string };

/** The steps for one program. The device may have both: then the sentinel comes first. */
export function SetupSteps({ device: d, software, to }: { device: Device; software: Software; to: Addresses }) {
  const repo = REPOS[software];
  const both = d.software.length > 1;
  const second = both && (software === "assistant" || needsProgram(d).length === 1);
  const features = d.features.filter((f) => FEATURES[f]?.software === software);
  const connect = features.map((f) => CONNECT[f]).filter(Boolean).join(" ");
  return (
    <ol className="steps">
      {features.includes("bioreactor") ? <Step title="Log in to the Pioreactor"><LoginToPioreactor connect={connect} /></Step> : (
        <Step title={second ? "Prepare the hardware" : "Prepare the Raspberry Pi"}>
          <p>{second ? `Use the same Pi as for the ${NAMES[software === "sentinel" ? "assistant" : "sentinel"]}.` : HARDWARE[software]}{" "}
            {connect} Then log in to the Pi and run the commands below, one after the other.</p>
        </Step>
      )}
      <Step title="Let it read the program">
        <p>The repository is private, so the Pi needs a key of its own. The second command prints it.</p>
        <Command>{"sudo apt update && sudo apt install -y git"}</Command>
        <Command>{`ssh-keygen -t ed25519 -N "" -C ${quoted(d.name)} -f ~/.ssh/${repo} && cat ~/.ssh/${repo}.pub`}</Command>
        <p>Add the line that starts with <code>ssh-ed25519</code> as a <a href={`https://github.com/${OWNER}/${repo}/settings/keys/new`} target="_blank"
          rel="noopener">deploy key on GitHub</a>, and leave “Allow write access” off.</p>
      </Step>
      <Step title="Download it">
        <Command>{`git clone -c core.sshCommand="ssh -i $HOME/.ssh/${repo} -o IdentitiesOnly=yes" git@github.com:${OWNER}/${repo}.git ~/${repo}`}</Command>
        <p className="muted small">If it asks whether to continue connecting to github.com, answer <strong>yes</strong> if the fingerprint
          is <code>{GITHUB_KEY}</code>.</p>
      </Step>
      {software === "sentinel" ? <InstallSentinel name={d.name} features={features} to={to} />
        : <InstallAssistant name={d.name} features={features} to={to} both={both} />}
    </ol>
  );
}

export const NAMES: Record<Software, string> = { sentinel: "sentinel", assistant: "voice assistant" };
const HARDWARE: Record<Software, string> = {
  sentinel: "Install Raspberry Pi OS (Bookworm or later) and connect the Pi to your network.",
  assistant: "Install Raspberry Pi OS and connect the Pi to your network.",
};
const CONNECT: Partial<Record<FeatureName, string>> = {
  camera: "With the Pi switched off, put the camera's flat cable into the camera port.",
  air: "Plug the SDS011 into a USB port.",
  microphones: "Connect a ReSpeaker 4-mic array (it needs the seeed-voicecard driver) or a USB microphone, and a speaker.",
};

function LoginToPioreactor({ connect }: { connect: string }) {
  return (
    <>
      <p>It has a Raspberry Pi of its own: leave its SD card and its software as they are. The sentinel only reads what the Pioreactor measures.
        Installing keeps the Pi busy for some minutes, so do it between two experiments. {connect}</p>
      <Command>ssh pioreactor@pioreactor.local</Command>
      <p className="muted small">If you open the Pioreactor's own page at another address, use that one after the @. The password
        is <code>raspberry</code>, unless you chose another one.</p>
      <p>Then run the commands below there, one after the other.</p>
    </>
  );
}

function InstallSentinel({ name, features, to }: { name: string; features: FeatureName[]; to: Addresses }) {
  const cosmos = to.cosmos ? ` --cosmos ${quoted(to.cosmos)}` : "";
  const oneKey = features.join() === "bioreactor"; // it has no pictures to send to the gateway
  return (
    <>
      <Step title="Install it">
        <Command>{`cd ~/sentinel_sensor_gear && sudo ./deploy/install.sh --name ${quoted(name)}${withParts(features)} --gateway ${quoted(to.gateway)}${cosmos}`}</Command>
        <p>It asks for {oneKey ? "one key, and does not show it" : "two keys, and does not show them"} while you type:</p>
        <ul>
          <li>the primary key of Cosmos DB: Azure portal, your Cosmos DB account, Keys</li>
          {!oneKey && <li>the gateway's key for the sentinels: <code>SENTINEL_DEVICE_KEY</code> in Render, on the gateway's Environment page</li>}
        </ul>
      </Step>
      {features.includes("temperature") && <Step title="Connect the temperature sensor"><TemperatureSensor /></Step>}
      {features.includes("network") && (
        <Step title="Allow it to scan your network">
          <p>It scans nothing until you say whose network it is. The second command shows the results in this dashboard.</p>
          <Command>sentinel-net authorize</Command>
          <Command>sentinel-net cloud on</Command>
        </Step>
      )}
    </>
  );
}

function InstallAssistant({ name, features, to, both }: { name: string; features: FeatureName[]; to: Addresses; both: boolean }) {
  return (
    <>
      <Step title="Install it">
        <Command>{`sudo ${both ? "PORT=8090 " : ""}~/drago_bot/deploy/install.sh --name ${quoted(name)}${withParts(features)} --gateway ${quoted(to.gateway)}`}</Command>
        <p>It asks for the gateway's key and does not show it while you type: <code>GATEWAY_API_KEY</code> in Render, on the gateway's Environment
          page. {both && "Its own page is on port 8090, because the sentinel uses 8080."}</p>
      </Step>
      <Step title="Set up the voice assistant">
        <p>This downloads about 100 MB, once.</p>
        <Command>sudo ~/drago_bot/deploy/install-voice.sh</Command>
      </Step>
      {features.includes("ledstrip") && (
        <Step title="Choose its LED strip">
          <p>Open the address that the installer printed, and choose the strip on its <strong>Lights</strong> page.</p>
        </Step>
      )}
    </>
  );
}

// The same as in the README of sentinel_sensor_gear.
const KINDS: Option<string>[] = [{ value: "ds18b20", label: "DS18B20" }, { value: "dht", label: "DHT11 / DHT22" }, { value: "bme280", label: "BME280" }];
const WIRING: Record<string, { measures: string; wires: string; lines: string }> = {
  ds18b20: { measures: "Temperature", lines: "dtoverlay=w1-gpio",
             wires: "3.3 V to pin 1, ground to pin 9, data to pin 7 (GPIO 4), and a 4.7 kΩ resistor between data and 3.3 V." },
  dht: { measures: "Temperature and humidity", lines: "dtoverlay=dht11,gpiopin=4",
         wires: "3.3 V to pin 1, ground to pin 9, data to pin 7 (GPIO 4)." },
  bme280: { measures: "Temperature, humidity and air pressure", lines: "dtparam=i2c_arm=on\\ndtoverlay=i2c-sensor,bme280",
            wires: "3.3 V to pin 1, ground to pin 9, SDA to pin 3, SCL to pin 5." },
};

/** Wiring a temperature sensor, and the line that makes Linux read it. */
export function TemperatureSensor() {
  const [kind, setKind] = useState("ds18b20");
  const { measures, wires, lines } = WIRING[kind];
  return (
    <>
      <p>Which one do you have?</p>
      <Choice options={KINDS} value={kind} onChange={setKind} />
      <p>{measures}. Switch the Pi off, then connect {wires}</p>
      <Command>{`printf '\\n[all]\\n${lines}\\n' | sudo tee -a /boot/firmware/config.txt`}</Command>
      <Command>sudo reboot</Command>
    </>
  );
}

// The service that does the work of a part: its log says why the part does not work.
const SERVICE: Record<string, string> = {
  camera: "sentinel-camera", air: "sentinel-air", temperature: "sentinel-temperature", network: "sentinel-net", net: "sentinel-net",
  bioreactor: "sentinel-bioreactor", sentinel: "sentinel-alerts", alerts: "sentinel-alerts", update: "drago-update",
};
const REPORTS: Record<Software, string> = { sentinel: "sentinel-alerts", assistant: "drago-dashboard" };
const logOf = (services: string[]) => `journalctl ${services.map((s) => `-u ${s}`).join(" ")} -n 20 --no-pager`;

/** After the steps: what to do when the new Pi does not appear. */
export function NotThereYet({ software }: { software: Software }) {
  return (
    <div className="why">
      <p className="small">It then shows up here by itself, usually within 2 minutes. If it does not, this shows why, on the Pi:</p>
      <Command>{logOf([REPORTS[software]])}</Command>
    </div>
  );
}

/** Where the Pi itself says why something does not work, or why nothing arrives from it. */
export function WhyNot({ device: d }: { device: Device }) {
  const faults = d.problems.filter((p) => p.kind === "fault").map((p) => SERVICE[p.part] ?? "drago-voice");
  const silent = !d.online && !!d.ts;
  const services = silent ? d.software.map((s) => REPORTS[s]) : [...new Set(faults)];
  if (!services.length) return null;
  return (
    <div className="why">
      <p className="small">{silent ? "If this Pi is switched on, this shows there why nothing arrives:" : "More about it, on the Pi:"}</p>
      <Command>{logOf(services)}</Command>
    </div>
  );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return <li><h3>{title}</h3>{children}</li>;
}

/** A command with a button that copies it. */
export function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  const code = useRef<HTMLElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(children);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { // the browser does not allow it: select the text, ready for Ctrl+C
      window.getSelection()?.selectAllChildren(code.current!);
    }
  }
  return (
    <div className="command">
      <pre><code ref={code}>{children}</code></pre>
      <button type="button" className="ghost" onClick={copy}><span role="status">{copied ? "Copied" : "Copy"}</span></button>
    </div>
  );
}
