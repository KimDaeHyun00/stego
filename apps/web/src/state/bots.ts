import type {
  Bot,
  BotHire,
  BotId,
  BotLearn,
  BotSuggestion,
  BotTask,
  BotTaskId,
  BotTaskKind,
  EnvironmentId,
  IntentCheck,
} from "@stego-dev/contracts";
import type { EnvironmentThreadShell } from "@stego-dev/client-runtime/state/shell";
import { useAtomValue } from "@effect/atom-react";
import { useRouterState } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useSyncExternalStore } from "react";

import { usePageInView } from "../components/sidebar/mainAppLocation";
import { needsOwner } from "../components/swarm/liveSwarm.logic";
import type { ComposerFileAttachment, ComposerImageAttachment } from "../composerDraftStore";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "./environments";
import type { BotSwarmSignal } from "./liveSwarms";
import { environmentSummaries } from "./presentation";
import { serverEnvironment } from "./server";

/**
 * The servers this page has been connected to, for as long as they stay switched on. A dropped
 * connection must not take a conversation off the screen while it comes back.
 */
const metEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const previous = Option.getOrNull(get.self<ReadonlyArray<EnvironmentId>>()) ?? [];
  const next = get(environmentSummaries.environmentsAtom)
    .filter(
      ({ environmentId, isEnabled, connectionState }) =>
        isEnabled && (connectionState === "connected" || previous.includes(environmentId)),
    )
    .map(({ environmentId }) => environmentId);
  return next.length === previous.length && next.every((id, index) => id === previous[index])
    ? previous
    : next;
}).pipe(Atom.keepAlive, Atom.withLabel("bots:met-environments"));

/**
 * The URL owns the environment choice: an explicit `?environment=` that names a server this page
 * has met wins outright and never falls back to another server when unavailable. Without it the
 * bots world follows the thread the code world is looking at, then the primary/first connection.
 */
export function useBotsEnvironmentId(): EnvironmentId | null {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const metIds = useAtomValue(metEnvironmentIdsAtom);
  const explicitEnvironment = usePageInView((location) =>
    location.pathname === "/bots"
      ? (location.search as { readonly environment?: unknown }).environment
      : undefined,
  );
  const threadRouteEnvironment = useRouterState({
    select: (state) =>
      (state.matches.at(-1)?.params as { readonly environmentId?: string } | undefined)
        ?.environmentId,
  });
  if (typeof explicitEnvironment === "string" && explicitEnvironment !== "") {
    return [...connectedIds, ...metIds].find((id) => id === explicitEnvironment) ?? null;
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
  return connectedIds[0] ?? metIds.find((id) => id === primaryEnvironmentId) ?? metIds[0] ?? null;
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

/** When a turn began, or was asked for while it has not. */
export const turnAt = (task: BotTask): string => task.startedAt ?? task.createdAt;

/**
 * The order turns ran in. Their numbers do not tell: what the owner says in chat starts ahead of
 * reports and assignments that came before it.
 */
export function byTurn(left: BotTask, right: BotTask): number {
  const [began, next] = [turnAt(left), turnAt(right)];
  return began === next ? left.ordinal - right.ordinal : began < next ? -1 : 1;
}

const isLater = (task: BotTask, than: BotTask | undefined) =>
  than === undefined || byTurn(task, than) > 0;

/** Nobody leads all projects yet, and this server can have somebody who does. */
export function useCanAddChief(
  environmentId: EnvironmentId | null,
  bots: ReadonlyArray<Bot>,
): boolean {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return (
    config?.environment.capabilities.botChief === true &&
    !bots.some((bot) => bot.role === "chief" && bot.archivedAt === null)
  );
}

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

/** Work another bot handed out. What it asks goes to that bot, and reaches the owner through it. */
export const isAssigned = (task: BotTask) =>
  task.delegatedByTaskId !== undefined || task.continuesTaskId !== undefined;

/**
 * Everything the owner can answer in one bot's own conversation: plans awaiting approval, plus
 * questions whose needs-input task finished without any non-cancelled answer row pointing back at
 * them. A question about assigned work is open until the bot goes on with something, and one from
 * a bot that talks and works in a single thread until the owner says something there.
 */
export function openBotRequests(tasks: readonly BotTask[]): ReadonlyArray<BotTask> {
  const answered = new Set(
    tasks
      .filter((task) => task.status !== "cancelled" && task.replyToTaskId !== undefined)
      .map((task) => task.replyToTaskId),
  );
  const newest = new Map<BotId, BotTask>();
  const spoken = new Map<string, BotTask>();
  for (const task of tasks) {
    if (isLater(task, newest.get(task.botId))) newest.set(task.botId, task);
    if (task.kind !== "chat" || task.threadId === null || isAssigned(task)) continue;
    if (isLater(task, spoken.get(task.threadId))) spoken.set(task.threadId, task);
  }
  return tasks
    .filter(
      (task) =>
        task.status === "awaiting_approval" ||
        (task.status === "done" &&
          task.outcome === "needs_input" &&
          !answered.has(task.id) &&
          (task.threadId === null || isLater(task, spoken.get(task.threadId))) &&
          (!isAssigned(task) || newest.get(task.botId) === task)),
    )
    .toSorted((left, right) => left.ordinal - right.ordinal);
}

/**
 * The requests waiting on the owner and nobody else. Shared by the sidebar, palette, home and
 * notifications so they never disagree.
 */
export function pendingBotRequests(tasks: readonly BotTask[]): ReadonlyArray<BotTask> {
  return openBotRequests(tasks).filter(
    (task) => task.status === "awaiting_approval" || !isAssigned(task),
  );
}

/** A bot asking its owner for one more bot. */
export type BotHireRequest = BotSuggestion & { readonly hire: BotHire };

export function openHireRequests(
  suggestions: ReadonlyArray<BotSuggestion> = [],
): ReadonlyArray<BotHireRequest> {
  return suggestions.filter(
    (suggestion): suggestion is BotHireRequest =>
      suggestion.status === "pending" && suggestion.hire !== undefined,
  );
}

/** A bot asking its owner to keep something. No work waits for the answer. */
export type BotLearnRequest = BotSuggestion & { readonly learn: BotLearn };

export function openLearnRequests(
  suggestions: ReadonlyArray<BotSuggestion> = [],
): ReadonlyArray<BotLearnRequest> {
  return suggestions.filter(
    (suggestion): suggestion is BotLearnRequest =>
      suggestion.status === "pending" && suggestion.learn !== undefined,
  );
}

export type BotWaitShell = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "botId" | "latestRun" | "hasPendingApprovals" | "hasPendingUserInput"
> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      | "title"
      | "createdAt"
      | "updatedAt"
      | "archivedAt"
      | "deletedAt"
      | "swarm"
      | "lineage"
      | "pendingSubagentRequest"
    >
  >;

export function isActiveRunStatus(status: string | undefined): boolean {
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

function isHelperShell(shell: BotWaitShell): boolean {
  return shell.lineage?.relationshipToParent === "subagent";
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
    // What a swarm's member waits for is told by its swarm, and a helper's wait by its bot.
    if (shell.swarm != null || isHelperShell(shell) || taskThreadIds.has(shell.id)) continue;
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
 * reads them off the lightweight shell its run already publishes. That shell also names what the
 * bot's helpers need from the owner, whether or not the bot's own run goes on. */
export function botRuntimeWaits(
  shells: readonly BotWaitShell[],
  environmentId: EnvironmentId | null,
) {
  const waits = new Map<BotWaitShell["id"], BotWaitShell>();
  for (const shell of shells) {
    if (
      shell.environmentId !== environmentId ||
      !shell.botId ||
      shell.swarm != null ||
      isHelperShell(shell) ||
      shell.deletedAt != null ||
      shell.archivedAt != null
    )
      continue;
    const active = isBotShellActive(shell);
    const hasPendingApprovals =
      (active && shell.hasPendingApprovals) || shell.pendingSubagentRequest === "approval";
    const hasPendingUserInput =
      (active && shell.hasPendingUserInput) || shell.pendingSubagentRequest === "user_input";
    if (hasPendingApprovals || hasPendingUserInput) {
      waits.set(shell.id, { ...shell, hasPendingApprovals, hasPendingUserInput });
    }
  }
  return waits;
}

export function botActivity(
  tasks: readonly BotTask[],
  waits?: ReadonlyMap<BotWaitShell["id"], BotWaitShell>,
  botId?: BotId,
  /** The swarm this bot leads that is under way or waits for the owner. */
  swarm?: BotSwarmSignal,
  suggestions?: ReadonlyArray<BotSuggestion>,
) {
  let latest: BotTask | null = null;
  let pending: BotTask | null = pendingBotRequests(tasks)[0] ?? null;
  let working = false;
  let needsApproval = false;
  let pendingPermission = false;
  const matchedThreadIds = new Set<string>();
  for (const task of tasks) {
    if (isLater(task, latest ?? undefined)) latest = task;
    if (task.status === "awaiting_approval") needsApproval = true;
    // A message in line counts too: the bot takes the next one the moment it is free, and it must
    // not look idle for the instant between two turns.
    if (task.status !== "active" && task.status !== "planning" && task.status !== "queued") {
      continue;
    }
    working = true;
    // What waits in line asks nothing, also where its thread is the one that asks.
    const wait =
      task.threadId === null || task.status === "queued" ? undefined : waits?.get(task.threadId);
    if (!wait || wait.botId !== task.botId) continue;
    matchedThreadIds.add(wait.id);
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
  const hire =
    openHireRequests(suggestions).find((request) => request.botId === effectiveBotId) ?? null;
  return {
    latest,
    /** What the bot is on right now, which is not always the newest thing in line. */
    current:
      tasks.find((task) => task.status === "active" || task.status === "planning") ??
      tasks.find((task) => task.status === "queued") ??
      null,
    working: working || swarm !== undefined,
    needsApproval: needsApproval || swarm?.phase === "approval" || hire !== null,
    pending,
    pendingPermission,
    standaloneWait: standaloneWaits[0] ?? null,
    standaloneWaits,
    swarm: swarm ?? null,
    hire,
  };
}
export type BotActivity = ReturnType<typeof botActivity>;

/** Where a bot's row leads: to what it waits for, or else to its conversation. */
export function botWaitTarget(activity: Pick<BotActivity, "pending" | "swarm"> | undefined): {
  readonly task?: string;
  readonly swarm?: string;
} {
  if (activity === undefined) return {};
  const { pending, swarm } = activity;
  if (pending !== null) return { task: pending.id };
  return swarm !== null && needsOwner(swarm.phase) ? { swarm: swarm.swarmId } : {};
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

/** The files that go with the goal of the next swarm; its words are in `SwarmDraft`. */
export function botSwarmFilesKey(environmentId: string, botId: string): string {
  return JSON.stringify([environmentId, botId, "swarm"]);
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

/** `fallback` is the kind a composer opens with until its owner picks one. */
export function getBotKind(parentKey: string, fallback: "chat" | "task" = "chat"): "chat" | "task" {
  return kinds.get(parentKey) ?? fallback;
}

export function setBotKind(parentKey: string, kind: "chat" | "task"): void {
  kinds.set(parentKey, kind);
  notifyComposerDrafts();
}

/**
 * A message the owner already sent. It is on screen before the server has a row for it, and
 * `key` stays the message's identity once that row arrives, so its bubble never remounts.
 */
export type BotOutgoing = {
  readonly key: string;
  /** What the owner typed. `prompt` is what the bot gets, with slash commands expanded. */
  readonly text: string;
  readonly prompt: string;
  readonly kind: "chat" | "task";
  readonly attachments: BotDraft["attachments"];
  readonly replyToTaskId: BotTaskId | null;
  /** How to check what it means, where that is not left to the machine's setting. */
  readonly intentCheck?: IntentCheck | undefined;
  readonly createdAt: string;
  /** Rows up to this ordinal existed before the send, so none of them can be this message. */
  readonly afterOrdinal: number;
  readonly status: "sending" | "sent" | "failed";
  readonly taskId: BotTaskId | null;
  readonly failure: string | null;
  /** The connection went down before the server answered, so it may have this message already. */
  readonly unconfirmed: boolean;
};

const NO_OUTGOING: ReadonlyArray<BotOutgoing> = [];
const outgoing = new Map<string, ReadonlyArray<BotOutgoing>>();
const deliveries = new Map<string, Promise<void>>();

function setBotOutgoing(parentKey: string, next: ReadonlyArray<BotOutgoing>): void {
  if (next.length === 0) outgoing.delete(parentKey);
  else outgoing.set(parentKey, next);
  notifyComposerDrafts();
}

function getBotOutgoing(parentKey: string): ReadonlyArray<BotOutgoing> {
  return outgoing.get(parentKey) ?? NO_OUTGOING;
}

/** The rows that already belong to a message of this session. */
export function claimedBotTaskIds(parentKey: string): ReadonlySet<BotTaskId> {
  return new Set(
    getBotOutgoing(parentKey).flatMap(({ taskId }) => (taskId === null ? [] : [taskId])),
  );
}

export function addBotOutgoing(parentKey: string, message: BotOutgoing): void {
  setBotOutgoing(parentKey, [...getBotOutgoing(parentKey), message]);
}

export function patchBotOutgoing(
  parentKey: string,
  key: string,
  patch: Partial<Omit<BotOutgoing, "key">>,
): void {
  setBotOutgoing(
    parentKey,
    getBotOutgoing(parentKey).map((message) =>
      message.key === key ? { ...message, ...patch } : message,
    ),
  );
}

export function removeBotOutgoing(parentKey: string, key: string): void {
  setBotOutgoing(
    parentKey,
    getBotOutgoing(parentKey).filter((message) => message.key !== key),
  );
}

/** Forgets delivered messages once nothing shows them; what failed to send waits for the owner. */
export function releaseDeliveredBotOutgoing(parentKey: string): void {
  const messages = getBotOutgoing(parentKey);
  const kept = messages.filter((message) => message.status !== "sent");
  if (kept.length === messages.length) return;
  for (const message of messages) {
    if (message.status !== "sent") continue;
    for (const attachment of message.attachments) {
      if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
    }
  }
  setBotOutgoing(parentKey, kept);
}

export function useBotOutgoing(parentKey: string): ReadonlyArray<BotOutgoing> {
  return useSyncExternalStore(subscribeComposerDrafts, () => getBotOutgoing(parentKey));
}

/** Messages to one bot are delivered in the order they were sent, even while a file uploads. */
export function deliverInOrder(parentKey: string, deliver: () => Promise<void>): Promise<void> {
  const previous = deliveries.get(parentKey) ?? Promise.resolve();
  const next = previous.then(deliver, deliver);
  deliveries.set(parentKey, next);
  const release = () => {
    if (deliveries.get(parentKey) === next) deliveries.delete(parentKey);
  };
  void next.then(release, release);
  return next;
}

/** A swarm's request while it is written, kept here so reading another run never costs it. */
export type SwarmDraft = {
  readonly request: string;
  /** Null until the owner types one; the last one that worked stands in for it. */
  readonly baseRef: string | null;
  /**
   * One per draft: sending the same words again reuses it, so the server never starts the same
   * request twice. An edited draft is a new one.
   */
  readonly idempotencyKey: string | null;
  readonly sending: boolean;
};

const NO_SWARM_DRAFT: SwarmDraft = {
  request: "",
  baseRef: null,
  idempotencyKey: null,
  sending: false,
};
const swarmDrafts = new Map<string, SwarmDraft>();

export function patchSwarmDraft(parentKey: string, patch: Partial<SwarmDraft>): void {
  swarmDrafts.set(parentKey, { ...(swarmDrafts.get(parentKey) ?? NO_SWARM_DRAFT), ...patch });
  notifyComposerDrafts();
}

export function clearSwarmDraft(parentKey: string): void {
  swarmDrafts.delete(parentKey);
  notifyComposerDrafts();
}

export function useSwarmDraft(parentKey: string): SwarmDraft {
  return useSyncExternalStore(
    subscribeComposerDrafts,
    () => swarmDrafts.get(parentKey) ?? NO_SWARM_DRAFT,
  );
}

export function useBotComposerDraft(key: string): BotDraft {
  return useSyncExternalStore(subscribeComposerDrafts, () => getBotDraft(key));
}

export function useBotComposerKind(parentKey: string, fallback: "chat" | "task" = "chat") {
  const kind = useSyncExternalStore(subscribeComposerDrafts, () => getBotKind(parentKey, fallback));
  return [kind, (next: "chat" | "task") => setBotKind(parentKey, next)] as const;
}
