import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import type { Bot, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useQuietThreadProjection, useTimelineVisibleTurnItems } from "~/state/entities";
import { formatShortTimestamp } from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import { ToolActivityIconView } from "../chat/TimelineToolActivityIcon";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { BotAvatar } from "./BotAvatar";
import { isLiveTask, taskDurationMs, taskRuns } from "./BotConversation.logic";
import { BotFailureText, useBotFailureText } from "./BotFailure";
import { BotLiveText } from "./BotLiveText";
import { stepMark, useBotLiveTurn, WorkElapsed, type BotLiveTurn } from "./BotLiveTurn";
import { arriveClassName } from "./BotMessage";
import { BotOutcomeMark, useBotOutcome } from "./BotOutcome";
import { BotWorkEmpty } from "./BotWorkEmpty";
import { botWorkSteps, type BotWorkStep } from "./BotWorkSteps.logic";

const SHOWN_AT_FIRST = 80;

/** One stop on the rail. The line under a mark leads to the next one, so the last has none. */
export function RailRow({
  mark,
  time,
  children,
}: {
  readonly mark: ReactNode;
  readonly time?: string | null | undefined;
  readonly children: ReactNode;
}) {
  return (
    <li
      className={cn(
        "relative flex min-w-0 gap-2.5 pb-3.5 before:absolute before:start-3 before:top-6.5 before:bottom-0.5 before:w-px before:-translate-x-1/2 before:bg-border last:pb-0 last:before:hidden starting:translate-y-2",
        arriveClassName,
      )}
    >
      {mark}
      <div className="min-w-0 flex-1 pt-0.5 text-xs leading-5 wrap-anywhere">{children}</div>
      {time == null ? null : (
        <span className="shrink-0 pt-0.5 text-2xs leading-5 text-muted-foreground tabular-nums">
          {time}
        </span>
      )}
    </li>
  );
}

export function RailMark({ children }: { readonly children: ReactNode }) {
  return <span className="flex size-6 shrink-0 items-center justify-center">{children}</span>;
}

function StepRow({
  step,
  hue,
  time,
}: {
  readonly step: BotWorkStep;
  readonly hue: number;
  readonly time: string | null;
}) {
  const gt = useGT();
  if (step.kind === "said") {
    return (
      <RailRow
        mark={
          <RailMark>
            <BotAvatar hue={hue} still className="size-5" />
          </RailMark>
        }
        time={time}
      >
        <span className="line-clamp-3 text-foreground">{step.text}</span>
      </RailRow>
    );
  }
  return (
    <RailRow
      mark={
        <RailMark>
          {step.state === "running" ? (
            <DotMatrix mark={stepMark(step.icon)} />
          ) : (
            <ToolActivityIconView
              icon={undefined}
              fallbackName={step.icon}
              className={cn(
                "size-3.5",
                step.state === "failed" ? "text-error-foreground" : "text-icon-muted",
              )}
              muted={false}
            />
          )}
        </RailMark>
      }
      time={time}
    >
      {step.state === "running" ? (
        <BotLiveText>{step.label}</BotLiveText>
      ) : (
        <span className={step.state === "failed" ? "text-foreground" : "text-secondary-label"}>
          {step.label}
        </span>
      )}
      {step.count === 1 ? null : (
        <span className="ms-1.5 text-muted-foreground tabular-nums">
          {gt({
            context: "how many times in a row the bot did the same step",
          })`${{ count: step.count }}×`}
        </span>
      )}
      {step.state === "failed" && !step.labelTellsFailure ? (
        <span className="ms-1.5 text-error-foreground">
          {gt({ context: "bot task status" })`Failed`}
        </span>
      ) : null}
    </RailRow>
  );
}

/** Where the work stands now: what the bot is doing between two steps, or how it ended. */
function LastRow({
  task,
  live: { phase, step },
  waitingOnOwner,
  environmentId,
}: {
  readonly task: BotTask;
  readonly live: Pick<BotLiveTurn, "phase" | "step">;
  readonly waitingOnOwner: boolean;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const outcome = useBotOutcome(task, waitingOnOwner);
  const failure = useBotFailureText(task);
  if (outcome !== null) {
    const durationMs = taskDurationMs(task);
    return (
      <RailRow
        mark={
          <RailMark>
            <BotOutcomeMark tone={outcome.tone} />
          </RailMark>
        }
      >
        <span className="text-foreground">{outcome.label}</span>
        {durationMs === null ? null : (
          <span className="ms-1.5 text-muted-foreground tabular-nums">
            {formatDuration(durationMs, messages)}
          </span>
        )}
        {failure === null ? null : (
          <p className="mt-0.5 text-muted-foreground">
            <BotFailureText failure={failure} />
          </p>
        )}
      </RailRow>
    );
  }
  const planReady = task.status === "awaiting_approval";
  const waiting = (phase === "waiting" && step === null) || planReady;
  const mark: DotMatrixMark = planReady
    ? "approve"
    : phase === "waiting" || phase === "stopping"
      ? (step?.mark ?? "answer")
      : task.status === "reviewing"
        ? "scanning"
        : task.status === "queued"
          ? "queued"
          : task.status === "planning" || phase === "writing"
            ? "writing"
            : phase === "starting"
              ? "connecting"
              : "thinking";
  const label = planReady
    ? gt`Plan ready for approval`
    : task.status === "reviewing"
      ? gt`Being checked by a fresh reviewer.`
      : phase === "waiting" || phase === "stopping"
        ? (step?.label ?? gt`Needs you`)
        : task.status === "planning"
          ? gt`Writing a plan`
          : phase === "writing"
            ? gt({ context: "a bot is writing its reply" })`Writing`
            : task.status === "queued"
              ? gt({ context: "bot task status" })`Queued`
              : phase === "starting"
                ? (step?.label ??
                  gt({ context: "a bot is about to begin its work" })`Getting started`)
                : gt`Thinking`;
  return (
    <RailRow
      mark={
        <RailMark>
          <DotMatrix mark={mark} />
        </RailMark>
      }
    >
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span
          key={label}
          className={cn(
            "motion-safe:animate-label-in",
            planReady
              ? "text-warning-foreground"
              : waiting
                ? "text-info-foreground"
                : "text-secondary-label",
          )}
        >
          {label}
        </span>
        {task.startedAt === null ||
        waiting ||
        phase === "stopping" ||
        task.status === "queued" ? null : (
          <WorkElapsed startedAt={task.startedAt} environmentId={environmentId} />
        )}
      </span>
    </RailRow>
  );
}

/** Steps, oldest first. `last` says where the work stands while none of them is running. */
export function WorkStepList({
  rows,
  hue,
  live,
  workspaceRoot,
  last,
}: {
  readonly rows: Parameters<typeof botWorkSteps>[0]["rows"];
  readonly hue: number;
  readonly live: boolean;
  readonly workspaceRoot: string | undefined;
  readonly last: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [showAll, setShowAll] = useState(false);
  const hidden = showAll ? 0 : Math.max(0, rows.length - SHOWN_AT_FIRST);
  const steps = botWorkSteps({
    rows: hidden === 0 ? rows : rows.slice(hidden),
    live,
    workspaceRoot,
    resolve: messages,
  });
  const stepIsRunning = steps.some((step) => step.kind === "step" && step.state === "running");
  const times = steps.map((step) => formatShortTimestamp(step.at, timestampFormat));
  return (
    <div ref={observeVisibleAnimation} className="flex min-w-0 flex-col gap-3 px-4 py-4">
      {hidden === 0 ? null : (
        <Button
          variant="ghost-muted"
          size="xs"
          className="self-start"
          onClick={() => setShowAll(true)}
        >
          {gt`${plural(
            { count: hidden },
            {
              one: part`Show ${{ count: hidden }} earlier step`,
              other: part`Show ${{ count: hidden }} earlier steps`,
            },
          )}`}
        </Button>
      )}
      <ol className="flex min-w-0 flex-col">
        {steps.map((step, index) => (
          <StepRow
            key={step.key}
            step={step}
            hue={hue}
            time={times[index] === times[index - 1] ? null : (times[index] ?? null)}
          />
        ))}
        {stepIsRunning ? null : last}
      </ol>
    </div>
  );
}

/** Every step of one task as it happens, read from the task's own runs. */
export function BotWorkSteps({
  bot,
  task,
  environmentId,
  workspaceRoot,
  waitingOnOwner,
}: {
  readonly bot: Bot;
  readonly task: BotTask;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly waitingOnOwner: boolean;
}) {
  const live = isLiveTask(task);
  const threadRef = task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId);
  const structure = useQuietThreadProjection(threadRef);
  const rows = useTimelineVisibleTurnItems(threadRef);
  const turn = useBotLiveTurn(live ? task : null, live ? threadRef : null);

  if (threadRef === null && !live) {
    return (
      <BotWorkEmpty icon={<ListTreeIcon aria-hidden />}>
        <T>This work ended before it began, so there are no steps.</T>
      </BotWorkEmpty>
    );
  }
  if (threadRef !== null && structure === null) {
    return (
      <BotWorkEmpty icon={<Spinner size="sm" />}>
        <T>Execution detail has not loaded yet.</T>
      </BotWorkEmpty>
    );
  }

  const runIds = new Set(
    taskRuns(structure?.projection.runs ?? [], task.id, structure?.projection.messages ?? []).map(
      (run) => run.id,
    ),
  );
  const own = rows.filter(
    ({ item }) => item.runId !== null && runIds.has(item.runId) && item.type !== "user_message",
  );
  return (
    <WorkStepList
      rows={own}
      hue={bot.avatarHue}
      live={live}
      workspaceRoot={workspaceRoot}
      last={
        <LastRow
          task={task}
          live={turn}
          waitingOnOwner={waitingOnOwner}
          environmentId={environmentId}
        />
      }
    />
  );
}
