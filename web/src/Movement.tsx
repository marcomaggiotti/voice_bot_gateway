// How much of the live picture moves: now, and in the last minute. The camera's own number, which decides about an alert.
import { useEffect, useState } from "react";
import type { Frame } from "./useLive";

const SECONDS = 60, W = 600, H = 72;
export const percent = (value: number) => `${value.toFixed(1)}%`;

type Point = { ts: number; moved: number };

export default function Movement({ frame, live, armed }: { frame: Frame; live: boolean; armed: boolean | null }) {
  const [past, setPast] = useState<Point[]>([]);
  const { taken, motion } = frame;
  useEffect(() => {
    if (live && motion) setPast((old) => [...old.filter((p) => p.ts > taken - SECONDS && p.ts < taken), { ts: taken, moved: motion.moved }]);
  }, [taken, motion, live]);
  if (!motion) {
    return live ? <p className="muted small">How much moves is not known yet: the camera learns the scene for a few seconds, also after the light changed.
      If no number appears, update the sentinel on this Pi.</p> : null;
  }
  const { moved, needed } = motion, much = moved >= needed;
  const highest = Math.max(needed * 1.5, ...past.map((p) => p.moved)), y = (v: number) => H - (v / highest) * (H - 4);
  const most = Math.max(moved, ...past.map((p) => p.moved));
  return (
    <div className={live ? "movement" : "movement old"}>
      <div>
        <strong className="movement-now">{percent(moved)}</strong>
        <span className="small">of the picture moves{much && <strong> · enough for an alert</strong>}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Movement in the last minute, at most ${percent(most)}. An alert needs ${percent(needed)}.`}>
        {past.map((p) => {
          const top = y(Math.max(p.moved, highest / 100));
          return (
            <rect key={p.ts} x={W - ((taken - p.ts + 1) / SECONDS) * W} y={top} width={W / SECONDS - 2} height={H - top} className={p.moved >= needed ? "much" : undefined}>
              <title>{`${new Date(p.ts * 1000).toLocaleTimeString()}: ${percent(p.moved)}`}</title>
            </rect>
          );
        })}
        <line x1={0} x2={W} y1={y(needed)} y2={y(needed)} vectorEffect="non-scaling-stroke" />
      </svg>
      <p className="muted small">The last minute, at most {percent(most)}. The line is what an alert needs: {percent(needed)}.{armed === false && " Movement alerts are off."}</p>
    </div>
  );
}
