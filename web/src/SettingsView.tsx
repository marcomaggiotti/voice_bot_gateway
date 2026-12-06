import { FormEvent, useEffect, useState } from "react";
import type { ViewProps } from "./App";
import { AuthError, Settings, call } from "./api";
import { usePoll } from "./hooks";

export default function SettingsView({ session, onAuthError }: ViewProps) {
  const { data, error, reload } = usePoll<Settings>(session, "/v1/admin/settings", 0, onAuthError);
  const [stop, setStop] = useState("");
  const [location, setLocation] = useState("");
  const [matches, setMatches] = useState<{ id: string; name: string }[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (data) { setStop(data.home_stop); setLocation(data.home_location); }
  }, [data]);

  // Stop search, debounced.
  useEffect(() => {
    if (stop.length < 2 || stop === data?.home_stop) { setMatches([]); return; }
    const id = setTimeout(async () => {
      try {
        setMatches(await call(session, `/v1/admin/stations?q=${encodeURIComponent(stop)}`));
      } catch (e) {
        if (e instanceof AuthError) onAuthError();
        setMatches([]);
      }
    }, 350);
    return () => clearTimeout(id);
  }, [stop, session, data?.home_stop, onAuthError]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await call(session, "/v1/admin/settings", {
        method: "PUT", body: JSON.stringify({ home_stop: stop, home_location: location }),
      });
      setMessage("Saved. The bot uses these from the next question.");
      setMatches([]);
      reload();
    } catch (err) {
      if (err instanceof AuthError) onAuthError();
      else setMessage(`Could not save: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="split even">
      <form className="card stack" onSubmit={save}>
        <h2>Home</h2>
        {error && <p className="error">{error}</p>}
        <label>Tram stop
          <input value={stop} onChange={(e) => setStop(e.target.value)} placeholder="Zürich, Paradeplatz" autoComplete="off" />
        </label>
        {matches.length > 0 && (
          <ul className="suggestions" role="listbox">
            {matches.map((m) => (
              <li key={m.id ?? m.name}>
                <button type="button" onClick={() => { setStop(m.name); setMatches([]); }}>{m.name}</button>
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">Used for "when is the next tram?" and as the start of connections.</p>
        <label>Home town (weather)
          <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Zurich" />
        </label>
        <button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        {message && <p className="muted" role="status">{message}</p>}
        <p className="muted small">
          On Render's free plan these changes last until the gateway restarts or redeploys. To make them
          permanent, also set BOT_HOME_STOP and BOT_HOME_LOCATION in the Render dashboard.
        </p>
      </form>
      {data && (
        <section className="card">
          <h2>Configuration</h2>
          <dl className="meta">
            <dt>Transit area</dt><dd>{data.transit_area}</dd>
            <dt>Disruption feed</dt>
            <dd>{data.disruption_feed ? <span className="badge good">✓ Connected</span>
              : <span className="badge warning">▲ No key: set OPENTRANSPORTDATA_API_KEY</span>}</dd>
            <dt>Router model</dt><dd>{data.models.router}</dd>
            <dt>Agent model</dt><dd>{data.models.agent}</dd>
            <dt>Speech to text</dt><dd>{data.models.stt}</dd>
            <dt>Text to speech</dt><dd>{data.models.tts ?? "off (the Pi speaks)"}</dd>
            <dt>Knowledge base</dt><dd>{data.qdrant_manager_url}</dd>
            <dt>Collections</dt><dd>cooking: {data.collections.cooking} · notes: {data.collections.general}</dd>
            <dt>Time zone</dt><dd>{data.timezone}</dd>
          </dl>
        </section>
      )}
    </div>
  );
}
