import type { BotTask, EnvironmentId } from "@stego-dev/contracts";
import { T, part, plural, useGT } from "gt-react";
import { ChevronDownIcon, ClipboardListIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { openMessageMenu } from "~/contextMenuActions";
import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { exchangeMessageText, withModelNames, type BotExchange } from "./BotConversation.logic";
import { BotMessageAttachments } from "./BotMessageAttachments";

const VISIBLE_ROWS = 3;

/** One message in line. It opens to all of its words and files, since it is nowhere else yet. */
function QueuedMessage({
  exchange,
  environmentId,
  cancelling,
  onCancel,
}: {
  readonly exchange: BotExchange;
  readonly environmentId: EnvironmentId;
  readonly cancelling: "this" | "other" | null;
  readonly onCancel: ((task: BotTask) => void) | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { task, outgoing } = exchange;
  const text = withModelNames(exchangeMessageText(exchange));
  const attachmentCount = outgoing?.attachments.length ?? task?.attachments?.length ?? 0;
  const kind = task?.kind ?? outgoing?.kind ?? "chat";
  return (
    <li
      data-bot-task-id={task?.id}
      onContextMenu={(event) => openMessageMenu(event)}
      className="flex max-w-[85%] min-w-0 origin-bottom-right items-start gap-1 rounded-2xl rounded-ee-md border border-dashed border-muted-foreground/40 py-1 ps-1 pe-1 text-sm text-muted-foreground transition-[opacity,translate,scale] duration-450 ease-spring starting:translate-y-3 starting:scale-95 starting:opacity-0 motion-reduce:transition-none"
    >
      <span className="flex min-w-0 flex-col items-end gap-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="flex max-w-full min-w-0 cursor-pointer items-start gap-1 rounded-xl px-2 text-left leading-6 outline-hidden transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
        >
          {kind === "task" ? (
            <ClipboardListIcon
              role="img"
              aria-label={gt({ context: "label on a message that was sent as tracked work" })`Task`}
              className="mt-1 size-3.5 shrink-0"
            />
          ) : null}
          <span
            dir="auto"
            className={cn(
              "min-w-0",
              open ? "max-h-40 overflow-y-auto whitespace-pre-wrap wrap-anywhere" : "truncate",
            )}
          >
            {text}
          </span>
          {attachmentCount > 0 ? (
            <span className="flex shrink-0 items-center gap-0.5 text-2xs leading-6 tabular-nums">
              <PaperclipIcon aria-hidden className="size-3" />
              {attachmentCount}
            </span>
          ) : null}
        </button>
        {open && attachmentCount > 0 ? (
          <BotMessageAttachments task={task} outgoing={outgoing} environmentId={environmentId} />
        ) : null}
      </span>
      {task === null || onCancel === undefined ? null : (
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs-pill"
              data-message-actions=""
              aria-label={gt`Cancel queued task`}
              disabled={cancelling !== null}
              onClick={() => onCancel(task)}
            />
          }
          label={gt`Take it out of the line`}
        >
          {cancelling === "this" ? <Spinner size="sm" /> : <XIcon aria-hidden />}
        </SharedTooltipTrigger>
      )}
    </li>
  );
}

/**
 * Messages in line behind the work the bot is on. Dashed and unfilled like the thread composer's
 * queue: said, but not read yet. Each one moves up into the conversation when its turn starts.
 */
export function BotQueueDock({
  waiting,
  botName,
  onHold = false,
  environmentId,
  cancellingId,
  onCancel,
  onStopAll,
}: {
  readonly waiting: ReadonlyArray<BotExchange>;
  readonly botName: string;
  /** Archived: nothing here starts until the bot is back. */
  readonly onHold?: boolean;
  readonly environmentId: EnvironmentId;
  readonly cancellingId: string | null;
  readonly onCancel: ((task: BotTask) => void) | undefined;
  /** Ends the work at hand and all that is in line. Absent where there is nothing it could do. */
  readonly onStopAll?: (() => void) | undefined;
}) {
  const gt = useGT();
  const listId = useId();
  const [showAll, setShowAll] = useState(false);
  if (waiting.length === 0) return null;
  const collapsible = waiting.length > VISIBLE_ROWS;
  const visible = collapsible && !showAll ? waiting.slice(0, VISIBLE_ROWS - 1) : waiting;
  return (
    <section
      data-bot-queue=""
      aria-label={gt`${plural(
        { count: waiting.length },
        {
          one: part`${{ count: waiting.length }} message waiting for ${{ bot: botName }}`,
          other: part`${{ count: waiting.length }} messages waiting for ${{ bot: botName }}`,
        },
      )}`}
      className="flex min-w-0 flex-col items-end gap-1.5"
    >
      <span className="flex items-center gap-1.5 pe-1 text-2xs text-muted-foreground">
        <DotMatrix mark={onHold ? "paused" : "queued"} />
        {onHold
          ? gt`Waits until ${{ bot: botName }} is unarchived`
          : gt`Waits until ${{ bot: botName }} is free`}
        {onStopAll === undefined ? null : (
          <>
            <span aria-hidden>·</span>
            <InlineButton tone="muted" touchTarget="padded" onClick={onStopAll}>
              <T context="ends what the bot is on and everything that waits in its line">
                Stop all
              </T>
            </InlineButton>
          </>
        )}
      </span>
      <ol
        id={listId}
        className={cn(
          "flex w-full min-w-0 flex-col items-end gap-1.5",
          showAll && "max-h-52 overflow-y-auto",
        )}
      >
        {visible.map((exchange) => (
          <QueuedMessage
            key={exchange.key}
            exchange={exchange}
            environmentId={environmentId}
            cancelling={
              cancellingId === null ? null : cancellingId === exchange.task?.id ? "this" : "other"
            }
            onCancel={onCancel}
          />
        ))}
      </ol>
      {collapsible ? (
        <span className="pe-1 text-xs">
          <InlineButton
            tone="muted"
            aria-expanded={showAll}
            aria-controls={listId}
            onClick={() => setShowAll((current) => !current)}
          >
            {showAll ? (
              <T>Show fewer</T>
            ) : (
              gt`${plural(
                { count: waiting.length },
                {
                  one: part`Show all ${{ count: waiting.length }} queued`,
                  other: part`Show all ${{ count: waiting.length }} queued`,
                },
              )}`
            )}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                showAll && "rotate-180",
              )}
            />
          </InlineButton>
        </span>
      ) : null}
    </section>
  );
}
