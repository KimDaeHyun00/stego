import type { EnvironmentId, LiveSwarm, WorkflowQuestion, WorkflowRun } from "@stego-dev/contracts";
import { T, part, plural, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import type { MouseEventHandler, ReactNode } from "react";

import { openContextMenu } from "~/contextMenuActions";
import { useListMotion } from "~/hooks/useListMotion";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { formatCompactRelativeTime } from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { SlidingHighlight } from "../SlidingHighlight";
import { liveSwarmPhase } from "../swarm/liveSwarm.logic";
import { FaceStack, PhaseMark, PhaseWord } from "../swarm/LiveSwarmPeople";
import { useLiveSwarmMenu } from "../swarm/useLiveSwarmActions";
import { useLiveSwarmWords } from "../swarm/useLiveSwarmWords";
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
import { useSwarmRunActions } from "./useSwarmRunActions";
import {
  useSwarmCountsText,
  useSwarmEndingText,
  useSwarmIntegrationText,
  useSwarmPhaseWord,
} from "./useSwarmWords";

/** The list's own key for the page that starts a swarm; a run id is never empty. */
export const NEW_SWARM_KEY = "new";

/** A team that talks while it works, or a run that plans, works apart and merges. */
export type SwarmListEntry =
  | {
      readonly kind: "live";
      readonly key: string;
      readonly at: string;
      readonly swarm: LiveSwarm;
    }
  | {
      readonly kind: "run";
      readonly key: string;
      readonly at: string;
      readonly run: WorkflowRun;
    };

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

function Row({
  entryKey,
  active,
  mark,
  title,
  at,
  nowMs,
  onSelect,
  onContextMenu,
  children,
}: {
  readonly entryKey: string;
  readonly active: boolean;
  readonly mark: ReactNode;
  readonly title: string;
  readonly at: string;
  readonly nowMs: number;
  readonly onSelect: (key: string) => void;
  readonly onContextMenu: MouseEventHandler;
  /** The second line. */
  readonly children: ReactNode;
}) {
  const messages = useMessages();
  return (
    <button
      type="button"
      data-highlight-key={entryKey}
      aria-current={active ? "true" : undefined}
      onClick={() => onSelect(entryKey)}
      onContextMenu={onContextMenu}
      className={rowClassName}
    >
      {mark}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">{title}</span>
          <time dateTime={at} className="shrink-0 text-2xs text-muted-foreground tabular-nums">
            {formatCompactRelativeTime(at, nowMs, messages)}
          </time>
        </span>
        <span className="flex min-w-0 items-center gap-1 text-xs leading-4.5 text-muted-foreground">
          {children}
        </span>
      </span>
    </button>
  );
}

function RowLine({ line }: { readonly line: string | null }) {
  return line === null ? null : (
    <span key={line} className="min-w-0 truncate motion-safe:animate-label-in">
      {`· ${line}`}
    </span>
  );
}

interface RowProps {
  readonly active: boolean;
  readonly nowMs: number;
  readonly onSelect: (key: string) => void;
}

function RunRow({
  run,
  environmentId,
  question,
  botName,
  ...row
}: RowProps & {
  readonly run: WorkflowRun;
  readonly environmentId: EnvironmentId;
  readonly question: WorkflowQuestion | null;
  readonly botName: string;
}) {
  const gt = useGT();
  const { disabled, stop, resume } = useSwarmRunActions(run, environmentId);
  const phase = swarmPhase(run, question !== null);
  const word = useSwarmPhaseWord()(phase);
  const line = useRunLine()(run, phase, question);
  return (
    <Row
      {...row}
      entryKey={run.runId}
      onContextMenu={(event) =>
        openContextMenu(event, [
          ...(stop === null
            ? []
            : [{ label: gt`Stop`, destructive: true, disabled, run: () => void stop() }]),
          ...(resume === null ? [] : [{ label: gt`Resume`, disabled, run: () => void resume() }]),
        ])
      }
      mark={<SwarmPhaseMark phase={phase} className="mt-0.5" />}
      title={masterSwarmDisplayTitle(run.title, botName)}
      at={run.updatedAt}
    >
      <SwarmPhaseWord key={phase} phase={phase}>
        {word}
      </SwarmPhaseWord>
      <RowLine line={line} />
    </Row>
  );
}

function LiveRow({
  swarm,
  environmentId,
  onRemoved,
  ...row
}: RowProps & {
  readonly swarm: LiveSwarm;
  readonly environmentId: EnvironmentId;
  readonly onRemoved: (key: string) => void;
}) {
  const words = useLiveSwarmWords();
  const openMenu = useLiveSwarmMenu(environmentId, swarm, () => onRemoved(swarm.id));
  const phase = liveSwarmPhase(swarm);
  return (
    <Row
      {...row}
      entryKey={swarm.id}
      onContextMenu={openMenu}
      mark={<PhaseMark phase={phase} className="mt-0.5" />}
      title={swarm.title}
      at={swarm.updatedAt}
    >
      <PhaseWord phase={phase} words={words} />
      <RowLine line={words.line(swarm, phase)} />
      <FaceStack swarm={swarm} most={3} faceClassName="size-4" className="ms-auto ps-1" />
    </Row>
  );
}

const statusOf = (entry: SwarmListEntry) =>
  entry.kind === "live" ? liveSwarmPhase(entry.swarm) : entry.run.status;

/** Every swarm this master has led, newest first, and the way to start another. */
export function BotSwarmRunList({
  environmentId,
  entries,
  questions,
  botName,
  draft,
  activeKey,
  loading,
  error,
  onRetry,
  onSelect,
  onNew,
  onRemoved,
}: {
  readonly environmentId: EnvironmentId;
  readonly entries: ReadonlyArray<SwarmListEntry>;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  readonly botName: string;
  /** What the owner has written for the next swarm so far. */
  readonly draft: string;
  /** Null while the list has the screen to itself, so nothing in it is open. */
  readonly activeKey: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRetry: () => void;
  readonly onSelect: (key: string) => void;
  readonly onNew: () => void;
  readonly onRemoved: (key: string) => void;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const layoutKey = entries.map((entry) => `${entry.key}:${statusOf(entry)}`).join("\n");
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
      ) : (
        <>
          {error === null ? null : (
            <div className="flex flex-col items-start gap-2 px-2 py-3">
              <p role="alert" className="text-xs leading-5 wrap-anywhere text-error-foreground">
                {error}
              </p>
              <Button size="sm-touch" variant="outline" onClick={onRetry}>
                <T>Retry</T>
              </Button>
            </div>
          )}
          {entries.length === 0 ? (
            error !== null ? null : (
              <p className="px-2 py-3 text-xs leading-5 text-pretty text-muted-foreground">
                <T>No swarm runs yet. What this team works on together shows up here.</T>
              </p>
            )
          ) : (
            <ul ref={listRef} className="relative flex min-w-0 flex-col gap-0.5">
              {entries.map((entry) => {
                const row = { active: entry.key === activeKey, nowMs, onSelect };
                return (
                  <li key={entry.key} className="list-none">
                    {entry.kind === "live" ? (
                      <LiveRow
                        swarm={entry.swarm}
                        environmentId={environmentId}
                        onRemoved={onRemoved}
                        {...row}
                      />
                    ) : (
                      <RunRow
                        run={entry.run}
                        environmentId={environmentId}
                        question={
                          questions.find((question) => question.runId === entry.key) ?? null
                        }
                        botName={botName}
                        {...row}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </nav>
  );
}
