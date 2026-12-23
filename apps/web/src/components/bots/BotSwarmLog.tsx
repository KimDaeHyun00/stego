import { workflowStepTime } from "@stego-dev/client-runtime/workflows";
import type { EnvironmentId, WorkflowStep } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon } from "lucide-react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { WorkElapsed } from "./BotLiveTurn";
import { useOpenSwarmThread } from "./BotSwarmJobs";
import { swarmStepWords } from "./botSwarmRun.logic";
import { masterSwarmStepRole, swarmJobIdFromStepName } from "./masterSwarm.logic";

function useStepWord(): (name: string) => string {
  const gt = useGT();
  return (name) => {
    switch (masterSwarmStepRole(name)) {
      case "planner":
        return gt`Planner`;
      case "validation":
        return gt`Plan validation`;
      case "approval":
        return gt`Plan approval`;
      case "dispatch":
        return gt`Dispatch`;
      case "job":
        return swarmJobIdFromStepName(name) ?? name;
      case "step": {
        const [kind, rest = ""] = name.split(/\/(.*)/s);
        if (kind === "candidate") return gt`Branches combined for review ${{ number: rest }}`;
        if (kind === "review") return gt`Review ${{ number: rest }}`;
        if (kind === "correct") {
          return gt`Corrections by ${{ job: swarmJobIdFromStepName(`dispatch/job/${rest}`) ?? rest }}`;
        }
        if (name === "integrate") return gt`Integration`;
        return name;
      }
    }
  };
}

function LogRow({
  step,
  environmentId,
}: {
  readonly step: WorkflowStep;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const openThread = useOpenSwarmThread(environmentId);
  const word = useStepWord()(step.name);
  // A job's report is on its own row above; what the planner and the reviewer said is only here.
  const said =
    step.kind === "agent" && step.status === "completed" && masterSwarmStepRole(step.name) !== "job"
      ? swarmStepWords(step)
      : null;
  return (
    <li
      id={`swarm-step-${step.name}`}
      className="flex min-h-9 min-w-0 list-none items-center gap-2.5 py-1 ps-3 pe-2"
    >
      <DotMatrix
        mark={
          step.status === "failed"
            ? "failed"
            : step.status === "completed"
              ? "done"
              : step.kind === "queue"
                ? "queued"
                : "working"
        }
        className={step.status === "completed" ? "text-muted-foreground" : undefined}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs leading-5 text-foreground">{word}</span>
        {step.status === "failed" && step.detail !== null ? (
          <span className="text-xs leading-5 wrap-anywhere text-error-foreground">
            {step.detail}
          </span>
        ) : null}
        {said === null ? null : (
          <span className="line-clamp-3 text-xs leading-5 wrap-anywhere text-muted-foreground">
            {said}
          </span>
        )}
      </span>
      {step.attempts > 1 ? (
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {gt`try ${{ attempts: step.attempts }}`}
        </span>
      ) : null}
      {step.endedAt === null ? (
        <WorkElapsed startedAt={step.startedAt} environmentId={environmentId} />
      ) : (
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {workflowStepTime(
            Math.max(0, Date.parse(step.endedAt) - Date.parse(step.startedAt)),
            messages,
            locale,
          )}
        </span>
      )}
      {step.threadId === null ? (
        <span aria-hidden className="size-6 shrink-0" />
      ) : (
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Evidence for ${{ step: word }}`}
              onClick={() => openThread(step)}
            />
          }
          label={gt`Open its thread`}
        >
          <ArrowUpRightIcon />
        </SharedTooltipTrigger>
      )}
    </li>
  );
}

/** The engine's own record, for whoever wants to check it: every step with its time and thread. */
export function BotSwarmLog({
  steps,
  environmentId,
}: {
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly environmentId: EnvironmentId;
}) {
  // A place in line is worth a row only while someone waits in it.
  const shown = steps.filter((step) => step.kind !== "queue" || step.status !== "completed");
  if (shown.length === 0) return null;
  return (
    <Collapsible className="min-w-0">
      <CollapsibleTrigger
        render={
          <button
            type="button"
            className="group/log flex min-h-9 items-center gap-1.5 rounded-lg px-1 text-xs font-medium text-muted-foreground outline-hidden transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none pointer-coarse:min-h-11"
          />
        }
      >
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 -rotate-90 transition-transform duration-250 ease-drawer group-data-panel-open/log:rotate-0 motion-reduce:transition-none"
        />
        <T>Every step</T>
        <span className="tabular-nums">{shown.length}</span>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ol className="mt-1 flex min-w-0 flex-col divide-y divide-border/60 overflow-clip glass-panel rounded-xl">
          {shown.map((step) => (
            <LogRow key={step.name} step={step} environmentId={environmentId} />
          ))}
        </ol>
      </CollapsiblePanel>
    </Collapsible>
  );
}
