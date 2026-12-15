import type { BotTask } from "@stego-dev/contracts";
import type { EnvironmentId } from "@stego-dev/contracts";
import { useSyncExternalStore } from "react";

import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "./environments";

/**
 * Bots live on one server, so the UI follows the primary environment while it is connected and
 * otherwise the first connection. Most users run exactly one server, where this is always it.
 */
export function useBotsEnvironmentId(): EnvironmentId | null {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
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

/** The sidebar dot: any active task anywhere in the list means the bot is working. */
export function botIsWorking(tasks: ReadonlyArray<BotTask>): boolean {
  return tasks.some((task) => task.status === "active" || task.status === "planning");
}

/** The sidebar dot: an approved-plan decision is owner work, not bot work. */
export function botNeedsApproval(tasks: ReadonlyArray<BotTask>): boolean {
  if (tasks.some((task) => task.status === "awaiting_approval")) return true;
  // A needs-input ending waits on the owner only until they answer — and since the bot's queue
  // is serial, any newer task is that answer, so only the latest task can hold the state.
  const latest = tasks.reduce(
    (best, task) => (best === null || task.ordinal > best.ordinal ? task : best),
    null as BotTask | null,
  );
  return latest !== null && latest.status === "done" && latest.outcome === "needs_input";
}

/** Fills the creation dialog: "New bot", then "New bot 2" and up past names already taken. */
export function nextDefaultBotName(existingNames: ReadonlyArray<string>, base: string): string {
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let count = 2; ; count += 1) {
    const candidate = `${base} ${count}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

const composerDrafts = new Map<string, string>();
const composerDraftListeners = new Set<() => void>();

function subscribeComposerDrafts(listener: () => void) {
  composerDraftListeners.add(listener);
  return () => {
    composerDraftListeners.delete(listener);
  };
}

/**
 * Composer drafts keyed per bot: switching between code and bot mode — or between bots — unmounts
 * the detail view, and a half-written instruction must survive that round trip. Module lifetime is
 * the scope (the same memory the main-app location uses); an app restart starts clean.
 */
export function useBotComposerDraft(key: string) {
  const draft = useSyncExternalStore(subscribeComposerDrafts, () => composerDrafts.get(key) ?? "");
  const setDraft = (next: string) => {
    if (next === "") composerDrafts.delete(key);
    else composerDrafts.set(key, next);
    for (const listener of composerDraftListeners) listener();
  };
  return [draft, setDraft] as const;
}

const composerKinds = new Map<string, "chat" | "task">();
const composerKindListeners = new Set<() => void>();

function subscribeComposerKinds(listener: () => void) {
  composerKindListeners.add(listener);
  return () => {
    composerKindListeners.delete(listener);
  };
}

/** Whether the composer speaks casually or assigns work: survives the same unmounts drafts do. */
export function useBotComposerKind(key: string) {
  const kind = useSyncExternalStore(subscribeComposerKinds, () => composerKinds.get(key) ?? "chat");
  const setKind = (next: "chat" | "task") => {
    composerKinds.set(key, next);
    for (const listener of composerKindListeners) listener();
  };
  return [kind, setKind] as const;
}
