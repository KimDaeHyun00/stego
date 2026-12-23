import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { STEGO_MARK_RUNS } from "./StegoMark";

import "./StegoFigure.css";

/** The mark without the room around it, so its feet end the box. */
const TOP = 3;
const PLATES_END = 8;

/** The three plates, row by row. `at` counts from the first plate's foot to the last one's tip. */
const PLATE_ROWS = STEGO_MARK_RUNS.filter(([, y]) => y < PLATES_END).map(([x, y, wide]) => ({
  from: x,
  row: y - TOP,
  wide,
  at: Math.floor((x - 6) / 4) * 22 + (PLATES_END - 1 - y) * 7,
}));

/**
 * Stego itself, in whole pixels, its plates taking in the light one after the other: quickly while
 * something is `busy`, slowly while it has nothing to do but stand there.
 */
export function StegoFigure({
  busy = false,
  className,
}: {
  readonly busy?: boolean;
  readonly className?: string;
}) {
  return (
    <div
      ref={observeVisibleAnimation}
      aria-hidden
      data-slot="stego-figure"
      data-busy={busy || undefined}
      className={cn("shrink-0", className)}
    >
      <svg viewBox={`0 ${TOP} 23 17`} shapeRendering="crispEdges">
        {STEGO_MARK_RUNS.map(([x, y, width]) => (
          <rect key={`${x}:${y}`} x={x} y={y} width={width} height={1} />
        ))}
      </svg>
      {PLATE_ROWS.map(({ from, row, wide, at }) => (
        <i
          key={`${from}:${row}`}
          style={{ "--from": from, "--row": row, "--wide": wide, "--at": at } as CSSProperties}
        />
      ))}
    </div>
  );
}
