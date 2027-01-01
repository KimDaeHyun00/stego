import { useAtomValue } from "@effect/atom-react";
import { deriveThreadActivityRun } from "@stego-dev/client-runtime/state/thread-execution";
import { isOrchestrationV2WorkActive } from "@stego-dev/contracts";
import { latestRootProviderFailure } from "@stego-dev/shared/orchestrationV2ThreadError";
import { sentMessageFromToolItem } from "@stego-dev/shared/toolOutput";
import type { BotTask, EnvironmentId, ScopedThreadRef } from "@stego-dev/contracts";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { useClientSettings } from "~/hooks/useSettings";
import type { MessageResolver } from "~/i18n/messages";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { deriveTimelineEntriesFromVisibleTurnItems } from "~/session-logic";
import { isActiveRunStatus } from "~/state/bots";
import { useQuietThreadProjection, useTimelineVisibleTurnItems } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { claudeLimitNotice } from "../chat/claudeLimitNotice";
import type { DotMatrixMark } from "../dotMatrix.logic";
import type { WorkEntryIconName } from "../chat/TimelineToolActivityIcon";
import { workEntryIconName } from "../chat/TimelineWorkEntryRow.logic";
import { formatWorkingTimerNow } from "../chat/TimelineWorkGroupRows.logic";
import { isPlanningRun, taskHelpers, taskRuns } from "./BotConversation.logic";
import { BotLiveText } from "./BotLiveText";
import { botDoingLabel } from "./BotWorkSteps.logic";

type TurnRow = ReturnType<typeof useTimelineVisibleTurnItems>[number];

type BotLiveStep = { readonly label: string; readonly mark: DotMatrixMark };

/** The motion that goes with a kind of step: reading looks different from running a command. */
export function stepMark(icon: WorkEntryIconName): DotMatrixMark {
  switch (icon) {
    case "eye":
    case "search":
    case "globe":
    case "browser":
    case "device":
    case "computer":
      return "scanning";
    case "terminal":
    case "code":
      return "running";
    case "square-pen":
    case "list-todo":
      return "writing";
    case "brain":
      return "thinking";
    case "bot":
      return "team";
    case "pull-request":
      return "merging";
    default:
      return "working";
  }
}

export type BotLiveTurn = {
  /**
   * `starting` until the words have reached the model: its engine may still have to come up.
   * `waiting` is for the owner, unless a step says for whom.
   */
  readonly phase: "starting" | "thinking" | "writing" | "working" | "waiting";
  readonly step: BotLiveStep | null;
  readonly textItemId: string | undefined;
  /** What the item held when its row was built; live text replaces it as it streams. */
  readonly rowText: string;
  /** Texts the bot sent along the way, which stay part of its answer. */
  readonly sent: ReadonlyArray<string>;
};

/** Records about the run itself, such as what woke the bot for it or that a restart cut it off. */
const BOOKKEEPING: ReadonlySet<TurnRow["item"]["type"]> = new Set([
  "system_notice",
  "checkpoint",
  "notification",
]);

function liveStep(row: TurnRow, resolve: MessageResolver): BotLiveStep | null {
  if (BOOKKEEPING.has(row.item.type)) return null;
  if (row.item.type === "subagent") {
    return {
      label: resolve(
        msg({ context: "what a bot is doing right now" })`Working on parts at the same time`,
      ),
      mark: "team",
    };
  }
  const [entry] = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [row],
    optimisticMessages: [],
    resolve,
  });
  // A model's private reasoning is not an update for the owner; it reads as plain thinking.
  if (entry?.kind !== "work" || entry.entry.itemType === "reasoning") return null;
  return {
    label: botDoingLabel(entry.entry, resolve),
    mark: stepMark(workEntryIconName(entry.entry)),
  };
}

/** What the bot is doing for this task right now, read from the task's own runs. */
export function useBotLiveTurn(
  task: BotTask | null,
  threadRef: ScopedThreadRef | null,
): BotLiveTurn {
  const gt = useGT();
  const messages = useMessages();
  const structure = useQuietThreadProjection(threadRef);
  const rows = useTimelineVisibleTurnItems(threadRef);
  const providers = useAtomValue(
    serverEnvironment.configValueAtom(threadRef?.environmentId ?? null),
  )?.providers;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const planning = task?.status === "planning";
  // Once a plan is approved its words live on the plan card, so the reply starts from the work.
  const runs =
    task === null || structure === null
      ? []
      : taskRuns(structure.projection.runs, task.id, structure.projection.messages).filter(
          (run) =>
            planning ||
            !isPlanningRun(run, structure.projection.runs, structure.projection.messages),
        );
  const runIds = new Set(runs.map((run) => run.id));
  const own = rows.filter(
    ({ item }) => item.runId !== null && runIds.has(item.runId) && item.type !== "user_message",
  );
  const lastText = own.findLast(({ item }) => item.type === "assistant_message")?.item;
  const last = own.at(-1);
  const sent = own.flatMap(
    ({ item }) => (item.type === "dynamic_tool" ? sentMessageFromToolItem(item) : undefined) ?? [],
  );
  const reply =
    lastText?.type === "assistant_message"
      ? { textItemId: lastText.id, rowText: lastText.text, sent }
      : { textItemId: undefined, rowText: "", sent };
  if (runs.at(-1)?.status === "waiting") return { phase: "waiting", step: null, ...reply };
  const current = runs.at(-1);
  if (current?.status === "running" && last?.item.runId === current.id) {
    const label = claudeLimitNotice(last.item);
    if (label) return { phase: "waiting", step: { label, mark: "paused" }, ...reply };
  }
  const helping =
    task === null || structure === null || isActiveRunStatus(runs.at(-1)?.status)
      ? 0
      : taskHelpers(structure.projection, task.id).filter((helper) =>
          isOrchestrationV2WorkActive(helper.status),
        ).length;
  if (helping > 0) {
    const label = gt`${plural(
      { count: helping },
      {
        one: part`Waiting for ${{ count: helping }} helper`,
        other: part`Waiting for ${{ count: helping }} helpers`,
      },
    )}`;
    return { phase: "waiting", step: { label, mark: "team" }, ...reply };
  }
  // The work goes on by itself: on another account once one has room, or on its own at the reset.
  const limit = latestRootProviderFailure(
    current ?? null,
    own.map(({ item }) => item),
  );
  if (limit?.class === "usage_limit") {
    const time = formatUpcomingTimestamp(
      limit.resetAt ?? "",
      timestampFormat,
      undefined,
      undefined,
      messages,
    );
    const label =
      time === ""
        ? gt`Out of usage. I'll go on as soon as there is room`
        : gt`Out of usage. I'll go on by ${{ time }}`;
    return { phase: "waiting", step: { label, mark: "paused" }, ...reply };
  }
  // A finished message stays "writing" until something follows it or the turn settles, so the end
  // of a reply never flashes a thinking line.
  if (last?.item.type === "assistant_message") return { phase: "writing", step: null, ...reply };
  // Stego readies the workspace itself. Once that step is through, the engine still has to come up.
  const unanswered =
    last === undefined || (last.item.providerTurnId === null && last.item.status !== "running");
  const run =
    unanswered && structure !== null && runs.length > 0
      ? deriveThreadActivityRun(structure.projection, providers)
      : null;
  const startup = run?.providerStartingLabelMsg;
  if (startup !== undefined)
    return {
      phase: "starting",
      step: { label: messages(startup), mark: "connecting" },
      ...reply,
    };
  if (last === undefined)
    return { phase: run === null ? "starting" : "thinking", step: null, ...reply };
  const step = liveStep(last, messages);
  return { phase: step === null ? "thinking" : "working", step, ...reply };
}

const ELAPSED_VISIBLE_AFTER_MS = 5_000;

export function WorkElapsed({
  startedAt,
  environmentId,
  inButton = false,
}: {
  readonly startedAt: string;
  readonly environmentId: EnvironmentId;
  /** Keeps the count out of the button's name, which would otherwise change every second. */
  readonly inButton?: boolean;
}) {
  return (
    <span
      aria-hidden={inButton || undefined}
      ref={tickTextContent(
        (nowMs) =>
          nowMs - Date.parse(startedAt) < ELAPSED_VISIBLE_AFTER_MS
            ? ""
            : formatWorkingTimerNow(startedAt, environmentId),
        true,
      )}
      className="shrink-0 text-2xs text-muted-foreground tabular-nums empty:hidden"
    />
  );
}

/** One line that says what is happening, how long it has been, and leads to the full record. */
export function BotLiveActivity({
  live,
  planning,
  startedAt,
  environmentId,
  onOpen,
  className,
}: {
  readonly live: BotLiveTurn;
  readonly planning: boolean;
  readonly startedAt: string | null;
  readonly environmentId: EnvironmentId;
  readonly onOpen?: ((opener: HTMLButtonElement) => void) | undefined;
  readonly className?: string;
}) {
  const gt = useGT();
  const writing = planning || live.phase === "writing";
  // Which engine is coming up is told in the work itself.
  const step = live.phase === "starting" ? null : live.step;
  const label =
    live.phase === "waiting" && live.step === null
      ? gt`Needs you`
      : (step?.label ??
        (planning
          ? gt({ context: "what a bot is doing right now" })`Writing a plan`
          : writing
            ? gt({ context: "what a bot is doing right now" })`Writing`
            : live.phase === "starting"
              ? gt({ context: "what a bot is doing right now" })`Getting started`
              : gt({ context: "what a bot is doing right now" })`Thinking`));
  const mark =
    live.phase === "waiting" && live.step === null
      ? "answer"
      : (step?.mark ??
        (writing ? "writing" : live.phase === "starting" ? "connecting" : "thinking"));
  const content = (
    <>
      <DotMatrix mark={mark} />
      <span key={label} className="min-w-0 truncate motion-safe:animate-label-in">
        {live.phase === "waiting" ? label : <BotLiveText className="truncate">{label}</BotLiveText>}
      </span>
      {startedAt === null ? null : (
        <WorkElapsed
          startedAt={startedAt}
          environmentId={environmentId}
          inButton={onOpen !== undefined}
        />
      )}
    </>
  );
  const layoutClassName = cn(
    "flex min-h-5 max-w-full min-w-0 items-center gap-2 text-xs text-secondary-label",
    className,
  );
  if (onOpen === undefined) {
    return (
      <span ref={observeVisibleAnimation} className={layoutClassName}>
        {content}
      </span>
    );
  }
  return (
    <button
      ref={observeVisibleAnimation}
      type="button"
      onClick={(event) => onOpen(event.currentTarget)}
      className={cn(
        layoutClassName,
        "group/activity cursor-pointer rounded-md outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
    >
      {content}
      <ChevronRightIcon
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none group-hover/activity:translate-x-0.5"
      />
    </button>
  );
}
