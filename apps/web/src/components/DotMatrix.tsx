import { useState, type CSSProperties } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { dotMatrixStrip, type DotMatrixMark } from "./dotMatrix.logic";

import "./DotMatrix.css";

const tones: Record<DotMatrixMark, string> = {
  working: "text-bot",
  thinking: "text-bot",
  writing: "text-bot",
  scanning: "text-bot",
  running: "text-bot",
  team: "text-bot",
  merging: "text-bot",
  connecting: "text-bot",
  approve: "text-warning-foreground",
  answer: "text-info-foreground",
  queued: "text-muted-foreground",
  scheduled: "text-muted-foreground",
  paused: "text-muted-foreground",
  done: "text-success-foreground",
  failed: "text-error-foreground",
  problem: "text-warning-foreground",
  stopped: "text-muted-foreground",
  cancelled: "text-muted-foreground",
  resting: "text-muted-foreground",
  idle: "text-muted-foreground",
};

/**
 * How something stands, as a field of five by five dots: every state has a motion of its own, and
 * one that is over draws itself and rests. It says nothing to assistive technology, so put the
 * state in words beside it. The size is one dot to a pixel grid at 16px and its multiples.
 */
export function DotMatrix({
  mark,
  still = false,
  className,
}: {
  readonly mark: DotMatrixMark;
  /** Holds one frame: what the mark stands for is not going on right now. */
  readonly still?: boolean;
  readonly className?: string | undefined;
}) {
  // What was already over when it came on screen does not draw itself again.
  const [first] = useState(mark);
  const strip = dotMatrixStrip(mark);
  return (
    <span
      key={mark}
      ref={strip.loops && !still ? observeVisibleAnimation : undefined}
      aria-hidden
      data-slot="dot-matrix"
      data-mark={mark}
      data-plays={strip.loops ? (still ? "still" : "loop") : mark === first ? "rest" : "once"}
      className={cn("size-4 shrink-0", tones[mark], className)}
      style={
        {
          "--dots": strip.image,
          "--dots-frames": strip.frames,
          "--dots-still": strip.still,
          "--dots-time": `${strip.ms}ms`,
        } as CSSProperties
      }
    />
  );
}
