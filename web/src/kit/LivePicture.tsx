// The live view of a camera: asks for the next picture while it is on and the page is in sight. Asking is also what keeps
// the camera at it, so a closed page stops it.
import { useEffect, useRef, useState } from "react";
import { Empty } from "./Cards";
import { safe } from "./Part";
import type { Card } from "./types";

const EVERY_MS = 500, LATE_MS = 15_000;
const LEFT_MS = 15 * 60_000; // forgotten: each picture wears the device's memory card a little
const SIGNS = ["pointermove", "pointerdown", "wheel", "keydown", "visibilitychange"]; // of somebody at the page
type Shown = { url: string; taken: number; note: string | null };

export default function LivePicture({ card }: { card: Extract<Card, { kind: "live" }> }) {
  const [state, setState] = useState<"on" | "off" | "left">("off");
  const [picture, setPicture] = useState<Shown | null>(null);
  const [late, setLate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = useRef<string | null>(null); // to be freed
  const on = state === "on", src = safe(card.src);

  useEffect(() => {
    if (!on || !src) return;
    let alive = true, timer = 0, taken = 0, arrived = Date.now(), here = Date.now();
    const sign = () => { here = Date.now(); };
    const look = async () => {
      const res = await fetch(`${src}?after=${taken}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`Error ${res.status}`);
      const blob = res.status === 200 ? await res.blob() : null;
      if (!alive) return;
      setError(null);
      if (!blob) return;
      arrived = Date.now();
      taken = Number(res.headers.get("X-Frame-Time")) || 0;
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = URL.createObjectURL(blob);
      setPicture({ url: url.current, taken, note: res.headers.get("X-Frame-Note") });
    };
    const next = async () => {
      if (document.hidden) arrived = here = Date.now(); // nobody to show it to
      else {
        try {
          await look();
        } catch (e) {
          if (alive) setError(e instanceof TypeError ? "The device does not answer. Is it on, and in this network?" : (e as Error).message);
        }
      }
      if (!alive) return;
      setLate(Date.now() - arrived > LATE_MS);
      if (Date.now() - here > LEFT_MS) setState("left");
      else timer = window.setTimeout(next, EVERY_MS);
    };
    setLate(false);
    void next();
    for (const s of SIGNS) document.addEventListener(s, sign, { passive: true });
    return () => {
      alive = false;
      clearTimeout(timer);
      setError(null);
      for (const s of SIGNS) document.removeEventListener(s, sign);
    };
  }, [on, src]);
  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current); }, []);

  if (!src) return <Empty card={card} />;
  const old = !on || late || error !== null;
  const said = state === "left" ? `Stopped: nobody was here for ${LEFT_MS / 60_000} minutes.` : !on ? picture && "Stopped."
    : late ? card.late ?? "No picture arrives." : picture?.note;
  return (
    <div className="k-live">
      <div className={old ? "k-live-picture old" : "k-live-picture"}>
        {picture ? <img src={picture.url} alt={card.alt} /> : <span className="k-muted">{on ? "Waiting for the first picture…" : "Not started"}</span>}
        {picture && <span className="k-live-time">{!old && "Live · "}{new Date(picture.taken * 1000).toLocaleTimeString()}</span>}
      </div>
      <div className="k-row">
        <button type="button" className={on ? "k-button" : "k-button main"} onClick={() => setState(on ? "off" : "on")}>{on ? "Stop" : "Show live view"}</button>
        <span className={error || (on && late) ? "k-error" : "k-hint"}>{error ?? said}</span>
      </div>
    </div>
  );
}
