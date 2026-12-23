import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import type { SwarmJobState, SwarmPhase, SwarmStageId, SwarmStageState } from "./botSwarmRun.logic";

const phaseMarks: Record<SwarmPhase, DotMatrixMark> = {
  planning: "writing",
  asking: "approve",
  working: "team",
  reviewing: "scanning",
  merging: "merging",
  paused: "paused",
  done: "done",
  problem: "problem",
  finished: "done",
  stopped: "stopped",
  cancelled: "cancelled",
};

const stageMarks: Record<SwarmStageId, DotMatrixMark> = {
  plan: "writing",
  approve: "approve",
  work: "team",
  review: "scanning",
  merge: "merging",
};

const stageStateMarks: Record<Exclude<SwarmStageState, "active">, DotMatrixMark> = {
  todo: "idle",
  asking: "approve",
  paused: "paused",
  done: "done",
  failed: "failed",
  declined: "stopped",
  stopped: "stopped",
};

const jobMarks: Record<Exclude<SwarmJobState, "planned">, DotMatrixMark> = {
  waiting: "queued",
  working: "working",
  held: "paused",
  done: "done",
  failed: "failed",
  blocked: "stopped",
  cut: "stopped",
  dropped: "cancelled",
};

/** Where a run is. Every phase under way moves in its own way, so a list can be read at a glance. */
export function SwarmPhaseMark({
  phase,
  className,
}: {
  readonly phase: SwarmPhase;
  readonly className?: string;
}) {
  return (
    <DotMatrix
      mark={phaseMarks[phase]}
      className={cn(
        phase === "paused" && "text-warning-foreground",
        phase === "finished" && "text-muted-foreground",
        className,
      )}
    />
  );
}

/** A stage of a run. One that is behind it is quiet: what matters is where the run is now. */
export function SwarmStageMark({
  id,
  state,
}: {
  readonly id: SwarmStageId;
  readonly state: SwarmStageState;
}) {
  return (
    <DotMatrix
      mark={
        state === "active"
          ? stageMarks[id]
          : id === "merge" && state === "asking"
            ? "problem"
            : stageStateMarks[state]
      }
      className={cn(
        state === "paused" && "text-warning-foreground",
        state === "done" && "text-muted-foreground",
      )}
    />
  );
}

/** A job that is only planned has nothing to show yet. */
export function SwarmJobMark({ state }: { readonly state: SwarmJobState }) {
  return state === "planned" ? null : <DotMatrix mark={jobMarks[state]} />;
}

/** The phase in a word, keyed so a new one rises into place. It has a color when it needs someone. */
export function SwarmPhaseWord({
  phase,
  children,
}: {
  readonly phase: SwarmPhase;
  readonly children: ReactNode;
}) {
  return (
    <span
      key={phase}
      className={cn(
        "shrink-0 motion-safe:animate-label-in",
        (phase === "asking" || phase === "paused" || phase === "problem") &&
          "text-warning-foreground",
      )}
    >
      {children}
    </span>
  );
}
