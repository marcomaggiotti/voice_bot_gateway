// The large view of one photo or alert, over the page, and the photo in it as the detection program saw it: upright.
import { ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Box, Point, ThingKind } from "./api";

export type Steps = { position?: string; onNewer?: () => void; onOlder?: () => void; onClose: () => void };

/** The user types, or is on something that has another use for the keys. */
export const isTyping = ({ target }: KeyboardEvent) =>
  target instanceof Element && !!target.closest("video, .spark, textarea, select, input:not([type=checkbox])");
const percent = (part: number) => `${part * 100}%`;

/** The arrow keys go on to the next one. Without `onNewer` or `onOlder` there is none in that direction. `onEscape`: true when the key ended
 * something else first. */
export default function LargeView({ label, title, position, className = "", onNewer, onOlder, onClose, onEscape, children }: Steps & {
  label: string; title: ReactNode; className?: string; onEscape?: () => boolean; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []); // before a clip in it takes the focus
  useLayoutEffect(() => { // at once, so that no key is lost right after a picture appears
    const key = (e: KeyboardEvent) => { // not on the dialog: a button that gets disabled loses the focus
      if (isTyping(e)) return;
      if (e.key === "ArrowLeft") onNewer?.();
      if (e.key === "ArrowRight") onOlder?.();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onNewer, onOlder]);
  return (
    <dialog ref={dialog} className={`alert-dialog ${className}`} aria-label={label} onClose={onClose}
            onCancel={(e) => { if (onEscape?.()) e.preventDefault(); }}
            onMouseDown={(e) => { if (e.target === dialog.current) dialog.current.close(); }}>
      <header>
        <h2>{title}{position && <span className="muted small"> {position}</span>}</h2>
        <button className="ghost" disabled={!onNewer} onClick={onNewer} aria-label="Newer">←</button>
        <button className="ghost" disabled={!onOlder} onClick={onOlder} aria-label="Older">→</button>
        <button onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {children}
    </dialog>
  );
}

/** Turned clockwise by `rotate`: outlines and boxes only fit then. `over`: these, as soon as the photo is there. */
export function Upright({ src, rotate, alt, waiting, over, children }: {
  src: string; rotate: number; alt: string; waiting: boolean; over?: ReactNode; children?: ReactNode;
}) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="nophoto">Photo not uploaded yet</span>;
  const { w, h } = size ?? { w: 4, h: 3 }, sideways = rotate % 180 !== 0;
  const ratio = sideways ? h / w : w / h;
  return (
    <div className={waiting || !size ? "photo-frame waiting" : "photo-frame"} style={{ aspectRatio: ratio, width: `min(100%, ${72 * ratio}vh)` }}>
      <img src={src} alt={alt} onError={() => setFailed(true)}
           onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
           style={{ width: sideways ? percent(w / h) : "100%", height: sideways ? percent(h / w) : "100%", transform: `translate(-50%, -50%) rotate(${rotate}deg)` }} />
      {size && over}
      {children}
    </div>
  );
}

export const COLOURS: Record<ThingKind, string> = { person: "#c62828", pet: "#1b7a3a", other: "#1f63b0" }; // white text is readable on each
/** Something in the photo with its outline, or with its box when there is none. */
export type Mark = { key: string; kind: ThingKind; box: Box; outline: Point[]; label: string; className?: string };

/** `onPick`: with the mouse or a finger. For the keyboard, the page has a list of them beside the photo. */
export function Marks({ marks, onPick }: { marks: Mark[]; onPick?: (key: string) => void }) {
  return (
    <>
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true" className={onPick && "pick-marks"}>
        {marks.map(({ key, kind, box: [l, t, r, b], outline, className }) => (
          <polygon key={key} points={(outline.length ? outline : [[l, t], [r, t], [r, b], [l, b]]).map((p) => p.join()).join(" ")} className={className}
                   stroke={COLOURS[kind]} fill={COLOURS[kind]} fillOpacity={outline.length ? .3 : 0} onClick={onPick && (() => onPick(key))} />
        ))}
      </svg>
      {marks.map(({ key, kind, box: [l, t, r], label, className = "" }) => { // to the left of the box's right side when there is little room on its right
        const late = l > .7;
        return <span key={key} className={`photo-label ${late ? "left" : ""} ${className}`} aria-hidden="true" onClick={onPick && (() => onPick(key))}
                     style={{ left: percent(late ? r : l), top: percent(Math.min(t, .95)), background: COLOURS[kind] }}>{label}</span>;
      })}
    </>
  );
}
