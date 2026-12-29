import type { OrchestrationV2PlanStep } from "@stego-dev/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { useLayoutEffect, useRef } from "react";

import { cn } from "~/lib/utils";
import { formatCompactDuration } from "../timestampFormat";
import { DotMatrix } from "./DotMatrix";
import type { DotMatrixMark } from "./dotMatrix.logic";

export type TaskStep = Pick<OrchestrationV2PlanStep, "id" | "text" | "status" | "durationMs">;

const STATUS_LABEL = {
  pending: msg({ context: "task step that has not started" })`Pending`,
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<TaskStep["status"], string | Msg>;

const STATUS_MARK = {
  pending: "idle",
  running: "working",
  completed: "done",
} satisfies Record<TaskStep["status"], DotMatrixMark>;

export const doneTaskSteps = (steps: ReadonlyArray<TaskStep>): number =>
  steps.filter((step) => step.status === "completed").length;

/** What the agent is on, or what comes next. Null once everything is done. */
export const currentTaskStep = (steps: ReadonlyArray<TaskStep>): TaskStep | null =>
  steps.find((step) => step.status === "running") ??
  steps.find((step) => step.status === "pending") ??
  null;

/** How far a list of steps is, as one piece of a bar for each of them. */
export function TaskProgress({
  steps,
  className,
}: {
  readonly steps: ReadonlyArray<TaskStep>;
  /** Placement only. */
  readonly className?: string;
}) {
  const gt = useGT();
  const done = doneTaskSteps(steps);
  return (
    <span
      role="progressbar"
      aria-label={gt`Tasks`}
      aria-valuemin={0}
      aria-valuemax={steps.length}
      aria-valuenow={done}
      aria-valuetext={gt`${{ done }} of ${{ total: steps.length }} done`}
      className={cn("flex h-1 min-w-0 gap-0.5", className)}
    >
      {steps.map((step) => (
        <span
          key={step.id}
          className={cn(
            "min-w-0 flex-1 rounded-full transition-colors duration-500 motion-reduce:transition-none forced-colors:border",
            step.status === "completed"
              ? "bg-bot forced-colors:bg-[Highlight]"
              : step.status === "running"
                ? "bg-bot/40"
                : "bg-foreground/12",
          )}
        />
      ))}
    </span>
  );
}

/**
 * The steps of a piece of work in order, each with how it stands, along the line that joins them.
 * Where the caller makes the list scroll, the step at work stays in view.
 */
export function TaskSteps({
  steps,
  size = "sm",
  className,
}: {
  readonly steps: ReadonlyArray<TaskStep>;
  readonly size?: "sm" | "md";
  /** Placement and the room to scroll in only. */
  readonly className?: string;
}) {
  const m = useMessages();
  const listRef = useRef<HTMLOListElement>(null);
  const runningId = steps.find((step) => step.status === "running")?.id;
  const open = steps.some((step) => step.status !== "completed");
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- scrolls the list's own DOM node when the agent moves on to another step
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>("[aria-current='step']");
    if (runningId === undefined || !list || !row) return;
    const above = row.offsetTop < list.scrollTop;
    const below = row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight;
    if (above || below) list.scrollTop = row.offsetTop - list.clientHeight / 3;
  }, [runningId]);
  return (
    <ol
      ref={listRef}
      role="list"
      className={cn("relative flex min-w-0 flex-col overflow-y-auto overscroll-contain", className)}
    >
      {steps.map((step) => (
        <li
          key={step.id}
          aria-current={step.status === "running" ? "step" : undefined}
          className={cn(
            "relative flex min-w-0 shrink-0 items-start gap-2.5 rounded-lg px-2.5",
            // From just under its mark to just above the next one.
            "not-last:before:absolute not-last:before:start-4.5 not-last:before:w-px",
            size === "sm"
              ? "py-1.75 text-xs/4.5 not-last:before:top-6.5 not-last:before:-bottom-1.5"
              : "py-2 text-sm/5 not-last:before:top-7 not-last:before:-bottom-2",
            step.status === "completed"
              ? "not-last:before:bg-foreground/25"
              : "not-last:before:bg-foreground/12",
            step.status === "running" && "bg-foreground/5",
          )}
        >
          <DotMatrix
            mark={STATUS_MARK[step.status]}
            className={cn(
              size === "sm" ? "mt-px" : "mt-0.5",
              // Done by the agent's own word. Green is for what a check has shown.
              step.status === "completed" && "text-muted-foreground",
            )}
          />
          <span
            className={cn(
              "min-w-0 flex-1 wrap-anywhere",
              step.status === "running"
                ? "font-medium text-foreground"
                : // What is behind steps back while there is still something ahead.
                  step.status === "completed" && open
                  ? "text-muted-foreground"
                  : "text-foreground/85",
            )}
          >
            <span className="sr-only">{m(STATUS_LABEL[step.status])}: </span>
            {step.text}
          </span>
          {step.durationMs === undefined ? null : (
            <span className="shrink-0 text-2xs/4.5 text-muted-foreground tabular-nums">
              {formatCompactDuration(step.durationMs, m)}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}
