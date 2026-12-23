import {
  workflowRunState,
  type WorkflowRunNode,
  type WorkflowRunTone,
} from "@stego-dev/client-runtime/workflows";
import { useGT, useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";

const SLOTS = 8;
// Past this long without a change, a run that says it is working is worth a second look.
const QUIET_MS = 15 * 60_000;

// Colour says what is live, so done is quiet. A paused run waits for somebody; the step that failed
// is the red one.
const MARK_TONE: Partial<Record<DotMatrixMark, string>> = {
  paused: "text-warning-foreground",
  done: "text-muted-foreground",
};

/** How a run or one of its steps stands, in the marks the rest of the app uses for it. */
export function WorkflowMark({
  mark,
  className,
}: {
  readonly mark: DotMatrixMark;
  readonly className?: string;
}) {
  return <DotMatrix mark={mark} className={cn(MARK_TONE[mark], className)} />;
}

/** The mark that goes with the word `workflowRunState` has for a run. */
export function workflowRunMark({ run }: WorkflowRunNode, tone: WorkflowRunTone): DotMatrixMark {
  switch (tone) {
    case "input":
      return "approve";
    case "working":
      return "working";
    case "failed":
      return "paused";
    case "done":
      return "done";
    case "quiet":
      if (run.status === "waiting") {
        return run.detail?.startsWith("sleep ") ? "scheduled" : "queued";
      }
      return run.status === "stopped" ? "stopped" : "cancelled";
  }
}

export const WORKFLOW_TONE_TEXT: Record<WorkflowRunTone, string> = {
  input: "text-warning-foreground",
  // The tone of a run that paused because a step failed.
  failed: "text-warning-foreground",
  working: "text-foreground",
  quiet: "text-muted-foreground",
  done: "text-muted-foreground",
};

/** How far a run has come, in small dots: one for each step that is over, then the one it is on. */
export function WorkflowRunTrack({
  node,
  className,
}: {
  readonly node: WorkflowRunNode;
  readonly className?: string;
}) {
  const ended = node.run.endedAt !== null;
  const filled = Math.min(node.run.progress?.done ?? 0, ended ? SLOTS : SLOTS - 1);
  return (
    <span aria-hidden className={cn("flex w-14 shrink-0 items-center justify-between", className)}>
      {Array.from({ length: SLOTS }, (_, index) => (
        <span
          key={index}
          className={cn(
            "size-1 rounded-full",
            index < filled
              ? "bg-foreground/45"
              : !ended && index === filled
                ? "bg-foreground"
                : "bg-foreground/12",
          )}
        />
      ))}
    </span>
  );
}

/**
 * What a run is doing, in a few words, and since when: the step it is on while it works, else its
 * state. The time is when that began, so a row says each age once.
 */
export function useWorkflowRunPhase(
  node: WorkflowRunNode,
  nowMs: number,
): {
  readonly text: string;
  readonly tone: WorkflowRunTone;
  readonly mark: DotMatrixMark;
  readonly since: string;
} {
  const gt = useGT();
  const m = useMessages();
  const { run } = node;
  const state = workflowRunState(node, m);
  const ended = run.endedAt !== null;
  const step = run.progress?.step ?? null;
  // Only while it works: a queued or sleeping run says so, not the step it last ran.
  const onStep = !ended && step !== null && state.tone === "working";
  // Quiet since the run last changed or its current step began, whichever is later.
  const changedMs = Math.max(
    Date.parse(run.updatedAt),
    step === null ? 0 : Date.parse(step.startedAt),
  );
  const stalled = !ended && state.tone === "working" && nowMs - changedMs > QUIET_MS;
  const text = onStep ? step.name.replaceAll(/[-_]/g, " ") : state.word;
  return {
    text: stalled ? `${text} · ${gt`may be stalled`}` : text,
    tone: stalled ? "input" : state.tone,
    // Work that may have stopped does not go on moving.
    mark: stalled ? "problem" : workflowRunMark(node, state.tone),
    since: ended ? (run.endedAt ?? run.updatedAt) : onStep ? step.startedAt : run.updatedAt,
  };
}
