import type {
  Bot,
  BotId,
  BotSuggestion,
  BotTask,
  EnvironmentId,
  LiveSwarm,
  ThreadId,
} from "@stego-dev/contracts";
import type { EnvironmentThreadShell } from "@stego-dev/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";

import {
  botRuntimeWaits,
  botStandaloneScanShells,
  isAssigned,
  openHireRequests,
  openLearnRequests,
  pendingBotRequests,
  type BotHireRequest,
  type BotLearnRequest,
  type BotWaitShell,
} from "~/state/bots";
import {
  isUnderWay,
  liveSwarmPhase,
  needsOwner,
  type LiveSwarmPhase,
} from "../swarm/liveSwarm.logic";
import { settledReplyText, taskTitle, wasTakenBack } from "./BotConversation.logic";

type HomeShell = BotWaitShell & Partial<Pick<EnvironmentThreadShell, "source">>;

export type HomeAttention = {
  readonly key: string;
  readonly botId: BotId;
  readonly kind: "plan" | "question" | "permission" | "input";
  /** The bot's own words, when it left any. */
  readonly question: string | null;
  /**
   * What it was asked to do, the bot's name when that is over, or null for a scan nobody asked for
   * by name.
   */
  readonly title: string | null;
  readonly at: string;
  readonly task: BotTask | null;
};

/** A bot that wants one more on the team. */
export type HomeHire = {
  readonly key: string;
  readonly botId: BotId;
  readonly kind: "hire";
  readonly at: string;
  readonly request: BotHireRequest;
};

/** A bot that wants to keep something for later. It works on meanwhile. */
export type HomeLearn = {
  readonly key: string;
  readonly botId: BotId;
  readonly kind: "learn";
  readonly at: string;
  readonly request: BotLearnRequest;
};

export type HomeWork = {
  readonly key: string;
  readonly botId: BotId;
  readonly kind: "planning" | "working" | "reviewing" | "looking-around";
  readonly title: string | null;
  readonly threadId: ThreadId | null;
  readonly startedAt: string | null;
  readonly task: BotTask | null;
};

export type HomeResult = {
  readonly key: string;
  readonly botId: BotId;
  readonly kind: "result";
  readonly at: string;
  readonly task: BotTask;
};

/** A whole team on one thing. It stands among the work of single bots wherever that would. */
export type HomeSwarm = {
  readonly key: string;
  readonly botId: BotId;
  readonly kind: "swarm";
  /** When it asked, started or ended, whichever its place in the board is about. */
  readonly at: string;
  readonly phase: LiveSwarmPhase;
  readonly swarm: LiveSwarm;
};

export type HomeBoard = {
  readonly attention: ReadonlyArray<HomeAttention | HomeHire | HomeLearn | HomeSwarm>;
  readonly working: ReadonlyArray<HomeWork | HomeSwarm>;
  readonly queued: ReadonlyArray<BotTask>;
  readonly finished: ReadonlyArray<HomeResult | HomeSwarm>;
};

const FINISHED_SHOWN = 5;

/** The last thing the bot said during this work; anything older belongs to an earlier turn. */
export function latestBotWords(
  shell: HomeShell | null | undefined,
  since: string | null,
): string | null {
  const message = shell?.source?.latestVisibleMessage;
  if (message == null || message.role !== "assistant") return null;
  if (since !== null && DateTime.toEpochMillis(message.updatedAt) < Date.parse(since)) return null;
  return message.text;
}

const newestFirst = <T>(rows: ReadonlyArray<T>, at: (row: T) => string): ReadonlyArray<T> =>
  rows.toSorted((left, right) => at(right).localeCompare(at(left)));

/**
 * Everything the team is holding. Who waits on the owner comes from the same two sources the
 * sidebar, palette and notifications read, so the home can never disagree with them.
 */
export function buildHomeBoard({
  bots,
  tasks,
  suggestions,
  shells,
  swarms,
  environmentId,
}: {
  readonly bots: ReadonlyArray<Bot>;
  readonly tasks: ReadonlyArray<BotTask>;
  readonly suggestions: ReadonlyArray<BotSuggestion>;
  readonly shells: ReadonlyArray<HomeShell>;
  readonly swarms: ReadonlyArray<LiveSwarm>;
  readonly environmentId: EnvironmentId;
}): HomeBoard {
  const activeBotIds = new Set(bots.filter((bot) => bot.archivedAt === null).map((bot) => bot.id));
  const own = tasks.filter((task) => activeBotIds.has(task.botId));
  const waits = botRuntimeWaits(shells, environmentId);
  const shellById = new Map<string, HomeShell>();
  for (const shell of shells) {
    if (shell.environmentId === environmentId) shellById.set(shell.id, shell);
  }

  const attention: Array<HomeAttention | HomeHire | HomeSwarm> = openHireRequests(
    suggestions,
  ).flatMap((request) =>
    activeBotIds.has(request.botId)
      ? [
          {
            key: request.id,
            botId: request.botId,
            kind: "hire",
            at: request.createdAt,
            request,
          },
        ]
      : [],
  );
  const waitingTaskIds = new Set<string>();
  for (const task of pendingBotRequests(own)) {
    const plan = task.status === "awaiting_approval";
    waitingTaskIds.add(task.id);
    attention.push({
      key: task.id,
      botId: task.botId,
      kind: plan ? "plan" : "question",
      question: (plan ? task.plan : settledReplyText(task)) || null,
      title: taskTitle(task, tasks),
      at: task.completedAt ?? task.startedAt ?? task.createdAt,
      task,
    });
  }

  const working: Array<HomeWork | HomeSwarm> = [];
  const taskWaits = new Set<BotWaitShell>();
  for (const task of own) {
    if (task.status !== "active" && task.status !== "planning") continue;
    if (waitingTaskIds.has(task.id)) continue;
    const shell = task.threadId === null ? undefined : shellById.get(task.threadId);
    const wait = task.threadId === null ? undefined : waits.get(task.threadId);
    if (wait !== undefined && wait.botId === task.botId) {
      taskWaits.add(wait);
      attention.push({
        key: task.id,
        botId: task.botId,
        kind: wait.hasPendingApprovals ? "permission" : "input",
        question: latestBotWords(shell, task.startedAt),
        title: taskTitle(task, tasks),
        at: wait.updatedAt ?? task.startedAt ?? task.createdAt,
        task,
      });
      continue;
    }
    working.push({
      key: task.id,
      botId: task.botId,
      kind:
        task.kind === "review" ? "reviewing" : task.status === "planning" ? "planning" : "working",
      title: taskTitle(task, tasks),
      threadId: task.threadId,
      startedAt: task.startedAt,
      task,
    });
  }

  // A scan has no task, and a helper can go on after the task that called it is over.
  for (const wait of waits.values()) {
    const bot = bots.find(({ archivedAt, id }) => archivedAt === null && id === wait.botId);
    if (bot === undefined || taskWaits.has(wait)) continue;
    const lastTask = tasks.findLast((task) => task.threadId === wait.id);
    attention.push({
      key: wait.id,
      botId: bot.id,
      kind: wait.hasPendingApprovals ? "permission" : "input",
      question: latestBotWords(shellById.get(wait.id), lastTask?.completedAt ?? null),
      title: lastTask === undefined ? null : bot.name,
      at: wait.updatedAt ?? wait.createdAt ?? "",
      task: null,
    });
  }

  for (const shell of botStandaloneScanShells(shells, tasks, environmentId, {
    includeInactive: false,
  })) {
    const botId = shell.botId;
    if (botId == null || !activeBotIds.has(botId) || waits.has(shell.id)) continue;
    working.push({
      key: shell.id,
      botId,
      kind: "looking-around",
      title: null,
      threadId: shell.id,
      startedAt: null,
      task: null,
    });
  }

  // What one bot did for another is in that bot's answer, and an answered question in what followed.
  const finished: Array<HomeResult | HomeSwarm> = own.flatMap((task) =>
    task.kind === "task" &&
    !isAssigned(task) &&
    task.outcome !== "needs_input" &&
    (task.status === "done" || task.status === "failed" || task.status === "cancelled") &&
    !wasTakenBack(task) &&
    !waitingTaskIds.has(task.id)
      ? [
          {
            key: task.id,
            botId: task.botId,
            kind: "result",
            at: task.completedAt ?? task.createdAt,
            task,
          },
        ]
      : [],
  );

  for (const swarm of swarms) {
    if (!activeBotIds.has(swarm.botId)) continue;
    const phase = liveSwarmPhase(swarm);
    const row = { key: swarm.id, botId: swarm.botId, kind: "swarm", phase, swarm } as const;
    if (needsOwner(phase)) {
      attention.push({ ...row, at: swarm.question?.createdAt ?? swarm.updatedAt });
    } else if (isUnderWay(phase)) {
      working.push({ ...row, at: swarm.createdAt });
    } else {
      finished.push({ ...row, at: swarm.endedAt ?? swarm.updatedAt });
    }
  }

  const learns = openLearnRequests(suggestions).flatMap((request): ReadonlyArray<HomeLearn> =>
    activeBotIds.has(request.botId)
      ? [{ key: request.id, botId: request.botId, kind: "learn", at: request.createdAt, request }]
      : [],
  );

  return {
    attention: [
      ...newestFirst(attention, (row) => row.at),
      ...newestFirst(learns, (row) => row.at),
    ],
    working: newestFirst(working, (row) => (row.kind === "swarm" ? row.at : (row.startedAt ?? ""))),
    queued: own
      .filter((task) => task.status === "queued")
      .toSorted((left, right) => left.ordinal - right.ordinal),
    finished: newestFirst(finished, (row) => row.at).slice(0, FINISHED_SHOWN),
  };
}
