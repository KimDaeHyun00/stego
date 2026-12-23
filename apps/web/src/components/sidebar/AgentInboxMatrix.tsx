import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

const MATRIX_SIZE = 18;
const MATRIX_DOTS: ReadonlyArray<{
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly opacity: number;
}> = [
  { cx: 4, cy: 4, r: 1.5, opacity: 1 },
  { cx: 9, cy: 4, r: 1.24, opacity: 0.88 },
  { cx: 14, cy: 4, r: 0.98, opacity: 0.76 },
  { cx: 4, cy: 9, r: 1.24, opacity: 0.9 },
  { cx: 9, cy: 9, r: 1.1, opacity: 0.82 },
  { cx: 14, cy: 9, r: 0.92, opacity: 0.7 },
  { cx: 4, cy: 14, r: 0.98, opacity: 0.78 },
  { cx: 9, cy: 14, r: 0.9, opacity: 0.7 },
  { cx: 14, cy: 14, r: 0.78, opacity: 0.58 },
];

// The wave crosses corner to corner, so the dots of one diagonal swell together.
const MATRIX_DIAGONALS = [0, 1, 2, 3, 4].map((step) => ({
  step,
  dots: MATRIX_DOTS.filter((dot) => dot.cx + dot.cy === 8 + step * 5),
}));

/** The inbox's mark, a field of dots. While agents are at work, a wave keeps crossing it. */
export function AgentInboxMatrix({
  live = false,
  className,
}: {
  readonly live?: boolean;
  readonly className?: string;
}) {
  return (
    <span
      ref={live ? observeVisibleAnimation : undefined}
      aria-hidden
      data-agent-inbox-live={live || undefined}
      className={cn("relative block size-4.5 shrink-0", className)}
    >
      <svg
        className="block size-full"
        fill="currentColor"
        focusable="false"
        viewBox={`0 0 ${MATRIX_SIZE} ${MATRIX_SIZE}`}
      >
        {MATRIX_DOTS.map((dot) => (
          <circle
            key={`${dot.cx}:${dot.cy}`}
            cx={dot.cx}
            cy={dot.cy}
            fillOpacity={dot.opacity}
            r={dot.r}
          />
        ))}
      </svg>
      {live
        ? MATRIX_DIAGONALS.map(({ step, dots }) => (
            <svg
              key={step}
              className="matrix-wave absolute inset-0 size-full"
              fill="currentColor"
              focusable="false"
              style={{ "--matrix-step": step } as CSSProperties}
              viewBox={`0 0 ${MATRIX_SIZE} ${MATRIX_SIZE}`}
            >
              {dots.map((dot) => (
                <circle key={dot.cx} cx={dot.cx} cy={dot.cy} r={dot.r * 1.65} />
              ))}
            </svg>
          ))
        : null}
    </span>
  );
}
