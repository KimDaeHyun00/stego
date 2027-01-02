import type { CSSProperties } from "react";

import feltInk from "~/assets/bots/felt-ink.webp";
import feltIvory from "~/assets/bots/felt-ivory.webp";
import feltMarks from "~/assets/bots/felt-marks.webp";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import type { BotActivity } from "~/state/bots";
import { botCharacter } from "./botCharacters";

import "./BotAvatar.css";

const expressions = {
  working: 11,
  switching: 12,
  asking: 9,
  cooldown: 13,
  blocked: 16,
  happy: 3,
  thinking: 10,
  failed: 17,
  sleeping: 15,
} as const;
export type BotFace = "idle" | keyof typeof expressions;
const markPoses = [8, 9, 10, 15, 19, 20, 24];

function useBotFace(activity: BotActivity | undefined, switched: boolean): BotFace {
  const latest = activity?.latest ?? null;
  const failure =
    latest?.status === "failed" && latest.failureDetail?.class === "usage_limit"
      ? latest.failureDetail
      : null;
  const recent =
    latest?.status === "done" &&
    (latest.outcome === "verified" || latest.kind === "chat") &&
    latest.completedAt
      ? Date.parse(latest.completedAt) + 5000
      : null;
  const deadline = failure?.resetAt ? Date.parse(failure.resetAt) : recent;
  const passed = useDeadlinePassed(deadline);
  if (switched) return "switching";
  if (activity?.pending ?? activity?.hire) return "asking";
  if (activity?.working) {
    if (activity.current?.failureDetail) return "cooldown";
    return latest?.status === "planning" ? "thinking" : "working";
  }
  if (failure !== null) return deadline === null ? "blocked" : passed ? "idle" : "cooldown";
  if (latest?.status === "failed") return "failed";
  return recent !== null && !passed ? "happy" : "idle";
}

export function BotAvatar({
  hue,
  className,
  activity,
  face: givenFace,
  switched = false,
  still = false,
  large = false,
}: {
  readonly hue: number;
  readonly className?: string | undefined;
  readonly activity?: BotActivity | undefined;
  /** Set where no live activity decides it: a swarm worker, or a bot put away. */
  readonly face?: BotFace | undefined;
  readonly switched?: boolean;
  readonly still?: boolean;
  readonly large?: boolean;
}) {
  const character = botCharacter(hue);
  const activityFace = useBotFace(activity, switched);
  const face = givenFace ?? activityFace;
  const pose = face === "idle" ? character.rest : expressions[face];
  const flattened = still && face === "idle" && !large;
  // Beside a small face a status mark says the same thing legibly.
  const marker = large ? markPoses.indexOf(pose) : -1;
  const thinking = pose === 10;
  const markX = thinking
    ? Math.min(99 - character.width * 0.313, character.x + character.width * 0.385)
    : character.markX;
  const markY = Math.max(
    character.width * (thinking ? 0.318 : 0.255) + 1,
    character.markY + (thinking ? character.width * 0.095 : 0),
  );
  return (
    <span
      ref={still ? undefined : observeVisibleAnimation}
      aria-hidden="true"
      className={cn("relative inline-block size-6 shrink-0 select-none", className)}
      data-bot-avatar
      data-face={face}
      data-pose={pose}
      data-still={still || undefined}
      data-large={large || undefined}
      style={{ "--bot-offset": `${-(hue % 53) / 10}s` } as CSSProperties}
    >
      <span data-body="" className="absolute inset-0 block">
        <img
          alt=""
          draggable={false}
          src={flattened ? character.thumb : character.src}
          className="pointer-events-none size-full"
          // Markdown puts every picture on the line of text, which a class cannot undo.
          style={{ display: "block" }}
        />
        {flattened ? null : (
          <>
            <span
              data-eyes=""
              className="pointer-events-none absolute block aspect-[10/9] -translate-x-1/2 -translate-y-1/2"
              style={{
                left: `${character.x}%`,
                top: `${character.y}%`,
                width: `${character.width}%`,
              }}
            >
              <span data-gaze="" className="block size-full">
                <span
                  data-blink=""
                  className="block size-full"
                  style={{
                    backgroundImage: `url(${character.ink ? feltInk : feltIvory})`,
                    backgroundSize: "600% 400%",
                    backgroundPosition: `${((pose - 1) % 6) * 20}% ${(Math.floor((pose - 1) / 6) * 100) / 3}%`,
                  }}
                />
              </span>
            </span>
            {marker >= 0 ? (
              <span
                className="pointer-events-none absolute block aspect-[2/1] -translate-x-1/2 -translate-y-full"
                style={{
                  left: `${markX}%`,
                  top: `${markY}%`,
                  width: `${character.width * 0.72}%`,
                }}
              >
                <span
                  key={marker}
                  data-mark=""
                  className="block size-full"
                  style={{
                    backgroundSize: "700% 100%",
                    backgroundImage: `url(${feltMarks})`,
                    backgroundPosition: `${(marker * 100) / 6}% 0%`,
                  }}
                />
              </span>
            ) : null}
          </>
        )}
      </span>
    </span>
  );
}
