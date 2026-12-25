import { useEffect, useMemo, useRef } from "react";
import type { ViewProps } from "./App";
import { MusicColor, MusicMatched, MusicStyle, NowPlaying as Now } from "./api";
import { usePoll } from "./hooks";

const MATCHED: Record<MusicMatched, string> = {
  category: "from the station's category",
  station: "from the station's name",
  title: "from the song title",
  ai: "chosen by AI from the song",
  default: "no style found, so the default colours",
};

const css = (c: MusicColor) => `rgb(${c.rgb.join(",")})`;
const secs = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} s`;

/** What Drago's radio plays, its music style and the colours the LED strip fades through. */
export default function NowPlaying({ session, onAuthError }: ViewProps) {
  const now = usePoll<Now>(session, "/v1/music/now-playing", 5000, onAuthError);
  const all = usePoll<{ styles: MusicStyle[] }>(session, "/v1/music/styles", 0, onAuthError);
  const byId = useMemo(() => new Map((all.data?.styles ?? []).map((s) => [s.id, s])), [all.data]);
  const d = now.data;
  const style = d?.style ?? null;

  return (
    <section className="card music">
      <h2>Now playing <span className="muted small">Drago's radio · the LED strip shows these colours in its “Music style” effect</span></h2>
      {now.error && <p className="error">{now.error}</p>}
      {d && !style && (
        <p className="muted">
          {d.stale ? `Drago hasn't reported for ${since(d.updated)}, so it's probably off or offline.`
            : d.paused ? `Paused${d.title ? `: ${d.title}` : ""}.`
            : "Nothing is playing. When Drago plays the radio, its music style and the strip's colours show here."}
        </p>
      )}
      {d && style && (
        <div className="music-now">
          <Lamp style={style} />
          <div className="music-info">
            <div className="music-title">{d.title || <em className="muted">No song title from this station</em>}</div>
            <div className="muted small">
              {[d.station && `Radio ${d.station}`, d.category, d.since && `playing for ${since(d.since)}`].filter(Boolean).join(" · ")}
            </div>
            <div className="music-style">
              <b>{style.label}</b> <span className="muted small">{d.matched ? MATCHED[d.matched] : ""}</span>
            </div>
            <Sequence style={style} />
          </div>
        </div>
      )}
      {d && d.history.length > 0 && (
        <>
          <h3>Recently played</h3>
          <ul className="music-history">
            {d.history.slice(0, 5).map((h) => {
              const s = h.style ? byId.get(h.style) : undefined;
              return (
                <li key={`${h.at}-${h.title}`}>
                  <span className="muted small num">{new Date(h.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                  <span className="music-song">{h.title || h.station || "—"}</span>
                  {s && <span className="music-tag"><Dots style={s} />{s.label}</span>}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {all.data && (
        <details className="music-styles">
          <summary>Colours for every style</summary>
          <table>
            <thead><tr><th>Style</th><th>Colours, one after the other</th></tr></thead>
            <tbody>
              {all.data.styles.map((s) => (
                <tr key={s.id} className={s.id === style?.id ? "selected" : ""}>
                  <td>{s.label}<div className="muted small">{secs(s.hold)} each · {secs(s.fade)} fade</div></td>
                  <td><Sequence style={s} bare /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

function since(t: number | null): string {
  if (!t) return "a while";
  const m = Math.max(0, Math.round((Date.now() / 1000 - t) / 60));
  return m < 1 ? "less than a minute" : m < 90 ? `${m} min` : `${Math.round(m / 60)} h`;
}

/** The colours in order, with their names: the sequence the strip repeats. */
function Sequence({ style, bare = false }: { style: MusicStyle; bare?: boolean }) {
  return (
    <div className="seq">
      {style.colors.map((c, i) => (
        <span key={c.name} className="seq-item">
          {i > 0 && <span className="seq-arrow" aria-hidden="true">→</span>}
          <span className="chip"><span className="swatch" style={{ background: css(c) }} aria-hidden="true" />{c.name}</span>
        </span>
      ))}
      <span className="seq-arrow" aria-label="then again from the first">↻</span>
      {!bare && <span className="muted small">each for {secs(style.hold)}, fading in {secs(style.fade)}</span>}
    </div>
  );
}

export function Dots({ style }: { style: MusicStyle }) {
  return (
    <span className="dots" aria-hidden="true">
      {style.colors.map((c) => <span key={c.name} style={{ background: css(c) }} />)}
    </span>
  );
}

/** A preview of the strip: the same colours, holds and fades (not in step with the real strip). */
function Lamp({ style }: { style: MusicStyle }) {
  const ref = useRef<HTMLDivElement>(null);
  const key = JSON.stringify([style.colors.map((c) => c.rgb), style.hold, style.fade]);
  useEffect(() => {
    const el = ref.current;
    const colors = style.colors.map(css);
    if (!el || !el.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (el) el.style.background = colors[0];
      return;
    }
    const step = style.hold + style.fade;
    const total = step * colors.length;
    const frames: Keyframe[] = [];
    colors.forEach((c, i) => {
      frames.push({ offset: (i * step) / total, background: c, easing: "linear" });
      frames.push({ offset: (i * step + style.hold) / total, background: c, easing: "ease-in-out" });
    });
    frames.push({ offset: 1, background: colors[0] });
    const animation = el.animate(frames, { duration: total * 1000, iterations: Infinity });
    return () => animation.cancel();
  }, [key]); // the colours and timings, not the object: a new poll with the same style keeps the animation
  return <div ref={ref} className="lamp" role="img" aria-label={`Preview of the strip: ${style.colors.map((c) => c.name).join(", ")}`} />;
}
