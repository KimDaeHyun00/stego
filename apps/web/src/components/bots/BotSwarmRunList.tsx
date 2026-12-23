import type { WorkflowQuestion, WorkflowRun } from "@stego-dev/contracts";
import { T, part, plural, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";

import { useListMotion } from "~/hooks/useListMotion";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { formatCompactRelativeTime } from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { SlidingHighlight } from "../SlidingHighlight";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { SwarmPhaseMark, SwarmPhaseWord } from "./BotSwarmPhase";
import { swarmCurrentStep, swarmEnding, swarmPhase, type SwarmPhase } from "./botSwarmRun.logic";
import {
  masterSwarmDisplayTitle,
  readSwarmPlanData,
  readSwarmRunIntegration,
  readSwarmRunJobCounts,
  swarmJobIdFromStepName,
} from "./masterSwarm.logic";
import {
  useSwarmCountsText,
  useSwarmEndingText,
  useSwarmIntegrationText,
  useSwarmPhaseWord,
} from "./useSwarmWords";

/** The list's own key for the page that starts a swarm; a run id is never empty. */
export const NEW_SWARM_KEY = "new";

const rowClassName =
  "relative flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-start outline-hidden transition-colors duration-150 not-aria-current:hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none";

/** What is worth knowing about a run besides its phase, in a few words. */
function useRunLine(): (
  run: WorkflowRun,
  phase: SwarmPhase,
  question: WorkflowQuestion | null,
) => string | null {
  const gt = useGT();
  const countsText = useSwarmCountsText();
  const integrationText = useSwarmIntegrationText();
  const endingText = useSwarmEndingText();
  return (run, phase, question) => {
    switch (phase) {
      case "planning":
        return gt`Splitting the work up`;
      case "asking": {
        const plan = readSwarmPlanData(
          (question?.request as { readonly data?: unknown } | null | undefined)?.data,
        );
        return plan === null || plan.jobs.length === 0
          ? null
          : gt`${plural(
              { count: plan.jobs.length },
              {
                one: part`${{ count: plan.jobs.length }} job planned`,
                other: part`${{ count: plan.jobs.length }} jobs planned`,
              },
            )}`;
      }
      case "working": {
        const failed = run.progress?.failed ?? 0;
        const parts = [
          swarmJobIdFromStepName(swarmCurrentStep(run)?.name ?? ""),
          failed > 0 ? gt`${{ count: failed }} failed` : null,
        ].filter((part) => part !== null);
        return parts.length === 0 ? null : parts.join(" · ");
      }
      case "reviewing":
        return gt`Checking the work together`;
      case "merging":
        return gt`Bringing the branches together`;
      case "done":
      case "problem": {
        const counts = readSwarmRunJobCounts(run.result);
        const integration = readSwarmRunIntegration(run.result);
        const failed = run.progress?.failed ?? 0;
        const parts = [
          ...(counts !== null
            ? [countsText(counts)]
            : failed > 0
              ? [gt`${{ count: failed }} failed`]
              : []),
          ...(integration === null ? [] : [integrationText(integration)]),
        ];
        return parts.length === 0 ? null : parts.join(" · ");
      }
      case "finished":
        return null;
      case "paused":
      case "stopped":
      case "cancelled": {
        const ending = swarmEnding(run);
        return ending === null ? null : endingText(ending);
      }
    }
  };
}

function RunRow({
  run,
  question,
  botName,
  active,
  nowMs,
  onSelect,
}: {
  readonly run: WorkflowRun;
  readonly question: WorkflowQuestion | null;
  readonly botName: string;
  readonly active: boolean;
  readonly nowMs: number;
  readonly onSelect: (runId: string) => void;
}) {
  const messages = useMessages();
  const phase = swarmPhase(run, question !== null);
  const word = useSwarmPhaseWord()(phase);
  const line = useRunLine()(run, phase, question);
  return (
    <button
      type="button"
      data-highlight-key={run.runId}
      aria-current={active ? "true" : undefined}
      onClick={() => onSelect(run.runId)}
      className={rowClassName}
    >
      <SwarmPhaseMark phase={phase} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">
            {masterSwarmDisplayTitle(run.title, botName)}
          </span>
          <time
            dateTime={run.updatedAt}
            className="shrink-0 text-2xs text-muted-foreground tabular-nums"
          >
            {formatCompactRelativeTime(run.updatedAt, nowMs, messages)}
          </time>
        </span>
        <span className="flex min-w-0 items-baseline gap-1 text-xs leading-4.5 text-muted-foreground">
          <SwarmPhaseWord key={phase} phase={phase}>
            {word}
          </SwarmPhaseWord>
          {line === null ? null : (
            <span key={line} className="min-w-0 truncate motion-safe:animate-label-in">
              {`· ${line}`}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

/** Every swarm this master has run, newest first, and the way to start another. */
export function BotSwarmRunList({
  runs,
  questions,
  botName,
  draft,
  activeKey,
  loading,
  error,
  onRetry,
  onSelect,
  onNew,
}: {
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  readonly botName: string;
  /** What the owner has written for the next swarm so far. */
  readonly draft: string;
  /** Null while the list has the screen to itself, so nothing in it is open. */
  readonly activeKey: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRetry: () => void;
  readonly onSelect: (runId: string) => void;
  readonly onNew: () => void;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const layoutKey = runs.map((run) => `${run.runId}:${run.status}`).join("\n");
  const listRef = useListMotion(layoutKey);
  return (
    <nav aria-label={gt`Swarm runs`} className="relative flex min-w-0 flex-col gap-1 p-2">
      <SlidingHighlight
        activeKey={activeKey}
        layoutKey={layoutKey}
        className="inset-x-2 bg-foreground/6 dark:bg-foreground/8"
      />
      <button
        type="button"
        data-highlight-key={NEW_SWARM_KEY}
        aria-current={activeKey === NEW_SWARM_KEY ? "true" : undefined}
        onClick={onNew}
        className={cn(rowClassName, "pointer-coarse:min-h-11")}
      >
        <PlusIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-icon-muted" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm leading-5 text-foreground">
            <T>New swarm</T>
          </span>
          {draft === "" || activeKey === NEW_SWARM_KEY ? null : (
            <span className="truncate text-xs leading-4.5 text-muted-foreground motion-safe:animate-label-in">
              {draft}
            </span>
          )}
        </span>
      </button>
      {loading ? (
        <div aria-hidden className="flex flex-col gap-1">
          {["w-40", "w-32", "w-44"].map((width) => (
            <div key={width} className="flex items-start gap-2.5 px-2 py-2.5">
              <DotMatrix mark="idle" />
              <div className="flex flex-col gap-1.5 pt-0.5">
                <span className={cn("flex", width)}>
                  <Skeleton shape="pill" className="h-3 w-full" />
                </span>
                <Skeleton shape="pill" className="h-2.5 w-24" />
              </div>
            </div>
          ))}
        </div>
      ) : error !== null ? (
        <div className="flex flex-col items-start gap-2 px-2 py-3">
          <p role="alert" className="text-xs leading-5 wrap-anywhere text-error-foreground">
            {error}
          </p>
          <Button size="sm-touch" variant="outline" onClick={onRetry}>
            <T>Retry</T>
          </Button>
        </div>
      ) : runs.length === 0 ? (
        <p className="px-2 py-3 text-xs leading-5 text-pretty text-muted-foreground">
          <T>No swarm runs yet. What this team works on together shows up here.</T>
        </p>
      ) : (
        <ul ref={listRef} className="relative flex min-w-0 flex-col gap-0.5">
          {runs.map((run) => (
            <li key={run.runId} className="list-none">
              <RunRow
                run={run}
                question={questions.find((entry) => entry.runId === run.runId) ?? null}
                botName={botName}
                active={run.runId === activeKey}
                nowMs={nowMs}
                onSelect={onSelect}
              />
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
