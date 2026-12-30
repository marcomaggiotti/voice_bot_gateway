// Who or what moved, and whether it has to be checked: the user says whether it was an intrusion or all fine.
import { useState } from "react";
import type { Access } from "./App";
import { AuthError, MovementCheck, call } from "./api";
import { usePoll } from "./hooks";
import { inGallery } from "./pictures";

const list = (names: string[]) => names.join(", ").replace(/^./, (l) => l.toUpperCase());

function wording(c: MovementCheck): { text: string; level: string } {
  if (c.verdict === "intrusion") return { text: "Intrusion, as you said", level: "critical" };
  if (c.verdict === "fine") return { text: "Checked: all fine", level: "good" };
  if (c.who === "person") return { text: "Person: possible intrusion", level: "high" };
  if (c.who === "unknown") return { text: "Not known who moved", level: "medium" };
  if (c.who === "pet") return { text: `${list(c.names)}: nothing to check`, level: "good" };
  return c.needed ? { text: "Nobody recognised, at night", level: "medium" } : { text: "Nobody recognised", level: "" };
}

type Props = Access & { check: MovementCheck; onChanged: () => unknown };

function Verdict({ session, onAuthError, check: c, onChanged }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function say(verdict: MovementCheck["verdict"]) {
    setBusy(true);
    setError(null);
    try {
      await call(session, `/v1/admin/sentinel/alerts/${c.alert_id}/check`, { method: "PUT", body: JSON.stringify({ verdict }) });
      await onChanged();
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const { text, level } = wording(c);
  return (
    <div className="check-line">
      <span className={`badge sev ${level}`}>{text}</span>
      {c.verdict ? <button className="ghost" disabled={busy} onClick={() => say(null)}>Undo</button>
        : c.needed && (
          <span className="check-buttons">
            <button className="ghost" disabled={busy} onClick={() => say("fine")}>All fine</button>
            <button className="danger" disabled={busy} onClick={() => say("intrusion")}>Intrusion</button>
          </span>
        )}
      {error && <span className="error small" role="alert">{error}</span>}
    </div>
  );
}

/** On the Camera card: the last movement, and the way to the next one that waits. */
export function CheckLine({ others, device, ...props }: Props & { others: string[]; device?: string }) {
  return (
    <>
      <Verdict {...props} />
      {others.length > 0 && <a className="small" href={inGallery(device, others[0])}>{others.length} more to check in the last 24 hours</a>}
    </>
  );
}

/** On an opened photo. */
export default function CheckMovement({ session, onAuthError, device, alertId }: Access & { device: string; alertId: string }) {
  const { data, error, reload } = usePoll<MovementCheck>(session, `/v1/admin/sentinel/alerts/${alertId}/check?device=${encodeURIComponent(device)}`, 0, onAuthError);
  return (
    <section>
      <h3>Check</h3>
      {data ? <Verdict session={{ ...session, device }} onAuthError={onAuthError} check={data} onChanged={reload} />
        : <p className={error ? "error small" : "muted small"}>{error ?? "Looking at who moved…"}</p>}
    </section>
  );
}
