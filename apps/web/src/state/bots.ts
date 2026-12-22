import type { Bot, BotId, BotTask, BotTaskKind, EnvironmentId } from "@stego-dev/contracts";
import type { EnvironmentThreadShell } from "@stego-dev/client-runtime/state/shell";
import { useRouterState } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

import type { ComposerFileAttachment, ComposerImageAttachment } from "../composerDraftStore";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "./environments";

/**
 * The URL owns the environment choice: an explicit `?environment=` that names a connected server
 * wins outright and never falls back to another server when unavailable. Without it the bots
 * world follows the thread the code world is looking at, then the primary/first connection.
 */
export function useBotsEnvironmentId(): EnvironmentId | null {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const explicitEnvironment = useRouterState({
    select: (state) =>
      state.location.pathname === "/bots"
        ? (state.location.search as { readonly environment?: unknown }).environment
        : undefined,
  });
  const threadRouteEnvironment = useRouterState({
    select: (state) =>
      (state.matches.at(-1)?.params as { readonly environmentId?: string } | undefined)
        ?.environmentId,
  });
  if (typeof explicitEnvironment === "string" && explicitEnvironment !== "") {
    return connectedIds.find((id) => id === explicitEnvironment) ?? null;
  }
  if (
    typeof threadRouteEnvironment === "string" &&
    connectedIds.includes(threadRouteEnvironment as EnvironmentId)
  ) {
    return threadRouteEnvironment as EnvironmentId;
  }
  if (primaryEnvironmentId !== null && connectedIds.includes(primaryEnvironmentId)) {
    return primaryEnvironmentId;
  }
  return connectedIds[0] ?? null;
}

export interface BotTaskGroups {
  /** One by design, but an array so a server surprise still shows instead of dropping. */
  readonly awaitingApproval: ReadonlyArray<BotTask>;
  /** Planning and execution turns both count as active work. */
  readonly actives: ReadonlyArray<BotTask>;
  /** FIFO: lowest ordinal first. */
  readonly queued: ReadonlyArray<BotTask>;
  /** Done, failed or cancelled, newest first for a history that reads backwards. */
  readonly finished: ReadonlyArray<BotTask>;
}

const byOrdinalDesc = (left: BotTask, right: BotTask) => right.ordinal - left.ordinal;

/**
 * Null or a pre-upgrade missing key is not the server-wide Automatic choice here: a review
 * without its own selection follows the writer task's frozen model, in a fresh thread.
 */
export function usesWriterModelForReview(bot: Pick<Bot, "reviewModelSelection">): boolean {
  return bot.reviewModelSelection === null || bot.reviewModelSelection === undefined;
}

/** `bots.tasks.list` answers in ordinal order; the view needs it cut by status. */
export function groupBotTasks(tasks: ReadonlyArray<BotTask>): BotTaskGroups {
  const awaitingApproval: BotTask[] = [];
  const actives: BotTask[] = [];
  const queued: BotTask[] = [];
  const finished: BotTask[] = [];
  for (const task of tasks) {
    if (task.status === "queued") queued.push(task);
    else if (task.status === "awaiting_approval") awaitingApproval.push(task);
    else if (task.status === "active" || task.status === "planning") actives.push(task);
    else finished.push(task);
  }
  finished.sort(byOrdinalDesc);
  return { awaitingApproval, actives, queued, finished };
}

/**
 * The requests still waiting on the owner: plans awaiting approval, plus questions whose
 * needs-input task finished without any non-cancelled answer row pointing back at them. Shared
 * by the sidebar, palette, notifications and conversation so they never disagree.
 */
export function pendingBotRequests(tasks: readonly BotTask[]): ReadonlyArray<BotTask> {
  const answered = new Set(
    tasks
      .filter((task) => task.status !== "cancelled" && task.replyToTaskId !== undefined)
      .map((task) => task.replyToTaskId),
  );
  return tasks
    .filter(
      (task) =>
        task.status === "awaiting_approval" ||
        (task.status === "done" && task.outcome === "needs_input" && !answered.has(task.id)),
    )
    .toSorted((left, right) => left.ordinal - right.ordinal);
}

export type BotWaitShell = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "botId" | "latestRun" | "hasPendingApprovals" | "hasPendingUserInput"
> &
  Partial<
    Pick<EnvironmentThreadShell, "title" | "createdAt" | "updatedAt" | "archivedAt" | "deletedAt">
  >;

function isActiveRunStatus(status: string | undefined): boolean {
  return (
    status === "running" || status === "waiting" || status === "preparing" || status === "starting"
  );
}

export function isBotShellActive(shell: Pick<BotWaitShell, "latestRun">): boolean {
  return isActiveRunStatus(shell.latestRun?.status);
}

function isLookAroundScanTitle(title: string | undefined): boolean {
  return title !== undefined && title.trimEnd().endsWith(": looking around");
}

function isStandaloneWaitShell(shell: BotWaitShell): boolean {
  return (
    (shell.hasPendingApprovals || shell.hasPendingUserInput) &&
    isActiveRunStatus(shell.latestRun?.status)
  );
}

/** Finds bot-owned threads not backed by a `bot_tasks` row, such as look-around scans. */
export function botStandaloneScanShells<T extends BotWaitShell>(
  shells: readonly T[],
  tasks: readonly Pick<BotTask, "threadId">[],
  environmentId: EnvironmentId | null,
  options?: {
    readonly botId?: BotId;
    readonly includeInactive?: boolean;
  },
): ReadonlyArray<T> {
  if (environmentId === null) return [];
  const taskThreadIds = new Set<string>();
  for (const task of tasks) {
    if (task.threadId !== null) taskThreadIds.add(task.threadId);
  }
  const includeInactive = options?.includeInactive ?? true;
  const matched: T[] = [];
  for (const shell of shells) {
    if (shell.environmentId !== environmentId || !shell.botId) continue;
    if (options?.botId !== undefined && shell.botId !== options.botId) continue;
    if (shell.deletedAt != null || shell.archivedAt != null) continue;
    if (taskThreadIds.has(shell.id)) continue;
    const active = isBotShellActive(shell);
    const waiting = shell.hasPendingApprovals || shell.hasPendingUserInput;
    const lookAround = isLookAroundScanTitle(shell.title);
    if (!includeInactive && !active && !(waiting && active)) continue;
    if (lookAround || (active && waiting)) matched.push(shell);
  }
  return matched.toSorted((left, right) => {
    const leftWait = isStandaloneWaitShell(left) ? 0 : 1;
    const rightWait = isStandaloneWaitShell(right) ? 0 : 1;
    if (leftWait !== rightWait) return leftWait - rightWait;
    const leftActive = isBotShellActive(left) ? 0 : 1;
    const rightActive = isBotShellActive(right) ? 0 : 1;
    if (leftActive !== rightActive) return leftActive - rightActive;
    const leftTime = left.updatedAt ?? left.createdAt ?? "";
    const rightTime = right.updatedAt ?? right.createdAt ?? "";
    return rightTime.localeCompare(leftTime);
  });
}

/** Live waits never land in the task table: a bot thread blocked on a permission or question
 * reads them off the lightweight shell its run already publishes. */
export function botRuntimeWaits(
  shells: readonly BotWaitShell[],
  environmentId: EnvironmentId | null,
) {
  const waits = new Map<BotWaitShell["id"], BotWaitShell>();
  for (const shell of shells) {
    if (
      shell.environmentId !== environmentId ||
      !shell.botId ||
      shell.deletedAt != null ||
      shell.archivedAt != null ||
      (!shell.hasPendingApprovals && !shell.hasPendingUserInput)
    )
      continue;
    if (isActiveRunStatus(shell.latestRun?.status)) waits.set(shell.id, shell);
  }
  return waits;
}

export function botActivity(
  tasks: readonly BotTask[],
  waits?: ReadonlyMap<BotWaitShell["id"], BotWaitShell>,
  botId?: BotId,
) {
  let latest: BotTask | null = null;
  let pending: BotTask | null = pendingBotRequests(tasks)[0] ?? null;
  let working = false;
  let needsApproval = false;
  let pendingPermission = false;
  const matchedThreadIds = new Set<string>();
  for (const task of tasks) {
    if (latest === null || task.ordinal > latest.ordinal) latest = task;
    if (task.status === "awaiting_approval") needsApproval = true;
    if (task.threadId !== null) matchedThreadIds.add(task.threadId);
    if (task.status !== "active" && task.status !== "planning") continue;
    working = true;
    const wait = task.threadId === null ? undefined : waits?.get(task.threadId);
    if (!wait || wait.botId !== task.botId) continue;
    if (wait.hasPendingApprovals) needsApproval = true;
    if (pending === null || task.ordinal < pending.ordinal) {
      pending = task;
      pendingPermission = wait.hasPendingApprovals;
    }
  }
  const effectiveBotId = botId ?? tasks[0]?.botId;
  const standaloneWaits: BotWaitShell[] = [];
  if (effectiveBotId !== undefined && waits !== undefined) {
    for (const wait of waits.values()) {
      if (wait.botId !== effectiveBotId || matchedThreadIds.has(wait.id)) continue;
      standaloneWaits.push(wait);
      working = true;
      if (wait.hasPendingApprovals) {
        needsApproval = true;
        pendingPermission = true;
      }
    }
  }
  return {
    latest,
    working,
    needsApproval,
    pending,
    pendingPermission,
    standaloneWait: standaloneWaits[0] ?? null,
    standaloneWaits,
  };
}
export type BotActivity = ReturnType<typeof botActivity>;

/** Fills the creation dialog: "New bot", then "New bot 2" and up past names already taken. */
export function nextDefaultBotName(existingNames: ReadonlyArray<string>, base: string): string {
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let count = 2; ; count += 1) {
    const candidate = `${base} ${count}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export type BotDraft = {
  readonly text: string;
  /** Collapsed cursor offset, updated together with the text so a kind switch restores both. */
  readonly cursor: number;
  readonly attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>;
  readonly sending: boolean;
  readonly preparing: boolean;
};

const EMPTY: BotDraft = {
  text: "",
  cursor: 0,
  attachments: [],
  sending: false,
  preparing: false,
};

/**
 * `[environmentId, botId]` holds the selected kind; `[environmentId, botId, kind]` holds that
 * kind's text, attachments and in-flight flags, so chat and task drafts never overwrite one
 * another and a mid-send remount still blocks the duplicate.
 */
export function botComposerParentKey(environmentId: string, botId: string): string {
  return JSON.stringify([environmentId, botId]);
}

export function botComposerDraftKey(
  environmentId: string,
  botId: string,
  kind: BotTaskKind,
): string {
  return JSON.stringify([environmentId, botId, kind]);
}

/** An answer draft is keyed by the question it answers, so it never overwrites chat or task text. */
export function botComposerReplyKey(environmentId: string, botId: string, taskId: string): string {
  return JSON.stringify([environmentId, botId, "reply", taskId]);
}

const drafts = new Map<string, BotDraft>();
const kinds = new Map<string, "chat" | "task">();
const listeners = new Set<() => void>();

function notifyComposerDrafts() {
  for (const listener of listeners) listener();
}

function subscribeComposerDrafts(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function isDefaultOnlyDraft(draft: BotDraft): boolean {
  return (
    draft.text === "" &&
    draft.cursor === 0 &&
    draft.attachments.length === 0 &&
    draft.sending === false &&
    draft.preparing === false
  );
}

export function getBotDraft(key: string): BotDraft {
  return drafts.get(key) ?? EMPTY;
}

export function patchBotDraft(key: string, patch: Partial<BotDraft>): void {
  const next = { ...getBotDraft(key), ...patch };
  if (isDefaultOnlyDraft(next)) drafts.delete(key);
  else drafts.set(key, next);
  notifyComposerDrafts();
}

export function getBotKind(parentKey: string): "chat" | "task" {
  return kinds.get(parentKey) ?? "chat";
}

function setBotKind(parentKey: string, kind: "chat" | "task"): void {
  if (kind === "chat") kinds.delete(parentKey);
  else kinds.set(parentKey, kind);
  notifyComposerDrafts();
}

export function useBotComposerDraft(key: string): BotDraft {
  return useSyncExternalStore(subscribeComposerDrafts, () => getBotDraft(key));
}

export function useBotComposerKind(parentKey: string) {
  const kind = useSyncExternalStore(subscribeComposerDrafts, () => getBotKind(parentKey));
  return [kind, (next: "chat" | "task") => setBotKind(parentKey, next)] as const;
}
