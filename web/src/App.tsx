import { useCallback, useEffect, useMemo, useState } from "react";
import { DeviceList, Session, complete as completed, loadSession, saveSession } from "./api";
import DevicePicker from "./DevicePicker";
import Icon, { IconName } from "./Icon";
import Login from "./Login";
import Overview from "./Overview";
import Activity from "./Activity";
import Transit from "./Transit";
import SettingsView from "./SettingsView";
import Knowledge from "./Knowledge";
import Ask from "./Ask";
import Air from "./Air";
import Temperature from "./Temperature";
import Network from "./Network";
import Camera from "./Camera";
import AllCameras from "./AllCameras";
import Devices from "./Devices";
import Bioreactor from "./Bioreactor";
import Microphones from "./Microphones";
import Embeddings from "./Embeddings";
import { Poll, usePoll } from "./hooks";
import { ALL_DEVICES, FEATURES, NEW_DEVICE, Sensor, preferred, remember, withSensor } from "./sensors";

/** What it takes to ask the gateway something. */
export type Access = { session: Session; onAuthError: () => void };
/** What a page gets. On a sensor's page, the session's calls are about the chosen device. */
export type ViewProps = Access & {
  devices: Poll<DeviceList>;
  device: string | null; // the one named in the address
  page: string | null; // one of that device's own, named after it (DevicePages.tsx)
};
type View = (props: ViewProps) => React.ReactNode;
/** `sensor`: the page is about one device that has it, chosen above the page. `all`: or about all of them together. */
type Page = { icon: IconName; view: View; sensor?: Sensor; all?: { name: string; view: View } };

const PAGES = {
  Overview: { icon: "overview", view: Overview },
  Devices: { icon: "pi", view: Devices },
  Camera: { icon: "camera", view: Camera, sensor: "camera", all: { name: "All cameras", view: AllCameras } },
  Air: { icon: "air", view: Air, sensor: "air" },
  Temperature: { icon: "temperature", view: Temperature, sensor: "temperature" },
  Network: { icon: "network", view: Network, sensor: "network" },
  Pioreactor: { icon: "flask", view: Bioreactor, sensor: "bioreactor" },
  Microphones: { icon: "microphone", view: Microphones, sensor: "microphones" },
  Activity: { icon: "activity", view: Activity },
  Ask: { icon: "ask", view: Ask },
  Transit: { icon: "transit", view: Transit },
  Knowledge: { icon: "knowledge", view: Knowledge },
  Embeddings: { icon: "embeddings", view: Embeddings },
  Settings: { icon: "settings", view: SettingsView },
} satisfies Record<string, Page>;
export type Tab = keyof typeof PAGES;
const TABS = Object.keys(PAGES) as Tab[];
const pageOf = (tab: Tab): Page => PAGES[tab];
/** The pages about these sensors, in the order of the menu. */
export const sensorPages = (sensors: Sensor[]) =>
  TABS.flatMap((tab) => { const { sensor, icon } = pageOf(tab); return sensor && sensors.includes(sensor) ? [{ tab, icon }] : []; });

const GROUPS: { title: string | null; tabs: Tab[] }[] = [
  { title: null, tabs: ["Overview"] },
  { title: "Home", tabs: ["Devices", "Camera", "Air", "Temperature", "Network", "Pioreactor", "Microphones"] },
  { title: "Assistant", tabs: ["Activity", "Ask", "Transit", "Knowledge", "Embeddings"] },
  { title: null, tabs: ["Settings"] },
];
/** In the bar at the bottom of a phone; the others are behind "More". */
const QUICK: Tab[] = ["Overview", "Camera", "Air", "Ask"];

/** Each page has its own address (#camera/<device>, #devices/<device>/<page>), so refresh, bookmarks and the
 * back button work. */
export const href = (tab: Tab, device?: string | null, page?: string) =>
  `#${[tab.toLowerCase(), device, device && page].filter((part) => part).map((part) => encodeURIComponent(part!)).join("/")}`;

type Route = { tab: Tab; device: string | null; page?: string | null };

function routeOf(hash: string): Route {
  const [page, ...rest] = hash.slice(1).split("/");
  let device = rest.join("/");
  try { device = decodeURIComponent(device); } catch { /* typed by hand: take it as it is */ }
  const tab = TABS.find((t) => t.toLowerCase() === page) ?? "Overview";
  if (device === ALL_DEVICES && !pageOf(tab).all) device = "";
  return { tab, device: device || null };
}

function useRoute() {
  const [route, setRoute] = useState(() => routeOf(location.hash));
  useEffect(() => {
    const follow = () => {
      const next = routeOf(location.hash);
      if (next.device) remember(next.device);
      setRoute(next);
    };
    follow(); // opened from a bookmark: the other pages then show that device too
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [route.tab]); // braces: newer browsers return a promise
  /** Adds the device to the address of a page that was opened without one, as no new step back. */
  const complete = useCallback((next: Route) => {
    history.replaceState(null, "", href(next.tab, next.device));
    setRoute(next);
  }, []);
  return { route, complete };
}

export default function App() {
  const [session, setSession] = useState<Session | null>(loadSession);
  const logout = useCallback(() => { saveSession(null); setSession(null); }, []);
  if (!session) {
    return <Login onLogin={(s) => { saveSession(s); setSession(s); }} />;
  }
  return <Dashboard session={session} logout={logout} />;
}

function Dashboard({ session, logout }: { session: Session; logout: () => void }) {
  const { route, complete } = useRoute();
  const { tab, device } = route;
  const { view: View, sensor, all } = pageOf(tab);
  const listed = sensor || tab === "Overview" || tab === "Devices";
  const poll = usePoll<DeviceList>(session, listed ? "/v1/admin/devices" : null, 30_000, logout);
  const list = useMemo(() => poll.data && completed(poll.data), [poll.data]);
  const devices = { ...poll, data: list };
  const props: ViewProps = { session, onAuthError: logout, devices, device, page };
  const groups = GROUPS.map((g) => ({
    title: g.title, links: g.tabs.map((t) => ({ id: t, title: t, icon: PAGES[t].icon, href: href(t, t === tab ? device : null), quick: QUICK.includes(t) })),
  }));

  return (
    <div className="app">
      <header className="side">
        <h1>Voice bot</h1>
        <nav aria-label="Pages">
          {GROUPS.map((g) => (
            <div className="nav-group" key={g.tabs[0]}>
              {g.title && <span className="nav-title">{g.title}</span>}
              {g.tabs.map((t) => (
                <a key={t} href={href(t, t === tab ? device : null)} className={t === tab ? "nav-item active" : "nav-item"}
                   aria-current={t === tab ? "page" : undefined}>
                  <Icon name={PAGES[t].icon} />{t}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <span className="host" title={session.url}>{new URL(session.url).host}</span>
          <button className="nav-item" onClick={logout}><Icon name="lock" />Lock</button>
        </div>
      </header>
      <main>
        {sensor ? <SensorPage tab={tab} sensor={sensor} view={View} all={all} complete={complete} {...props} />
          : <><h1 className="page-title">{tab}</h1><View {...props} /></>}
      </main>
    </div>
  );
}

/** A page about one sensor: the user chooses among the devices that have it. */
function SensorPage({ tab, sensor, view: View, all, complete, ...props }: ViewProps & {
  tab: Tab; sensor: Sensor; view: View; all: Page["all"]; complete: (route: Route) => void;
}) {
  const { session, devices } = props;
  const options = withSensor(devices.data, sensor);
  const device = props.device ?? (options && preferred(options)?.name) ?? null;
  useEffect(() => {
    // From here on the page stays with this device, also when another one comes online.
    if (device && !props.device) complete({ tab, device });
  }, [tab, device, props.device, complete]);
  const scoped = useMemo(() => ({ ...session, device: device ?? undefined }), [session, device]);

  const loading = !device && !devices.data && !devices.error;
  const none = !device && options?.length === 0;
  const chosen = options?.find((d) => d.name === device);
  return (
    <>
      <div className="page-head">
        <h1 className="page-title">{tab}</h1>
        <DevicePicker tab={tab} devices={options ?? []} current={device} all={all?.name} />
      </div>
      {all && device === ALL_DEVICES ? <all.view {...props} />
        : loading ? <p className="muted">Loading…</p>
        : none ? <NoDevice sensor={sensor} />
        : chosen && !chosen.ts ? <NotSetUp device={chosen.name} />
        : <View key={device} {...props} session={scoped} device={device} />}
    </>
  );
}

/** For a device that was added but never reported: its page would only show controls without effect. */
function NotSetUp({ device }: { device: string }) {
  return (
    <section className="card">
      <h2>{device} has not reported yet</h2>
      <p className="muted">Its data appears here as soon as it does. <a href={href("Devices", device)}>Show how to set it up</a></p>
    </section>
  );
}

function NoDevice({ sensor }: { sensor: Sensor }) {
  return (
    <section className="card">
      <h2>No device with {FEATURES[sensor].one} yet</h2>
      <p className="muted">
        <a href={href("Devices", NEW_DEVICE)}>Add a device</a> that has {sensor === "microphones" ? "them" : "one"}, or switch it on in the options of one
        that you already have, under <a href={href("Devices")}>Devices</a>.
      </p>
    </section>
  );
}
