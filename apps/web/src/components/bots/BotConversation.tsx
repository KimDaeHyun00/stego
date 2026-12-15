import type { ScopedThreadRef } from "@stego-dev/contracts";
import { useEffect, useRef, type ReactNode } from "react";

import { useAssistantMessageText, useTimelineVisibleTurnItems } from "~/state/entities";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";

function BotReplyRow({
  threadRef,
  itemId,
  fallbackText,
  streaming,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly itemId: string;
  readonly fallbackText: string;
  readonly streaming: boolean;
}) {
  const liveText = useAssistantMessageText(threadRef, itemId as never);
  const text = liveText ?? fallbackText;
  if (text.trim().length === 0 && !streaming) return null;
  return (
    <div className="max-w-[85%] self-start text-sm leading-relaxed text-foreground/95">
      <ChatMarkdown
        text={text}
        previewMarkdownFences
        cwd={undefined}
        isStreaming={streaming}
        streamingId={itemId}
        lineBreaks
      />
    </div>
  );
}

/**
 * The bot's thread read as a messenger conversation: owner bubbles on the right, the bot's prose
 * on the left. Tool calls, diffs and the rest of the execution log stay out of this surface — they
 * belong to the work panel — so what remains is what the two actually said.
 */
export function BotConversation({
  threadRef,
  trailing,
}: {
  readonly threadRef: ScopedThreadRef;
  /** Cards that belong at the live end of the conversation, such as a plan awaiting the owner. */
  readonly trailing?: ReactNode;
}) {
  const rows = useTimelineVisibleTurnItems(threadRef);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const conversationRows = rows.filter(
    (row) =>
      (row.item.type === "user_message" || row.item.type === "assistant_message") &&
      "text" in row.item,
  );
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
        {conversationRows.map((row) => {
          if (row.item.type === "user_message") {
            const text = (row.item as { readonly text?: string }).text ?? "";
            if (text.trim().length === 0) return null;
            return (
              <div
                key={row.item.id}
                className={cn(
                  "max-w-[85%] self-end rounded-2xl bg-muted px-3.5 py-2",
                  "text-sm leading-relaxed whitespace-pre-wrap text-foreground",
                )}
              >
                {text}
              </div>
            );
          }
          return (
            <BotReplyRow
              key={row.item.id}
              threadRef={threadRef}
              itemId={row.item.id}
              fallbackText={(row.item as { readonly text?: string }).text ?? ""}
              streaming={row.item.type === "assistant_message" && row.item.streaming === true}
            />
          );
        })}
        {trailing}
      </div>
    </div>
  );
}
