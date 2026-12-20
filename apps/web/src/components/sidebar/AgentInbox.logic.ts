import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@stego-dev/client-runtime/state/shell";
import { threadKey } from "@stego-dev/client-runtime/state/entities";
import { isShownUnderParent } from "@stego-dev/client-runtime/state/threads";
import {
  type Bot,
  type BotId,
  type BotTask,
  type BotTaskId,
  type EnvironmentId,
  type ThreadId,
} from "@stego-dev/contracts";

import { isLatestRunSettled } from "~/session-logic";
import { botRuntimeWaits, pendingBotRequests } from "~/state/bots";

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
      }
    | {
        readonly kind: "bot-task";
        readonly botId: BotId;
        readonly taskId: BotTaskId;
      }
  );

export interface AgentInboxGroups {
  readonly needsYou: ReadonlyArray<AgentInboxEntry>;
  readonly active: ReadonlyArray<AgentInboxEntry>;
  readonly attentionCount: number;
  readonly totalCount: number;
}

export interface AgentInboxBotSnapshotInput {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Bot>;
  readonly tasks: ReadonlyArray<BotTask>;
}

export interface AgentInboxBuildInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly botSnapshots: ReadonlyArray<AgentInboxBotSnapshotInput>;
  readonly providerNames: ReadonlyMap<EnvironmentId, ReadonlyMap<string, string>>;
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
  readonly delegatedUnderParent: ReadonlySet<string>;
}

const scopedIdKey = (environmentId: string, id: string) => JSON.stringify([environmentId, id]);

const timeMs = (value: string | null | undefined): number => {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

function threadAttentionState(thread: EnvironmentThreadShell): AgentInboxRowState | null {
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

function providerName(
  providerNames: ReadonlyMap<EnvironmentId, ReadonlyMap<string, string>>,
  environmentId: EnvironmentId,
  providerInstanceId: string | null | undefined,
): string | null {
  if (!providerInstanceId) return null;
  return providerNames.get(environmentId)?.get(providerInstanceId) ?? null;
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
    const entry: AgentInboxEntry = {
      id: `thread:${scopedIdKey(thread.environmentId, thread.id)}`,
      kind: "thread",
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      context: projectByKey.get(scopedIdKey(thread.environmentId, thread.projectId))?.title ?? null,
      providerName: providerName(
        input.providerNames,
        thread.environmentId,
        thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId,
      ),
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
    const ownTasks = snapshot.tasks.filter((task) => activeBotIds.has(task.botId));
    if (ownTasks.length === 0) continue;
    const pendingTaskIds = new Set(pendingBotRequests(ownTasks).map((task) => task.id));
    const waits = botRuntimeWaits(input.threads, snapshot.environmentId);

    for (const task of ownTasks) {
      const backingThread =
        task.threadId === null
          ? undefined
          : threadsByKey.get(
              threadKey({ environmentId: snapshot.environmentId, threadId: task.threadId }),
            );
      const shellWait = task.threadId === null ? undefined : waits.get(task.threadId);
      const wait = shellWait?.botId === task.botId ? shellWait : undefined;
      const attentionState = taskAttentionState(task, pendingTaskIds, wait);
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
        title: compactWhitespace(task.prompt),
        context: bot.name,
        providerName: providerName(
          input.providerNames,
          snapshot.environmentId,
          backingThread?.providerInstanceId ?? selection?.instanceId,
        ),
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
  };
}
