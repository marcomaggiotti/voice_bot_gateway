// The peaks of the air chart: a click on one shows the photos of that time, and a click on a photo all that is known.
import { useEffect, useState } from "react";
import type { Access } from "./App";
import AlertDialog from "./AlertDialog";
import { AirPeak, HomeAlert, gatewayUrl } from "./api";
import Description, { useDescriptions } from "./Description";
import { Photo } from "./Gallery";
import { duration } from "./hooks";
import { shortStamp } from "./pictures";

const NAMES = { pm25: "PM2.5", pm10: "PM10" } as const;
const AHEAD = 24; // small photos loaded before they are asked for

export const peakText = (p: AirPeak) => `${NAMES[p.metric]} peak ${p.value.toFixed(1)} µg/m³, ${shortStamp(p.ts)}`;

/** So that the photo is there at once after a click: of the newest peaks. */
export function usePhotosAhead({ session }: Access, peaks: AirPeak[]) {
  const urls = peaks.slice(-AHEAD).flatMap((p) => p.photos[0]?.thumb_url ?? []).join("\n");
  useEffect(() => { for (const url of urls.split("\n")) if (url) new Image().src = gatewayUrl(session, url); }, [session, urls]);
}

/** `side`: where in the chart it is, away from the peak. `from`: the limit from which the Pi takes photos; undefined: it is too old to. */
export function PeakCard({ peak, side, from, onClose, ...access }: Access & {
  peak: AirPeak; side: React.CSSProperties; from: number | null | undefined; onClose: () => void;
}) {
  const [open, setOpen] = useState<HomeAlert | null>(null);
  const descriptions = useDescriptions(access, peak.photos.map((a) => a.alert_id));
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="peak-card" style={side} role="group" aria-label={peakText(peak)}>
      <div className="peak-head">
        <strong>{NAMES[peak.metric]} {peak.value.toFixed(1)} µg/m³</strong>
        <button className="ghost" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="muted small">{shortStamp(peak.ts)}{peak.end > peak.start && `, ${duration((peak.end - peak.start) / 60)} long`}</div>
      {!peak.photos.length && <p className="muted small">{whyNone(peak, from)}</p>}
      {peak.photos.length > 0 && (
        <ul className="peak-photos">
          {peak.photos.map((a) => (
            <li key={a.id}>
              <button aria-haspopup="dialog" aria-label={`Open: ${a.title}, ${shortStamp(a.ts)}`} onClick={() => setOpen(a)}>
                <Photo src={a.thumb_url ? gatewayUrl(access.session, a.thumb_url) : null} />
                <span className="small">{a.title}, {new Date(a.ts * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
              </button>
              <Description id={a.alert_id} all={descriptions} />
            </li>
          ))}
        </ul>
      )}
      {open && <AlertDialog {...access} alerts={peak.photos} id={open.id} onOpen={(id) => setOpen(peak.photos.find((a) => a.id === id)!)} onClose={() => setOpen(null)} />}
    </div>
  );
}

function whyNone(peak: AirPeak, from: number | null | undefined): string {
  if (from === undefined) return "No photo of this time. Update the program on the Pi: it then takes one at each peak.";
  if (from === null) return "No photo of this time. Photos of peaks are off: set “Photo of a peak from” below.";
  return peak.value < from ? `No photo of this time: the Pi takes one from ${from} µg/m³ on.` : "No photo of this time.";
}
