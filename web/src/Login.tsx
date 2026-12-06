import { FormEvent, useState } from "react";
import { AuthError, Overview, Session, call } from "./api";

const DEFAULT_URL = import.meta.env.VITE_GATEWAY_URL ?? "";

export default function Login({ onLogin }: { onLogin: (s: Session) => void }) {
  const [url, setUrl] = useState<string>(DEFAULT_URL);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const session = { url: url.trim().replace(/\/$/, ""), key: key.trim() };
    try {
      await call<Overview>(session, "/v1/admin/overview");
      onLogin(session);
    } catch (err) {
      setError(err instanceof AuthError ? "That API key was not accepted."
        : `Could not reach the gateway (${(err as Error).message}). It may be waking up: try again in a minute.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form onSubmit={submit} className="card">
        <h1>Voice bot dashboard</h1>
        <p className="muted">Enter the gateway's admin API key to continue.</p>
        <label>Gateway URL
          <input type="url" required value={url} onChange={(e) => setUrl(e.target.value)}
                 placeholder="https://voice-bot-gateway.onrender.com" />
        </label>
        <label>API key
          <input type="password" required autoFocus value={key} onChange={(e) => setKey(e.target.value)}
                 autoComplete="current-password" />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? "Checking…" : "Open dashboard"}</button>
        <p className="muted small">The key is kept only for this browser tab.</p>
      </form>
    </div>
  );
}
