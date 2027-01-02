import { collectComposerModelMentions } from "@stego-dev/client-runtime/composer-model-mentions";
import { selectLatestSubagentsByChildThread } from "@stego-dev/client-runtime/state/thread-relationships";
import type {
  Bot,
  BotTask,
  LiveSwarm,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@stego-dev/contracts";
import { openWork, stopsFrom } from "@stego-dev/shared/botWork";
import { completionReceiptDisplay } from "@stego-dev/shared/completionReceipt";
import { formatModelSlugName } from "@stego-dev/shared/model";
import * as DateTime from "effect/DateTime";

import { byTurn, turnAt, type BotOutgoing } from "~/state/bots";
import { collapseHarnessPrompt } from "../chat/harnessSlashCommands";

/** One message to the bot and everything that answers it. */
export type BotExchange = {
  /** Stable from the moment of sending, so the bubble survives the server's row replacing it. */
  readonly key: string;
  readonly task: BotTask | null;
  readonly outgoing: BotOutgoing | null;
  readonly reviews: ReadonlyArray<BotTask>;
  /** What the turn read along with the task: reports that had waited too, or a later addition. */
  readonly joined: ReadonlyArray<BotTask>;
};

const NOTHING_JOINED: ReadonlyArray<BotTask> = [];

type BotConversationItem =
  | { readonly type: "exchange"; readonly at: string; readonly exchange: BotExchange }
  | { readonly type: "orphan-review"; readonly at: string; readonly review: BotTask }
  | { readonly type: "swarm"; readonly at: string; readonly swarm: LiveSwarm };

export type BotConversationDay = {
  readonly key: string;
  readonly at: string;
  readonly items: ReadonlyArray<BotConversationItem>;
};

export type BotConversationModel = {
  readonly items: ReadonlyArray<BotConversationItem>;
  /** In line behind other work, in the order they start. They join `items` when their turn does. */
  readonly waiting: ReadonlyArray<BotExchange>;
  /** Still queued with nothing before it, so its turn begins any moment. */
  readonly starting: BotTask | null;
};

/** What holds the bot's single slot; a queued task behind it has to wait. */
function occupiesBot(task: BotTask): boolean {
  return (
    task.status === "planning" ||
    task.status === "active" ||
    task.status === "awaiting_approval" ||
    // In front but unable to start. A review has its place beside the work it is about, and what
    // goes on again keeps its own, so neither stands in the line.
    (task.status === "queued" &&
      (task.kind === "review" || isSetAside(task)) &&
      task.failureDetail !== null &&
      task.failureDetail.code !== "waits_until")
  );
}

/** Pairs each sent message with the row the server made for it, before or after it was acknowledged. */
function matchOutgoing(
  tasks: ReadonlyArray<BotTask>,
  outgoing: ReadonlyArray<BotOutgoing>,
): ReadonlyMap<string, BotOutgoing> {
  const byTaskId = new Map<string, BotOutgoing>();
  for (const message of outgoing) {
    if (message.taskId !== null) byTaskId.set(message.taskId, message);
  }
  for (const message of outgoing) {
    // One that failed for certain has no row; one whose answer was lost may well have one.
    if (message.taskId !== null || (message.status === "failed" && !message.unconfirmed)) continue;
    const row = tasks.find(
      (task) =>
        task.ordinal > message.afterOrdinal &&
        task.kind === message.kind &&
        task.prompt === message.prompt &&
        !byTaskId.has(task.id),
    );
    if (row !== undefined) byTaskId.set(row.id, message);
  }
  return byTaskId;
}

/** What the owner says in chat starts ahead of reports and assignments that were there before. */
function goesFirst({ task, outgoing }: BotExchange): boolean {
  return task === null
    ? outgoing?.kind === "chat"
    : task.kind === "chat" && task.delegatedByTaskId === undefined;
}

/** `onHold` keeps everything in line: an archived bot starts nothing new. */
export function buildBotConversation(
  tasks: ReadonlyArray<BotTask>,
  outgoing: ReadonlyArray<BotOutgoing>,
  onHold = false,
  joined: ReadonlyArray<BotTask> = NOTHING_JOINED,
): BotConversationModel {
  const joinedByTaskId = new Map<BotTask["id"], Array<BotTask>>();
  for (const task of joined) {
    if (task.joinedTaskId === undefined) continue;
    const others = joinedByTaskId.get(task.joinedTaskId);
    if (others === undefined) joinedByTaskId.set(task.joinedTaskId, [task]);
    else others.push(task);
  }
  const messages = tasks.filter((task) => task.kind !== "review");
  const messageIds = new Set(messages.map((task) => task.id));
  const reviewsByTaskId = new Map<string, Array<BotTask>>();
  const orphanReviews: Array<BotTask> = [];
  for (const task of tasks) {
    if (task.kind !== "review") continue;
    if (task.reviewForTaskId === undefined || !messageIds.has(task.reviewForTaskId)) {
      orphanReviews.push(task);
      continue;
    }
    const reviews = reviewsByTaskId.get(task.reviewForTaskId);
    if (reviews === undefined) reviewsByTaskId.set(task.reviewForTaskId, [task]);
    else reviews.push(task);
  }
  for (const reviews of reviewsByTaskId.values()) {
    reviews.sort(
      (left, right) => left.reviewRound - right.reviewRound || left.ordinal - right.ordinal,
    );
  }

  const outgoingByTaskId = matchOutgoing(messages, outgoing);
  // The server's answer can overtake the row it is about, so only a row on screen settles one.
  const settledKeys = new Set(messages.map((task) => outgoingByTaskId.get(task.id)?.key));
  const items: Array<BotConversationItem> = [];
  const line: Array<BotExchange> = [];
  for (const task of [...messages, ...orphanReviews].toSorted(byTurn)) {
    const at = turnAt(task);
    if (task.kind === "review") {
      items.push({ type: "orphan-review", at, review: task });
      continue;
    }
    const sent = outgoingByTaskId.get(task.id) ?? null;
    const exchange: BotExchange = {
      key: sent?.key ?? task.id,
      task,
      outgoing: sent,
      reviews: reviewsByTaskId.get(task.id) ?? [],
      joined: joinedByTaskId.get(task.id) ?? NOTHING_JOINED,
    };
    if (task.status === "queued" && !isSetAside(task)) line.push(exchange);
    else items.push({ type: "exchange", at, exchange });
  }
  const unsettled = outgoing
    .filter((message) => !settledKeys.has(message.key))
    .map((message) => ({
      key: message.key,
      task: null,
      outgoing: message,
      reviews: [],
      joined: NOTHING_JOINED,
    }));
  // A message that failed to send waits for the owner, not for the bot.
  line.push(...unsettled.filter((exchange) => exchange.outgoing.status !== "failed"));
  line.sort((left, right) => Number(goesFirst(right)) - Number(goesFirst(left)));
  const next = onHold || tasks.some(occupiesBot) ? undefined : line.shift();
  const starting = next?.task ?? null;
  if (next !== undefined && starting !== null) {
    items.push({ type: "exchange", at: starting.createdAt, exchange: next });
  }
  for (const exchange of unsettled) {
    if (line.includes(exchange)) continue;
    items.push({ type: "exchange", at: exchange.outgoing.createdAt, exchange });
  }
  return { items, waiting: line, starting };
}

/**
 * The same conversation with each swarm where it began. A swarm changes many times a minute, so it
 * joins here and not while the exchanges are built: those stay the same objects.
 */
export function withSwarms(
  items: ReadonlyArray<BotConversationItem>,
  swarms: ReadonlyArray<LiveSwarm>,
): ReadonlyArray<BotConversationItem> {
  if (swarms.length === 0) return items;
  const merged = [...items];
  for (const swarm of swarms) {
    const index = merged.findIndex((item) => item.at > swarm.createdAt);
    const item = { type: "swarm" as const, at: swarm.createdAt, swarm };
    if (index === -1) merged.push(item);
    else merged.splice(index, 0, item);
  }
  return merged;
}

export function groupByDay(
  items: ReadonlyArray<BotConversationItem>,
): ReadonlyArray<BotConversationDay> {
  const days: Array<{ key: string; at: string; items: Array<BotConversationItem> }> = [];
  for (const item of items) {
    const day = new Date(item.at).toDateString();
    const current = days.at(-1);
    if (current !== undefined && new Date(current.at).toDateString() === day) {
      current.items.push(item);
      continue;
    }
    // Two clocks can disagree around midnight, and then a day comes up twice.
    const key = days.some((earlier) => earlier.key === day) ? `${day} ${item.at}` : day;
    days.push({ key, at: item.at, items: [item] });
  }
  return days;
}

/** A turn the bot has not finished: it is reading, planning, working or about to start. */
export function isLiveTask(task: BotTask): boolean {
  return task.status === "queued" || task.status === "planning" || task.status === "active";
}

/** Begun, with a rest that its bot goes on with later. Other work may come in between. */
export function isSetAside(task: BotTask): boolean {
  return task.status === "queued" && task.outcomeDetail !== null;
}

/** Taken out of the line before the bot read it, so the bot has nothing to say about it. */
export function wasTakenBack(task: BotTask): boolean {
  return task.status === "cancelled" && task.threadId === null;
}

/** Work that runs or broke off opens on its steps, everything else on what came of it. */
export function firstWorkPanel(task: BotTask): "work" | "activity" {
  const running = isLiveTask(task) && (task.status !== "queued" || isSetAside(task));
  const brokeOff = task.status === "cancelled" || task.status === "failed";
  return running || (brokeOff && task.threadId !== null) ? "activity" : "work";
}

/** The task whose answer waits for the owner: the last one, once no other bot works on a part of it. */
export function answeredTask(
  { items, waiting }: BotConversationModel,
  tasks: ReadonlyArray<BotTask>,
): BotTask | null {
  const last = items.findLast(
    (item) =>
      item.type === "exchange" &&
      (item.exchange.task === null || !wasTakenBack(item.exchange.task)),
  );
  const task = last?.type === "exchange" ? last.exchange.task : null;
  if (task?.status !== "done" || waiting.length > 0) return null;
  const partsLeft = tasks.some(
    ({ delegatedByTaskId, status }) =>
      delegatedByTaskId === task.id &&
      status !== "done" &&
      status !== "failed" &&
      status !== "cancelled",
  );
  return partsLeft ? null : task;
}

/** A live reply without its machine-readable receipt, which streams in as a trailing block. */
export function liveReplyText(text: string): string {
  return completionReceiptDisplay(text).text.trim();
}

/** The bot's own words when the turn kept them; older rows only have the report's summary. */
export function settledReplyText(task: BotTask): string {
  return (task.replyExcerpt ?? task.outcomeDetail?.summary ?? "").trim();
}

/** What the message bubble says: the owner's typing while this session has it, else the row. */
export function exchangeMessageText(exchange: BotExchange): string {
  if (exchange.outgoing !== null) return exchange.outgoing.text;
  if (exchange.task === null) return "";
  return collapseHarnessPrompt(splitLegacyReviewFeedback(exchange.task.prompt).prompt);
}

/** A model picked with `@` stands in the text by its id. Where no chip is drawn, it reads by name. */
export function withModelNames(text: string): string {
  return collectComposerModelMentions(text).reduce(
    (named, { source, model }) => named.replace(source, formatModelSlugName(model)),
    text,
  );
}

/**
 * What a row is about, in the owner's words. Reviews and reports carry instructions the server
 * wrote for the model, so they are named after the work they are about.
 */
export function taskTitle(task: BotTask, allTasks: ReadonlyArray<BotTask>): string {
  const find = (id: BotTask["id"] | undefined) =>
    id === undefined ? undefined : allTasks.find((candidate) => candidate.id === id);
  const subject = find(task.kind === "review" ? task.reviewForTaskId : task.reportForTaskId);
  // The turn that ended the work may be long after the one it was assigned in.
  const { prompt } = find(subject?.continuesTaskId) ?? subject ?? task;
  return withModelNames(collapseHarnessPrompt(splitLegacyReviewFeedback(prompt).prompt));
}

/** The teammate's work a row came from: what it was assigned from or added in, or what it reports on. */
export function taskSource(
  task: BotTask,
  roster: ReadonlyArray<Bot>,
  allTasks: ReadonlyArray<BotTask>,
): {
  readonly type: "assigned" | "added" | "report";
  readonly bot: Bot;
  readonly task: BotTask;
} | null {
  const sourceId = task.delegatedByTaskId ?? task.reportForTaskId;
  if (sourceId === undefined) return null;
  const source = allTasks.find((candidate) => candidate.id === sourceId);
  const bot = source === undefined ? undefined : roster.find(({ id }) => id === source.botId);
  if (source === undefined || bot === undefined) return null;
  return {
    type:
      task.delegatedByTaskId === undefined
        ? "report"
        : task.continuesTaskId === undefined
          ? "assigned"
          : "added",
    bot,
    task: source,
  };
}

/** How many other bots Stop reaches on a turn that runs: those with a part of its work. */
export function partsAtWork(bot: Bot, task: BotTask, allTasks: ReadonlyArray<BotTask>): number {
  if (!isLiveTask(task)) return 0;
  const named = stopsFrom(bot.role, allTasks, task);
  const { open } = openWork(allTasks, ({ id }) => id === named.id);
  return new Set(open.flatMap(({ botId }) => (botId === bot.id ? [] : [botId]))).size;
}

/** The bot that stopped a piece of work for good. Null when its owner did, or nobody. */
export function stoppedBy(
  { stop }: BotTask,
  roster: ReadonlyArray<Bot>,
  allTasks: ReadonlyArray<BotTask>,
): Bot | null {
  const turn = stop?.byTaskId == null ? undefined : allTasks.find(({ id }) => id === stop.byTaskId);
  return roster.find(({ id }) => id === turn?.botId) ?? null;
}

/** How long the bot worked on it, or null while it runs and for rows from before that was recorded. */
export function taskDurationMs(task: BotTask): number | null {
  if (task.startedAt === null || task.completedAt === null) return null;
  const elapsed = Date.parse(task.completedAt) - Date.parse(task.startedAt);
  return Number.isFinite(elapsed) && elapsed >= 1_000 ? elapsed : null;
}

const LEGACY_REVIEW_FEEDBACK_PATTERN = /\n\nReview round (\d+) sent this back: ([\s\S]*)$/;

/** Older rows appended each review's feedback to the prompt; it reads as part of the message. */
export function splitLegacyReviewFeedback(prompt: string): {
  readonly prompt: string;
  readonly legacyFeedbacks: ReadonlyArray<{ readonly round: string; readonly summary: string }>;
} {
  const feedbacks: Array<{ readonly round: string; readonly summary: string }> = [];
  let remaining = prompt;
  while (true) {
    const match = LEGACY_REVIEW_FEEDBACK_PATTERN.exec(remaining);
    if (match === null) break;
    const round = match[1];
    const summary = match[2];
    if (round === undefined || summary === undefined) break;
    feedbacks.unshift({ round, summary: summary.trim() });
    remaining = remaining.slice(0, match.index);
  }
  if (feedbacks.length === 0 || remaining.trim().length === 0) {
    return { prompt, legacyFeedbacks: [] };
  }
  return { prompt: remaining, legacyFeedbacks: feedbacks };
}

type TaskRun = Pick<
  OrchestrationV2Run,
  | "id"
  | "userMessageId"
  | "restartContinuationOfRunId"
  | "usageLimitContinuationOfRunId"
  | "manualContinuationOfRunId"
>;

type RunMessage = Pick<OrchestrationV2ConversationMessage, "id" | "delegatedCompletion">;

/** The message a run answers, seen through the runs that only pick an earlier one up again. */
function askedBy(
  run: TaskRun,
  runs: ReadonlyArray<TaskRun>,
  messages: ReadonlyArray<RunMessage>,
): string {
  const continued =
    run.restartContinuationOfRunId ??
    run.usageLimitContinuationOfRunId ??
    run.manualContinuationOfRunId ??
    messages.find(({ id }) => id === run.userMessageId)?.delegatedCompletion?.parentRunId;
  const source = continued === undefined ? undefined : runs.find(({ id }) => id === continued);
  return source === undefined ? run.userMessageId : askedBy(source, runs, messages);
}

/**
 * One bot thread hosts many tasks. A run belongs to the task its message names, and so do the
 * runs that carry on from it after a server restart, a usage limit, by hand or when a helper is
 * done.
 */
export function taskRuns<Run extends TaskRun>(
  runs: ReadonlyArray<Run>,
  taskId: string,
  messages: ReadonlyArray<RunMessage>,
): ReadonlyArray<Run> {
  const message = `bot-task-message:${taskId}`;
  // Few of a long thread's messages come from a helper, and every run looks for its own.
  const fromHelpers = messages.filter((sent) => sent.delegatedCompletion !== undefined);
  return runs.filter((run) => {
    const asked = askedBy(run, runs, fromHelpers);
    return asked === message || asked.startsWith(`${message}:`);
  });
}

/** Whether a run wrote a task's plan, as opposed to the ones that carry it out. */
export function isPlanningRun(
  run: TaskRun,
  runs: ReadonlyArray<TaskRun>,
  messages: ReadonlyArray<RunMessage>,
): boolean {
  return askedBy(run, runs, messages).endsWith(":plan");
}

/**
 * The server ends by force what does not answer Stop: the work after ten seconds, then its helpers
 * after ten more. Whatever goes on past this is told again, and can be stopped again.
 */
export const STOPPING_MAX_MS = 30_000;

/**
 * When Stop last reached the thread after a run began. The server goes by the thread too: words
 * in line behind a turn of the thread's own have the Stop recorded on that turn.
 */
export function stoppedAtMs(
  run: Pick<OrchestrationV2Run, "startedAt" | "requestedAt">,
  turnItems: ReadonlyArray<Pick<OrchestrationV2TurnItem, "type" | "startedAt">>,
): number | null {
  const stops = turnItems.flatMap((item) =>
    item.type === "run_interrupt_request" && item.startedAt !== null
      ? [DateTime.toEpochMillis(item.startedAt)]
      : [],
  );
  if (stops.length === 0) return null;
  const last = Math.max(...stops);
  return last > DateTime.toEpochMillis(run.startedAt ?? run.requestedAt) ? last : null;
}

/** Who a task's runs handed parts of the work to, each as its newest record says it stands. */
export function taskHelpers(
  {
    runs,
    messages,
    subagents,
  }: Pick<OrchestrationV2ThreadProjection, "runs" | "messages" | "subagents">,
  taskId: string,
): ReadonlyArray<OrchestrationV2Subagent> {
  const delegated = subagents.filter((agent) => agent.origin === "app_owned");
  if (delegated.length === 0) return delegated;
  const runIds = new Set<string | null>(taskRuns(runs, taskId, messages).map((run) => run.id));
  const own = delegated.filter((agent) => runIds.has(agent.runId));
  return [
    ...selectLatestSubagentsByChildThread(own).values(),
    // One on a linked machine has no thread here to go by.
    ...own.filter((agent) => agent.childThreadId === null),
  ];
}
