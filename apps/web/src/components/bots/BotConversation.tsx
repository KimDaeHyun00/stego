import type {
  BotTask,
  EnvironmentId,
  ProviderApprovalDecision,
  RuntimeRequestId,
  ScopedThreadRef,
} from "@stego-dev/contracts";
import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { derivePendingThreadRequests } from "@stego-dev/client-runtime/state/thread-requests";
import { useGT } from "gt-react";
import { ClipboardListIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  useAssistantMessageText,
  useQuietThreadProjection,
  useTimelineVisibleTurnItems,
} from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { cn } from "~/lib/utils";
import { useClientSettings } from "~/hooks/useSettings";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";

/**
 * The conversation renders from the task queue, not a thread timeline: ordinal is the one ordering
 * the bot's serial queue already guarantees, every prompt is something the owner actually said, and
 * replies are durable rows that survive thread compaction. Threads stay execution detail beneath.
 */

/**
 * Runtime approvals of the task's live turn, inline in the conversation. Chat runs behind the
 * approval boundary: without this surface a permission request would stall the run — and the
 * serial queue behind it — with no way for the owner to answer. Responses travel the ordinary
 * runtime-request path, which the intake deliberately keeps open for bot-owned threads.
 */
function RuntimeApprovalCards({
  task,
  environmentId,
}: {
  readonly task: BotTask;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const threadRef = task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId);
  // The quiet projection: permission prompts are structural, and streaming text would only
  // re-render this small card for nothing.
  const structure = useQuietThreadProjection(threadRef);
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const [respondingIds, setRespondingIds] = useState<ReadonlyArray<RuntimeRequestId>>([]);
  if (structure === null || task.threadId === null) return null;
  const pending = derivePendingThreadRequests(structure.projection);
  if (pending.approvals.length === 0) return null;
  const threadId = task.threadId;

  const respond = async (requestId: RuntimeRequestId, decision: ProviderApprovalDecision) => {
    if (respondingIds.includes(requestId)) return;
    setRespondingIds((existing) => [...existing, requestId]);
    await respondToApproval({ environmentId, input: { threadId, requestId, decision } });
    setRespondingIds((existing) => existing.filter((id) => id !== requestId));
  };

  return (
    <>
      {pending.approvals.map((approval) => (
        <section
          key={approval.requestId}
          className="self-start rounded-xl border border-warning/35 bg-warning-surface px-3 py-2.5"
        >
          <p className="text-xs font-medium text-warning-foreground">
            {gt`The bot is asking for permission`}
          </p>
          {approval.detail === undefined ? null : (
            <p className="mt-1 text-sm whitespace-pre-wrap text-foreground/90">{approval.detail}</p>
          )}
          {approval.reason === undefined ? null : (
            <p className="mt-1 text-xs text-muted-foreground">{approval.reason}</p>
          )}
          <div className="mt-2 flex items-center justify-end gap-2">
            <ComposerPendingApprovalActions
              requestId={approval.requestId}
              isResponding={respondingIds.includes(approval.requestId)}
              canRespond={approval.responseCapability === "live"}
              options={approval.options}
              onRespondToApproval={respond}
            />
          </div>
        </section>
      ))}
    </>
  );
}

function UserBubble({
  text,
  promotion,
}: {
  readonly text: string;
  readonly promotion?: { readonly label: string; readonly onPromote: () => void } | undefined;
}) {
  if (text.trim().length === 0) return null;
  return (
    <div className="group flex max-w-[85%] items-start gap-1.5 self-end">
      {promotion !== undefined ? (
        <button
          type="button"
          onClick={promotion.onPromote}
          aria-label={promotion.label}
          className={cn(
            "mt-1.5 shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground/60 outline-hidden",
            "opacity-0 transition-opacity motion-reduce:transition-none group-hover:opacity-100",
            "pointer-coarse:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            "hover:bg-muted hover:text-foreground",
          )}
        >
          <ClipboardListIcon className="size-3.5" aria-hidden />
        </button>
      ) : null}
      <div
        className={cn(
          "min-w-0 rounded-2xl bg-muted px-3.5 py-2",
          "text-sm leading-relaxed whitespace-pre-wrap text-foreground",
        )}
      >
        {text}
      </div>
    </div>
  );
}

function BotMarkdown({ text, streaming }: { readonly text: string; readonly streaming: boolean }) {
  if (text.trim().length === 0) return null;
  return (
    <div className="max-w-[85%] self-start text-sm leading-relaxed text-foreground/95">
      <ChatMarkdown
        text={text}
        previewMarkdownFences
        cwd={undefined}
        isStreaming={streaming}
        streamingId="bot-reply"
        lineBreaks
      />
    </div>
  );
}

/** The live tail of an in-flight chat turn: the home thread's latest assistant text as it streams. */
function StreamingChatReply({
  task,
  environmentId,
}: {
  readonly task: BotTask;
  readonly environmentId: EnvironmentId;
}) {
  const threadRef = task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId);
  const rows = useTimelineVisibleTurnItems(threadRef);
  const lastAssistant = rows.findLast(
    (row) => row.item.type === "assistant_message" && "text" in row.item,
  );
  if (threadRef === null || lastAssistant === undefined) return null;
  return (
    <StreamingChatText
      threadRef={threadRef}
      itemId={lastAssistant.item.id}
      fallbackText={(lastAssistant.item as { readonly text?: string }).text ?? ""}
    />
  );
}

function StreamingChatText({
  threadRef,
  itemId,
  fallbackText,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly itemId: string;
  readonly fallbackText: string;
}) {
  const liveText = useAssistantMessageText(threadRef, itemId as never);
  return <BotMarkdown text={liveText ?? fallbackText} streaming />;
}

function StatusLine({ children }: { readonly children: ReactNode }) {
  return <p className="self-start text-xs text-muted-foreground/80 italic">{children}</p>;
}

export function BotConversation({
  tasks,
  environmentId,
  renderApprovalCard,
  onPromoteToTask,
}: {
  readonly tasks: ReadonlyArray<BotTask>;
  readonly environmentId: EnvironmentId;
  readonly renderApprovalCard?: (task: BotTask) => ReactNode;
  readonly onPromoteToTask?: ((prompt: string) => void) | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  // The reset time is the viewer's local time; naming the zone keeps it unambiguous —
  // same rule the thread timeline's failure rows follow.
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Keeps the scroll position of the conversation's DOM node in step with new content: pinned to
  // the end while the reader is near it, left alone once they scroll up into the backlog.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- syncs the scroll container's DOM position with the latest rows
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const nearEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
    if (nearEnd) node.scrollTop = node.scrollHeight;
  });

  // A needs-input wait is a live state, not history: only the latest task may show it, since
  // any newer message is itself the owner's answer.
  const latestOrdinal = tasks.reduce((best, task) => Math.max(best, task.ordinal), -1);
  const failureClassLabels: Record<string, string> = {
    usage_limit: gt`Usage limit`,
    provider_error: gt`Provider error`,
    transport_error: gt`Connection error`,
    permission_error: gt`Permission error`,
    validation_error: gt`Validation error`,
  };
  return (
    <div ref={scrollRef} className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-5 py-4 sm:px-6">
        {tasks.map((task) => {
          const artifact = (() => {
            switch (task.status) {
              case "queued":
                return null;
              case "planning":
              case "active":
                return (
                  <>
                    {task.kind === "chat" ? (
                      <StreamingChatReply task={task} environmentId={environmentId} />
                    ) : null}
                    <RuntimeApprovalCards task={task} environmentId={environmentId} />
                  </>
                );
              case "awaiting_approval":
                return renderApprovalCard?.(task) ?? null;
              case "done":
                if (task.kind === "chat") {
                  return task.replyExcerpt !== null ? (
                    <BotMarkdown text={task.replyExcerpt} streaming={false} />
                  ) : null;
                }
                return (
                  <>
                    {task.outcomeDetail !== null ? (
                      <>
                        <BotMarkdown text={task.outcomeDetail.summary} streaming={false} />
                        {task.outcomeDetail.verification !== null ? (
                          <StatusLine>
                            {gt`Verified: ${{ detail: task.outcomeDetail.verification }}`}
                          </StatusLine>
                        ) : null}
                      </>
                    ) : task.outcome === "malformed_completion" ? (
                      <StatusLine>
                        {gt`Finished, but its completion report was malformed.`}
                      </StatusLine>
                    ) : task.outcome === "completed_unverified" ? (
                      <StatusLine>{gt`Finished without a verification report.`}</StatusLine>
                    ) : (
                      <StatusLine>{gt`Completed without a report.`}</StatusLine>
                    )}
                    {task.outcome === "needs_input" && task.ordinal === latestOrdinal ? (
                      <StatusLine>{gt`Waiting for your answer.`}</StatusLine>
                    ) : null}
                  </>
                );
              case "failed":
                return (
                  <>
                    <StatusLine>
                      {task.outcomeDetail !== null
                        ? task.outcomeDetail.summary
                        : gt`This work failed.`}
                    </StatusLine>
                    {task.failureDetail !== null ? (
                      <>
                        <StatusLine>
                          {failureClassLabels[task.failureDetail.class] ?? gt`Error`}
                          {": "}
                          {task.failureDetail.message}
                        </StatusLine>
                        {task.failureDetail.class === "usage_limit" &&
                        task.failureDetail.resetAt != null ? (
                          <StatusLine>
                            {gt`Retry after ${{
                              resetTime: `${formatUpcomingTimestamp(task.failureDetail.resetAt, timestampFormat, undefined, timeZone)} (${timeZone})`,
                            }}.`}
                          </StatusLine>
                        ) : null}
                      </>
                    ) : null}
                  </>
                );
              case "cancelled":
                return <StatusLine>{gt`Cancelled.`}</StatusLine>;
            }
          })();
          return (
            <div key={task.id} className="contents">
              <UserBubble
                text={task.prompt}
                promotion={
                  task.kind === "chat" && onPromoteToTask !== undefined
                    ? {
                        label: gt`Send this as work`,
                        onPromote: () => onPromoteToTask(task.prompt),
                      }
                    : undefined
                }
              />
              {artifact}
            </div>
          );
        })}
      </div>
    </div>
  );
}
