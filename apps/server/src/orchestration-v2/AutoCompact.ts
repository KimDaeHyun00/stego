import {
  isListedThreadLineage,
  type OrchestrationV2ThreadProjection,
  type ProviderThreadId,
  type RunId,
} from "@stego-dev/contracts";
import { derivePendingBackgroundWork } from "@stego-dev/shared/orchestrationV2PendingBackgroundWork";

const COMPACT_COMMAND_PATTERN = /^\/compact(?:\s|$)/i;
const MIN_GROWTH_AFTER_COMPACTION_TOKENS = 5_000;

export type AutoCompactRecords = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "messages"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "turnItems"
  | "contextTransfers"
>;

export interface AutoCompactHistoryGuard {
  readonly providerThreadId: ProviderThreadId;
  readonly lastTriggeredAtTokens: number;
}

export interface AutoCompactDecision {
  readonly runId: RunId;
  readonly providerThreadId: ProviderThreadId;
  readonly usedTokens: number;
  readonly thresholdTokens: number;
}

/**
 * Decides whether a completed turn should trigger an automatic `/compact` based on the configured
 * token threshold, guarding against loops, busy turns, and pending background work.
 */
export function evaluateAutoCompactAfterRun(
  {
    thread,
    runs,
    messages,
    providerThreads,
    providerTurns,
    runtimeRequests,
    turnItems,
    contextTransfers,
  }: AutoCompactRecords,
  thresholdTokens: number,
  priorGuard?: AutoCompactHistoryGuard | null,
): AutoCompactDecision | null {
  if (!Number.isFinite(thresholdTokens) || thresholdTokens <= 0) return null;
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (!isListedThreadLineage(thread.lineage)) return null;
  if (
    runs.some(
      (run) => run.status === "preparing" || run.status === "starting" || run.status === "running",
    )
  ) {
    return null;
  }

  const latestRun = runs
    .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
    .reduce<(typeof runs)[number] | null>(
      (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
      null,
    );
  if (latestRun?.status !== "completed" || latestRun.completedAt === null) return null;

  const message = messages.find((candidate) => candidate.id === latestRun.userMessageId);
  if (message === undefined || COMPACT_COMMAND_PATTERN.test(message.text.trim())) return null;

  if (
    runtimeRequests.some((request) => request.status === "pending") ||
    contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    derivePendingBackgroundWork({
      latestRun,
      runs,
      providerThreads,
      turnItems: turnItems.filter(
        (item) => item.type !== "subagent" || item.origin !== "app_owned",
      ),
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  ) {
    return null;
  }

  const providerThread = providerThreads.find(
    (candidate) => candidate.id === thread.activeProviderThreadId,
  );
  if (
    providerThread === undefined ||
    providerThread.id !== latestRun.providerThreadId ||
    providerThread.providerInstanceId !== thread.providerInstanceId ||
    latestRun.providerInstanceId !== thread.providerInstanceId
  ) {
    return null;
  }

  const usages = providerTurns
    .filter((turn) => turn.providerThreadId === providerThread.id && turn.tokenUsage !== undefined)
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
  const usedTokens = usages[0]?.usedTokens ?? providerThread.contextUsage?.usedTokens;
  if (usedTokens === undefined || usedTokens < thresholdTokens) return null;

  // Avoid repeatedly compacting a session whose provider could not shrink it below the threshold.
  if (
    priorGuard != null &&
    priorGuard.providerThreadId === providerThread.id &&
    usedTokens < priorGuard.lastTriggeredAtTokens + MIN_GROWTH_AFTER_COMPACTION_TOKENS
  ) {
    return null;
  }

  return {
    runId: latestRun.id,
    providerThreadId: providerThread.id,
    usedTokens,
    thresholdTokens,
  };
}
