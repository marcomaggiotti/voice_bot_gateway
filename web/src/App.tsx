import { useEffect, useState } from "react";
import { Session, loadSession, saveSession } from "./api";
import Icon, { IconName } from "./Icon";
import Login from "./Login";
import Overview from "./Overview";
import Activity from "./Activity";
import Transit from "./Transit";
import SettingsView from "./SettingsView";
import Knowledge from "./Knowledge";
import Ask from "./Ask";
import Air from "./Air";
import Network from "./Network";
import Camera from "./Camera";
import Devices from "./Devices";
import Embeddings from "./Embeddings";

export type ViewProps = { session: Session; onAuthError: () => void };

const PAGES = {
  Overview: { icon: "overview", view: Overview },
  Devices: { icon: "pi", view: Devices },
  Camera: { icon: "camera", view: Camera },
  Air: { icon: "air", view: Air },
  Network: { icon: "network", view: Network },
  Activity: { icon: "activity", view: Activity },
  Ask: { icon: "ask", view: Ask },
  Transit: { icon: "transit", view: Transit },
  Knowledge: { icon: "knowledge", view: Knowledge },
  Embeddings: { icon: "embeddings", view: Embeddings },
  Settings: { icon: "settings", view: SettingsView },
} satisfies Record<string, { icon: IconName; view: (props: ViewProps) => React.ReactNode }>;
export type Tab = keyof typeof PAGES;

const GROUPS: { title: string | null; tabs: Tab[] }[] = [
  { title: null, tabs: ["Overview"] },
  { title: "Home", tabs: ["Devices", "Camera", "Air", "Network"] },
  { title: "Assistant", tabs: ["Activity", "Ask", "Transit", "Knowledge", "Embeddings"] },
  { title: null, tabs: ["Settings"] },
];

/** Each page has its own address (#camera), so refresh, bookmarks and the back button work. */
export const href = (tab: Tab) => `#${tab.toLowerCase()}`;
const tabOf = (hash: string): Tab =>
  (Object.keys(PAGES) as Tab[]).find((t) => href(t) === hash) ?? "Overview";

function useTab(): Tab {
  const [tab, setTab] = useState(() => tabOf(location.hash));
  useEffect(() => {
    const follow = () => { setTab(tabOf(location.hash)); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  return tab;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(loadSession);
  const tab = useTab();

  if (!session) {
    return <Login onLogin={(s) => { saveSession(s); setSession(s); }} />;
  }
  const logout = () => { saveSession(null); setSession(null); };
  const View = PAGES[tab].view;

  return (
    <div className="app">
      <header className="side">
        <h1>Voice bot</h1>
        <nav aria-label="Pages">
          {GROUPS.map((g) => (
            <div className="nav-group" key={g.tabs[0]}>
              {g.title && <span className="nav-title">{g.title}</span>}
              {g.tabs.map((t) => (
                <a key={t} href={href(t)} className={t === tab ? "nav-item active" : "nav-item"} aria-current={t === tab ? "page" : undefined}>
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
        <h1 className="page-title">{tab}</h1>
        <View session={session} onAuthError={logout} />
      </main>
    </div>
  );
}
