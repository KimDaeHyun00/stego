import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";

/** A line between two places, in pixels. It leaves and arrives level, whatever lies between. */
export interface FlowLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** The line as an SVG path. `flow-over` in index.css is the same bend, written as an easing. */
export function flowLinePath({ x1, y1, x2, y2 }: FlowLine) {
  const middle = (x1 + x2) / 2;
  return `M${x1} ${y1}C${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`;
}

/**
 * Something handed along a line, again and again. Put it beside the drawn line, in an element that
 * `observeVisibleAnimation` watches: it only moves on screen, and with reduced motion it is not there.
 */
export function FlowDot({
  line,
  delay = 0,
  small = false,
  className,
  onTripEnd,
}: {
  readonly line: FlowLine;
  /** Milliseconds, so that several of them do not leave together. */
  readonly delay?: number;
  readonly small?: boolean;
  readonly className?: string;
  readonly onTripEnd?: () => void;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flow-dot absolute rounded-full",
        small ? "-top-0.75 -left-0.75 size-1.5" : "-top-1 -left-1 size-2",
        className,
      )}
      style={
        {
          "--flow-x1": `${line.x1}px`,
          "--flow-y1": `${line.y1}px`,
          "--flow-x2": `${line.x2}px`,
          "--flow-y2": `${line.y2}px`,
          animationDelay: `${delay}ms`,
        } as CSSProperties
      }
      onAnimationIteration={(event) => {
        if (event.animationName === "flow-across") onTripEnd?.();
      }}
    />
  );
}
