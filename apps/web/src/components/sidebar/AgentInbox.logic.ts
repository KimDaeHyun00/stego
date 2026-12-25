import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@stego-dev/client-runtime/state/shell";
import { threadKey } from "@stego-dev/client-runtime/state/entities";
import { isShownUnderParent } from "@stego-dev/client-runtime/state/threads";
import {
  type Bot,
  type BotId,
  type BotLearn,
  type BotSuggestion,
  type BotTask,
  type BotTaskId,
  type EnvironmentId,
  type ThreadId,
} from "@stego-dev/contracts";

import type { ProviderInstanceEntry } from "~/providerInstances";
import { isLatestRunSettled } from "~/session-logic";
import {
  botRuntimeWaits,
  openHireRequests,
  openLearnRequests,
  pendingBotRequests,
} from "~/state/bots";
import { settledReplyText, taskTitle } from "../bots/BotConversation.logic";
import { latestBotWords } from "../bots/BotsHome.logic";

export type AgentInboxRowState =
  | "approval"
  | "answer"
  | "request"
  | "preparing"
  | "working"
  | "waiting"
  | "planning"
  | "reviewing"
  | "queued";

export type AgentInboxGroupKind = "needsYou" | "active";

/** The agent a thread runs on, as much of it as its icon needs. */
export type AgentInboxProvider = Pick<
  ProviderInstanceEntry,
  "driverKind" | "displayName" | "accentColor" | "acpRegistryAgentId" | "acpRegistryIconUrl"
>;

export interface AgentInboxTeammate {
  readonly id: BotId;
  readonly avatarHue: number;
}

interface AgentInboxEntryBase {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly context: string | null;
  readonly providerName: string | null;
  readonly environmentLabel: string | null;
  readonly group: AgentInboxGroupKind;
  readonly state: AgentInboxRowState;
  readonly activityAt: string;
}

export type AgentInboxEntry = AgentInboxEntryBase &
  (
    | {
        readonly kind: "thread";
        readonly threadId: ThreadId;
        readonly provider: AgentInboxProvider | null;
        readonly projectCwd: string | null;
      }
    | {
        readonly kind: "bot-task";
        readonly botId: BotId;
        /** Null for what comes from none of its turns. */
        readonly taskId: BotTaskId | null;
        readonly task?: BotTask | undefined;
        readonly avatarHue: number;
        /** What the bot wants to know or have approved, in its own words. */
        readonly ask: string | null;
        /** It asks for one more bot, and the title is that bot's name. */
        readonly hires?: true;
        /** It asks to keep this, and the title is its own name. */
        readonly learn?: BotLearn;
      }
  );

export interface AgentInboxGroups {
  readonly needsYou: ReadonlyArray<AgentInboxEntry>;
  readonly active: ReadonlyArray<AgentInboxEntry>;
  readonly attentionCount: number;
  readonly totalCount: number;
  /** Every bot in the team, for when none of them has anything to show. */
  readonly team: ReadonlyArray<AgentInboxTeammate>;
}

export interface AgentInboxBotSnapshotInput {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Bot>;
  readonly suggestions?: ReadonlyArray<BotSuggestion> | undefined;
  readonly tasks: ReadonlyArray<BotTask>;
}

export interface AgentInboxBuildInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly botSnapshots: ReadonlyArray<AgentInboxBotSnapshotInput>;
  readonly providers: ReadonlyMap<string, ReadonlyMap<string, AgentInboxProvider>>;
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
  readonly delegatedUnderParent: ReadonlySet<string>;
}

const scopedIdKey = (environmentId: string, id: string) => JSON.stringify([environmentId, id]);

const timeMs = (value: string | null | undefined): number => {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** What a thread asks the user for, if anything. */
export function threadAttentionState(thread: EnvironmentThreadShell): AgentInboxRowState | null {
  if (
    thread.hasPendingApprovals ||
    thread.pendingSubagentRequest === "approval" ||
    (thread.interactionMode === "plan" &&
      thread.hasActionableProposedPlan &&
      isLatestRunSettled(thread.latestRun, thread.runtime))
  ) {
    return "approval";
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return "answer";
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) return "request";
  return null;
}

function threadActiveState(thread: EnvironmentThreadShell): AgentInboxRowState | null {
  const status = thread.runtime?.status;
  if (status === "queued") return "queued";
  if (status === "preparing") return "preparing";
  if (status === "waiting" || thread.blockedOnThreadWait) return "waiting";
  if (status === "starting" || status === "running" || thread.remoteWorking) return "working";
  return null;
}

function threadActivityAt(thread: EnvironmentThreadShell): string {
  return (
    thread.latestRun?.startedAt ??
    thread.latestRun?.requestedAt ??
    thread.latestRun?.completedAt ??
    thread.updatedAt
  );
}

function attentionRank(state: AgentInboxRowState): number {
  if (state === "approval") return 0;
  if (state === "answer") return 1;
  return 2;
}

/** After everything that somebody waits for. */
const LEARN_RANK = 3;

function isAttentionState(state: AgentInboxRowState): boolean {
  return state === "approval" || state === "answer" || state === "request";
}

function sortAttentionEntries(
  rows: ReadonlyArray<{
    readonly entry: AgentInboxEntry;
    readonly rank: number;
    readonly time: number;
  }>,
): ReadonlyArray<AgentInboxEntry> {
  return [...rows]
    .sort((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      if (left.time !== right.time) return left.time - right.time;
      return left.entry.id.localeCompare(right.entry.id);
    })
    .map((row) => row.entry);
}

function sortActiveEntries(
  rows: ReadonlyArray<{
    readonly entry: AgentInboxEntry;
    readonly rank: number;
    readonly time: number;
  }>,
): ReadonlyArray<AgentInboxEntry> {
  return [...rows]
    .sort((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      if (left.time !== right.time) {
        return left.rank === 1 ? left.time - right.time : right.time - left.time;
      }
      return left.entry.id.localeCompare(right.entry.id);
    })
    .map((row) => row.entry);
}

function compactWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function findProvider(
  providers: AgentInboxBuildInput["providers"],
  environmentId: EnvironmentId,
  providerInstanceId: string | null | undefined,
): AgentInboxProvider | null {
  if (!providerInstanceId) return null;
  return providers.get(environmentId)?.get(providerInstanceId) ?? null;
}

function taskAttentionState(
  task: BotTask,
  pendingTaskIds: ReadonlySet<BotTaskId>,
  wait:
    | {
        readonly hasPendingUserInput: boolean;
        readonly hasPendingApprovals: boolean;
      }
    | undefined,
): AgentInboxRowState | null {
  if (task.status === "awaiting_approval" || wait?.hasPendingApprovals === true) return "approval";
  if (pendingTaskIds.has(task.id) || wait?.hasPendingUserInput === true) return "answer";
  return null;
}

function taskActiveState(task: BotTask): AgentInboxRowState | null {
  if (task.status === "queued") return "queued";
  if (task.status === "planning") return "planning";
  if (task.status === "reviewing") return "reviewing";
  if (task.status === "active") return "working";
  return null;
}

function taskActivityAt(task: BotTask): string {
  return task.completedAt ?? task.startedAt ?? task.createdAt;
}

export function buildAgentInboxGroups(input: AgentInboxBuildInput): AgentInboxGroups {
  const threadsByKey = new Map(
    input.threads.map((thread) => [
      threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      thread,
    ]),
  );
  const backingThreadKeys = new Set<string>();
  for (const snapshot of input.botSnapshots) {
    for (const task of snapshot.tasks) {
      if (task.threadId !== null) {
        backingThreadKeys.add(
          threadKey({ environmentId: snapshot.environmentId, threadId: task.threadId }),
        );
      }
    }
  }

  const projectByKey = new Map(
    input.projects.map((project) => [scopedIdKey(project.environmentId, project.id), project]),
  );

  const needsRows: Array<{ entry: AgentInboxEntry; rank: number; time: number }> = [];
  const activeRows: Array<{ entry: AgentInboxEntry; rank: number; time: number }> = [];

  for (const thread of input.threads) {
    if (
      thread.botId !== null ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      isShownUnderParent(
        { environmentId: thread.environmentId, threadId: thread.id },
        thread.lineage,
        input.delegatedUnderParent,
      ) ||
      backingThreadKeys.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id }))
    ) {
      continue;
    }

    const state = threadAttentionState(thread) ?? threadActiveState(thread);
    if (state === null) continue;
    const group = isAttentionState(state) ? "needsYou" : "active";
    const activityAt = threadActivityAt(thread);
    const provider = findProvider(
      input.providers,
      thread.environmentId,
      thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId,
    );
    const project = projectByKey.get(scopedIdKey(thread.environmentId, thread.projectId));
    const entry: AgentInboxEntry = {
      id: `thread:${scopedIdKey(thread.environmentId, thread.id)}`,
      kind: "thread",
      environmentId: thread.environmentId,
      threadId: thread.id,
      provider,
      projectCwd: project?.workspaceRoot ?? null,
      title: thread.title,
      context: project?.title ?? null,
      providerName: provider?.displayName ?? null,
      environmentLabel: input.environmentLabels.get(thread.environmentId) ?? null,
      group,
      state,
      activityAt,
    };
    const row = { entry, rank: attentionRank(state), time: timeMs(activityAt) };
    if (group === "needsYou") needsRows.push(row);
    else activeRows.push({ ...row, rank: state === "queued" ? 1 : 0 });
  }

  for (const snapshot of input.botSnapshots) {
    const activeBots = snapshot.bots.filter((bot) => bot.archivedAt === null);
    const activeBotIds = new Set(activeBots.map((bot) => bot.id));
    for (const { botId, createdAt, hire, id, why } of openHireRequests(snapshot.suggestions)) {
      const bot = activeBots.find((candidate) => candidate.id === botId);
      if (bot === undefined) continue;
      needsRows.push({
        entry: {
          id: `bot-hire:${scopedIdKey(snapshot.environmentId, id)}`,
          kind: "bot-task",
          environmentId: snapshot.environmentId,
          botId,
          taskId: hire.forTaskId,
          task: snapshot.tasks.find((task) => task.id === hire.forTaskId),
          avatarHue: bot.avatarHue,
          ask: why,
          hires: true,
          title: hire.name,
          context: bot.name,
          providerName: null,
          environmentLabel: input.environmentLabels.get(snapshot.environmentId) ?? null,
          group: "needsYou",
          state: "approval",
          activityAt: createdAt,
        },
        rank: attentionRank("approval"),
        time: timeMs(createdAt),
      });
    }
    for (const { botId, createdAt, id, learn, title } of openLearnRequests(snapshot.suggestions)) {
      const bot = activeBots.find((candidate) => candidate.id === botId);
      if (bot === undefined) continue;
      needsRows.push({
        entry: {
          id: `bot-learn:${scopedIdKey(snapshot.environmentId, id)}`,
          kind: "bot-task",
          environmentId: snapshot.environmentId,
          botId,
          taskId: learn.forTaskId,
          task: snapshot.tasks.find((task) => task.id === learn.forTaskId),
          avatarHue: bot.avatarHue,
          ask: learn.outside === true ? null : title,
          learn,
          title: bot.name,
          context: bot.name,
          providerName: null,
          environmentLabel: input.environmentLabels.get(snapshot.environmentId) ?? null,
          group: "needsYou",
          state: "approval",
          activityAt: createdAt,
        },
        rank: LEARN_RANK,
        time: timeMs(createdAt),
      });
    }
    const ownTasks = snapshot.tasks.filter((task) => activeBotIds.has(task.botId));
    if (ownTasks.length === 0) continue;
    const pendingTaskIds = new Set(pendingBotRequests(ownTasks).map((task) => task.id));
    // The turns of a chat share its thread, so its wait stands on the running one, or else the last.
    const waitByTask = new Map(
      [...botRuntimeWaits(input.threads, snapshot.environmentId).values()].map((wait) => {
        const turns = ownTasks.filter(
          (task) => task.threadId === wait.id && task.botId === wait.botId,
        );
        const running = turns.find(({ status }) => status === "active" || status === "planning");
        return [running ?? turns.at(-1), wait];
      }),
    );

    for (const task of ownTasks) {
      const backingThread =
        task.threadId === null
          ? undefined
          : threadsByKey.get(
              threadKey({ environmentId: snapshot.environmentId, threadId: task.threadId }),
            );
      const attentionState = taskAttentionState(task, pendingTaskIds, waitByTask.get(task));
      const state = attentionState ?? taskActiveState(task);
      if (state === null) continue;
      const bot = activeBots.find((candidate) => candidate.id === task.botId);
      if (!bot) continue;
      const group = attentionState === null ? "active" : "needsYou";
      const activityAt = taskActivityAt(task);
      const selection =
        task.modelSelection === undefined ? bot.modelSelection : task.modelSelection;
      const entry: AgentInboxEntry = {
        id: `bot-task:${scopedIdKey(snapshot.environmentId, task.id)}`,
        kind: "bot-task",
        environmentId: snapshot.environmentId,
        botId: task.botId,
        taskId: task.id,
        task,
        avatarHue: bot.avatarHue,
        ask:
          (attentionState === null
            ? null
            : task.status === "awaiting_approval"
              ? task.plan
              : pendingTaskIds.has(task.id)
                ? settledReplyText(task)
                : latestBotWords(backingThread, activityAt)) || null,
        title: compactWhitespace(taskTitle(task, snapshot.tasks)),
        context: bot.name,
        providerName:
          findProvider(
            input.providers,
            snapshot.environmentId,
            backingThread?.providerInstanceId ?? selection?.instanceId,
          )?.displayName ?? null,
        environmentLabel: input.environmentLabels.get(snapshot.environmentId) ?? null,
        group,
        state,
        activityAt,
      };
      const row = { entry, rank: attentionRank(state), time: timeMs(activityAt) };
      if (group === "needsYou") needsRows.push(row);
      else activeRows.push({ ...row, rank: state === "queued" ? 1 : 0 });
    }
  }

  const needsYou = sortAttentionEntries(needsRows);
  const active = sortActiveEntries(activeRows);
  return {
    needsYou,
    active,
    attentionCount: needsYou.length,
    totalCount: needsYou.length + active.length,
    team: input.botSnapshots.flatMap((snapshot) =>
      snapshot.bots.flatMap((bot) =>
        bot.archivedAt === null ? [{ id: bot.id, avatarHue: bot.avatarHue }] : [],
      ),
    ),
  };
}
