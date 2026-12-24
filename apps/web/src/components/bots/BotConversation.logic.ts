import type { Bot, BotTask, LiveSwarm, OrchestrationV2Run } from "@stego-dev/contracts";
import { completionReceiptDisplay } from "@stego-dev/shared/completionReceipt";

import type { BotOutgoing } from "~/state/bots";
import { collapseHarnessPrompt } from "../chat/harnessSlashCommands";

/** One message to the bot and everything that answers it. */
export type BotExchange = {
  /** Stable from the moment of sending, so the bubble survives the server's row replacing it. */
  readonly key: string;
  readonly task: BotTask | null;
  readonly outgoing: BotOutgoing | null;
  readonly reviews: ReadonlyArray<BotTask>;
};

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
  /** Messages in line behind other work, oldest first. They join `items` when their turn starts. */
  readonly waiting: ReadonlyArray<BotExchange>;
  /** Still queued with nothing before it, so its turn begins any moment. */
  readonly starting: BotTask | null;
};

/** The states that hold the bot's single slot; a queued task behind one of them has to wait. */
function occupiesBot(task: BotTask): boolean {
  return (
    task.status === "planning" || task.status === "active" || task.status === "awaiting_approval"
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

/** `onHold` keeps everything in line: an archived bot starts nothing new. */
export function buildBotConversation(
  tasks: ReadonlyArray<BotTask>,
  outgoing: ReadonlyArray<BotOutgoing>,
  onHold = false,
): BotConversationModel {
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
  const waiting: Array<BotExchange> = [];
  let starting: BotTask | null = null;
  let occupied = onHold || tasks.some(occupiesBot);
  const place = (exchange: BotExchange, at: string, inLine: boolean) => {
    if (inLine && occupied) {
      waiting.push(exchange);
      return;
    }
    items.push({ type: "exchange", at, exchange });
    if (!inLine) return;
    starting = exchange.task;
    occupied = true;
  };
  for (const task of messages) {
    const sent = outgoingByTaskId.get(task.id) ?? null;
    place(
      {
        key: sent?.key ?? task.id,
        task,
        outgoing: sent,
        reviews: reviewsByTaskId.get(task.id) ?? [],
      },
      task.createdAt,
      task.status === "queued",
    );
  }
  for (const message of outgoing) {
    if (settledKeys.has(message.key)) continue;
    // A message that failed to send waits for the owner, not for the bot.
    place(
      { key: message.key, task: null, outgoing: message, reviews: [] },
      message.createdAt,
      message.status !== "failed",
    );
  }
  for (const review of orphanReviews) {
    const index = items.findIndex(
      (item) =>
        item.type === "exchange" && (item.exchange.task?.ordinal ?? Infinity) > review.ordinal,
    );
    const item = { type: "orphan-review" as const, at: review.createdAt, review };
    if (index === -1) items.push(item);
    else items.splice(index, 0, item);
  }
  return { items, waiting, starting };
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

/** Taken out of the line before the bot read it, so the bot has nothing to say about it. */
export function wasTakenBack(task: BotTask): boolean {
  return task.status === "cancelled" && task.threadId === null;
}

/** Work that runs or broke off opens on its steps, everything else on what came of it. */
export function firstWorkPanel(task: BotTask): "work" | "activity" {
  const running = isLiveTask(task) && task.status !== "queued";
  const brokeOff = task.status === "cancelled" || task.status === "failed";
  return running || (brokeOff && task.threadId !== null) ? "activity" : "work";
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
  return collapseHarnessPrompt(splitLegacyReviewFeedback(prompt).prompt);
}

/** The teammate's work a row came from: what it was assigned from, or what it reports on. */
export function taskSource(
  task: BotTask,
  roster: ReadonlyArray<Bot>,
  allTasks: ReadonlyArray<BotTask>,
): { readonly type: "assigned" | "report"; readonly bot: Bot; readonly task: BotTask } | null {
  const sourceId = task.delegatedByTaskId ?? task.reportForTaskId;
  if (sourceId === undefined) return null;
  const source = allTasks.find((candidate) => candidate.id === sourceId);
  const bot = source === undefined ? undefined : roster.find(({ id }) => id === source.botId);
  if (source === undefined || bot === undefined) return null;
  return { type: task.delegatedByTaskId === undefined ? "report" : "assigned", bot, task: source };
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

/** The message a run answers, seen through the runs that only pick an earlier one up again. */
function askedBy(run: TaskRun, runs: ReadonlyArray<TaskRun>): string {
  const continued =
    run.restartContinuationOfRunId ??
    run.usageLimitContinuationOfRunId ??
    run.manualContinuationOfRunId;
  const source = continued === undefined ? undefined : runs.find(({ id }) => id === continued);
  return source === undefined ? run.userMessageId : askedBy(source, runs);
}

/**
 * One bot thread hosts many tasks. A run belongs to the task its message names, and so do the
 * runs that carry on from it after a server restart, a usage limit or by hand.
 */
export function taskRuns<Run extends TaskRun>(
  runs: ReadonlyArray<Run>,
  taskId: string,
): ReadonlyArray<Run> {
  const message = `bot-task-message:${taskId}`;
  return runs.filter((run) => {
    const asked = askedBy(run, runs);
    return asked === message || asked.startsWith(`${message}:`);
  });
}

/** Whether a run wrote a task's plan, as opposed to the ones that carry it out. */
export function isPlanningRun(run: TaskRun, runs: ReadonlyArray<TaskRun>): boolean {
  return askedBy(run, runs).endsWith(":plan");
}
