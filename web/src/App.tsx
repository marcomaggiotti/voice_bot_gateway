import { useState } from "react";
import { Session, loadSession, saveSession } from "./api";
import Login from "./Login";
import Activity from "./Activity";
import Transit from "./Transit";
import SettingsView from "./SettingsView";
import Knowledge from "./Knowledge";
import Ask from "./Ask";
import Air from "./Air";
import Network from "./Network";
import Camera from "./Camera";

const TABS = ["Activity", "Transit", "Air", "Camera", "Network", "Ask", "Knowledge", "Settings"] as const;
type Tab = (typeof TABS)[number];

export default function App() {
  const [session, setSession] = useState<Session | null>(loadSession);
  const [tab, setTab] = useState<Tab>("Activity");

  if (!session) {
    return <Login onLogin={(s) => { saveSession(s); setSession(s); }} />;
  }
  const logout = () => { saveSession(null); setSession(null); };
  const props = { session, onAuthError: logout };

  return (
    <div className="app">
      <header className="top">
        <h1>Voice bot</h1>
        <nav>
          {TABS.map((t) => (
            <button key={t} className={t === tab ? "tab active" : "tab"} onClick={() => setTab(t)}>{t}</button>
          ))}
        </nav>
        <span className="host" title={session.url}>{new URL(session.url).host}</span>
        <button className="ghost" onClick={logout}>Lock</button>
      </header>
      <main>
        {tab === "Activity" && <Activity {...props} />}
        {tab === "Transit" && <Transit {...props} />}
        {tab === "Air" && <Air {...props} />}
        {tab === "Camera" && <Camera {...props} />}
        {tab === "Network" && <Network {...props} />}
        {tab === "Ask" && <Ask {...props} />}
        {tab === "Knowledge" && <Knowledge {...props} />}
        {tab === "Settings" && <SettingsView {...props} />}
      </main>
    </div>
  );
}

export type ViewProps = { session: Session; onAuthError: () => void };
