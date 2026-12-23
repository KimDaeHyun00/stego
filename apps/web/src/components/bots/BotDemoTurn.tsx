import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import { BotAvatar } from "./BotAvatar";
import { BotLiveText } from "./BotLiveText";

export interface DemoTurn {
  readonly id: string;
  readonly ask: string;
  readonly steps: ReadonlyArray<{ readonly mark: DotMatrixMark; readonly label: string }>;
}

const ASK_MS = 900;
const STEP_MS = 1500;
const RESULT_MS = 2600;
const LEAVE_MS = 450;

/**
 * One exchange acted out where a conversation is still empty: the ask, the bot at work on it, and
 * the result. The next one follows by itself. It is a picture, so nothing in it can be reached.
 */
export function BotDemoTurn({
  hue,
  turn,
  onEnd,
}: {
  readonly hue: number;
  readonly turn: DemoTurn;
  readonly onEnd: () => void;
}) {
  const gt = useGT();
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  // The turn it counts for, so a turn that was swapped in starts over.
  const [progress, setProgress] = useState({ id: turn.id, beat: 0 });
  const beat = progress.id === turn.id ? progress.beat : 0;
  const last = turn.steps.length + 1;
  const leaving = beat > last;
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- a timer is what turns the pages of the demo
  useEffect(() => {
    if (still) return;
    const ms = beat === 0 ? ASK_MS : beat < last ? STEP_MS : beat === last ? RESULT_MS : LEAVE_MS;
    const timer = setTimeout(() => {
      if (beat > last) onEnd();
      else setProgress({ id: turn.id, beat: beat + 1 });
    }, ms);
    return () => clearTimeout(timer);
  }, [still, beat, last, turn.id, onEnd]);
  const step = still ? turn.steps[0] : turn.steps[beat - 1];
  const finished = !still && beat >= last;
  return (
    <div
      aria-hidden
      inert
      data-leaving={leaving || undefined}
      className="flex h-22 w-full max-w-md flex-col gap-3 opacity-80 transition-[opacity,translate] duration-450 ease-drawer select-none data-leaving:-translate-y-2 data-leaving:opacity-0 motion-reduce:transition-none"
    >
      <span
        key={turn.id}
        className="max-w-[85%] min-w-0 origin-bottom-right self-end truncate rounded-2xl rounded-ee-md bg-message px-3.5 py-2 text-sm leading-5 text-message-foreground transition-[opacity,translate,scale] duration-450 ease-spring starting:translate-y-3 starting:scale-95 starting:opacity-0 motion-reduce:transition-none"
      >
        {turn.ask}
      </span>
      {step === undefined && !finished ? null : (
        <span className="flex min-w-0 items-center gap-2.5 transition-opacity duration-300 starting:opacity-0 motion-reduce:transition-none">
          <BotAvatar hue={hue} face={finished ? "happy" : "working"} className="size-7" />
          <span
            ref={observeVisibleAnimation}
            className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
          >
            <DotMatrix mark={finished ? "done" : step!.mark} />
            <span
              key={finished ? "result" : step!.label}
              className={cn("min-w-0 truncate motion-safe:animate-label-in")}
            >
              {finished ? (
                gt({ context: "bot task outcome" })`Verified`
              ) : (
                <BotLiveText className="truncate">{step!.label}</BotLiveText>
              )}
            </span>
          </span>
        </span>
      )}
    </div>
  );
}
