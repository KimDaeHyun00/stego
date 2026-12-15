import type { BotTask, EnvironmentId, ScopedThreadRef } from "@stego-dev/contracts";
import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { useGT } from "gt-react";
import { useEffect, useRef, type ReactNode } from "react";

import { useAssistantMessageText, useTimelineVisibleTurnItems } from "~/state/entities";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";

/**
 * The conversation renders from the task queue, not a thread timeline: ordinal is the one ordering
 * the bot's serial queue already guarantees, every prompt is something the owner actually said, and
 * replies are durable rows that survive thread compaction. Threads stay execution detail beneath.
 */

function UserBubble({ text }: { readonly text: string }) {
  if (text.trim().length === 0) return null;
  return (
    <div
      className={cn(
        "max-w-[85%] self-end rounded-2xl bg-muted px-3.5 py-2",
        "text-sm leading-relaxed whitespace-pre-wrap text-foreground",
      )}
    >
      {text}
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
}: {
  readonly tasks: ReadonlyArray<BotTask>;
  readonly environmentId: EnvironmentId;
  readonly renderApprovalCard?: (task: BotTask) => ReactNode;
}) {
  const gt = useGT();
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
                return task.kind === "chat" ? (
                  <StreamingChatReply task={task} environmentId={environmentId} />
                ) : null;
              case "awaiting_approval":
                return renderApprovalCard?.(task) ?? null;
              case "done":
                if (task.kind === "chat") {
                  return task.replyExcerpt !== null ? (
                    <BotMarkdown text={task.replyExcerpt} streaming={false} />
                  ) : null;
                }
                return task.outcomeDetail !== null ? (
                  <BotMarkdown text={task.outcomeDetail.summary} streaming={false} />
                ) : (
                  <StatusLine>{gt`Completed without a report.`}</StatusLine>
                );
              case "failed":
                return (
                  <StatusLine>
                    {task.outcomeDetail !== null
                      ? task.outcomeDetail.summary
                      : gt`This work failed.`}
                  </StatusLine>
                );
              case "cancelled":
                return <StatusLine>{gt`Cancelled.`}</StatusLine>;
            }
          })();
          return (
            <div key={task.id} className="contents">
              <UserBubble text={task.prompt} />
              {artifact}
            </div>
          );
        })}
      </div>
    </div>
  );
}
