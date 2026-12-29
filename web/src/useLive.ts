// The live view of a camera. While it is on, its Pi sends a small picture every second to the gateway,
// which keeps only the newest one; it is fetched from there.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Access } from "./App";
import { AuthError, call, callRaw } from "./api";

// Each request keeps the live view on for LIVE_SECONDS and is renewed every LIVE_RENEW_MS while the page
// is open and visible, so a closed page stops the camera within LIVE_SECONDS.
const LIVE_SECONDS = 90, LIVE_RENEW_MS = 30_000;
const FRESH_MS = 10_000, LATE_MS = 60_000; // a gateway or a Pi can take that long to wake up

const LEFT_MS = 15 * 60_000;
const SIGNS = ["pointermove", "pointerdown", "wheel", "keydown", "visibilitychange"]; // of somebody at the page

/** On and off, and off by itself once nobody was at the page for a while. All that the gateway sends counts towards its
 *  plan, 5 GB a month on Render's free one: the live view of a single camera, forgotten, uses that up in two days. */
export function useLiveSwitch(initially = false) {
  const [state, setState] = useState<"on" | "off" | "left">(initially ? "on" : "off");
  const on = state === "on";
  useEffect(() => {
    if (!on) return;
    let last = Date.now();
    const here = () => { last = Date.now(); };
    const id = setInterval(() => {
      if (document.visibilityState !== "visible") here(); // then there is nothing to stop
      else if (Date.now() - last > LEFT_MS) setState("left");
    }, 10_000);
    for (const sign of SIGNS) document.addEventListener(sign, here, { passive: true });
    return () => {
      clearInterval(id);
      for (const sign of SIGNS) document.removeEventListener(sign, here);
    };
  }, [on]);
  return { on, toggle: () => setState(on ? "off" : "on"),
           note: state === "left" ? `Stopped: nobody was here for ${LEFT_MS / 60_000} minutes, and it uses the gateway's monthly traffic.` : null };
}

/** In % of the picture: what moved since the frame before, and what is needed for an alert. Null: not measured, or an older sentinel. */
export type Motion = { moved: number; needed: number } | null;
export type Frame = { url: string; taken: number; motion: Motion };

function motionOf(headers: Headers): Motion {
  const moved = headers.get("X-Motion"), needed = headers.get("X-Motion-Needed");
  return moved && needed ? { moved: Number(moved), needed: Number(needed) } : null;
}

/** `live`: pictures are arriving now. If not, `frame` is the last one there was. `late`: they should be, for a while. */
export function useLive({ session, onAuthError }: Access, on: boolean, everyMs = 1000) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const seq = useRef(0);
  const asked = useRef(0); // when it was switched on, or the page shown again
  const arrived = useRef({ count: 0, at: 0 }); // since it was switched on
  const shown = useRef<string | null>(null); // object URL on screen, freed when replaced or on leaving
  const auth = useRef(onAuthError);
  auth.current = onAuthError;

  const request = useCallback(async (seconds: number) => {
    try {
      await call(session, "/v1/admin/sentinel/live", { method: "POST", body: JSON.stringify({ seconds }) });
      setError(null);
    } catch (e) {
      if (e instanceof AuthError) auth.current();
      else setError((e as Error).message);
    }
  }, [session]);

  // Ask the Pi for pictures while this is on and the page is visible.
  useEffect(() => {
    if (!on) return;
    const renew = () => { if (document.visibilityState === "visible") request(LIVE_SECONDS); };
    const begin = () => { asked.current = Date.now(); renew(); };
    begin();
    const id = setInterval(renew, LIVE_RENEW_MS);
    document.addEventListener("visibilitychange", begin);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", begin);
      request(0);
    };
  }, [on, request]);

  // Fetch the newest one, one request at a time.
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let timer: number | undefined;
    arrived.current = { count: 0, at: 0 };
    const next = async () => {
      if (document.visibilityState !== "visible") { // nothing to show it to
        timer = window.setTimeout(next, everyMs);
        return;
      }
      try {
        const res = await callRaw(session, `/v1/admin/sentinel/live/frame?after=${seq.current}`);
        const blob = res.status === 200 ? await res.blob() : null;
        if (blob && alive) {
          seq.current = Number(res.headers.get("X-Frame-Seq") || 0);
          arrived.current = { count: arrived.current.count + 1, at: Date.now() };
          const url = URL.createObjectURL(blob);
          if (shown.current) URL.revokeObjectURL(shown.current);
          shown.current = url;
          setFrame({ url, taken: Number(res.headers.get("X-Frame-Time") || 0), motion: motionOf(res.headers) });
        }
      } catch (e) {
        if (e instanceof AuthError) { auth.current(); return; }
      }
      if (!alive) return;
      setTick((t) => t + 1);
      timer = window.setTimeout(next, everyMs);
    };
    next();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [on, session, everyMs]);

  useEffect(() => () => { if (shown.current) URL.revokeObjectURL(shown.current); }, []);

  // The first one can be left over from the last time: then its age tells. A second one is new in any case,
  // also when the clock of the Pi or of this computer is wrong.
  const { count, at } = arrived.current, now = Date.now();
  const recent = frame != null && Math.abs(now - frame.taken * 1000) < FRESH_MS;
  const live = on && now - at < FRESH_MS && (count > 1 || recent);
  return { frame, error, live, late: on && !live && now - Math.max(at, asked.current) > LATE_MS };
}
