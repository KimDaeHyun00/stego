import type { BotTask } from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, PanelRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { MessageCopyButton } from "../chat/MessageCopyButton";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { taskDurationMs } from "./BotConversation.logic";
import { BotMarkdown } from "./BotFiles";
import { MessageActions } from "./BotMessage";
import { BotOutcomeMark, useBotOutcome } from "./BotOutcome";

export function ReceiptDetail({
  title,
  children,
}: {
  readonly title: ReactNode;
  readonly children: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="font-medium text-foreground">{title}</dt>
      <dd className="min-w-0">
        <BotMarkdown
          text={children}
          lineBreaks
          className="text-xs leading-5 text-muted-foreground"
        />
      </dd>
    </div>
  );
}

/** Why finished work counts as unverified, when it does. */
export function useBotReportNote(task: BotTask): string | null {
  const gt = useGT();
  if (task.outcome === "malformed_completion") {
    return gt`Finished, but it isn't clear whether the result was checked.`;
  }
  return task.outcome === "completed_unverified"
    ? gt`Finished. The result has not been checked.`
    : null;
}

/** How the work ended, on one line under the answer. The report itself opens on request. */
export function BotTurnReceipt({
  task,
  waitingOnOwner,
  newest,
  replyIsSummary,
  copyText,
  onReply,
  onViewWork,
}: {
  readonly task: BotTask;
  readonly waitingOnOwner: boolean;
  readonly newest: boolean;
  /** The bubble already shows the report's summary, so the details do not repeat it. */
  readonly replyIsSummary: boolean;
  readonly copyText: string;
  readonly onReply?: (() => void) | undefined;
  readonly onViewWork?: ((opener: HTMLButtonElement) => void) | undefined;
}) {
  const messages = useMessages();
  const outcome = useBotOutcome(task, waitingOnOwner);
  const note = useBotReportNote(task);
  if (outcome === null) return null;
  const detail = task.outcomeDetail;
  const summary = detail !== null && !replyIsSummary ? detail.summary : null;
  const verification = detail?.verification ?? null;
  const remainingRisks = detail?.remainingRisks ?? null;
  const expandable =
    summary !== null || verification !== null || remainingRisks !== null || note !== null;
  const durationMs = taskDurationMs(task);
  return (
    <div className="mt-2 text-xs first:mt-0">
      <Collapsible>
        <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1.5">
          <BotOutcomeMark tone={outcome.tone} />
          <span
            className={
              outcome.tone === "question"
                ? "text-info-foreground"
                : outcome.tone === "error"
                  ? "text-error-foreground"
                  : "text-muted-foreground"
            }
          >
            {outcome.label}
          </span>
          {durationMs === null ? null : (
            <span className="text-muted-foreground tabular-nums">
              {formatDuration(durationMs, messages)}
            </span>
          )}
          <MessageActions pinned={newest || waitingOnOwner} className="min-w-0 shrink flex-wrap">
            {copyText === "" ? null : (
              <MessageCopyButton text={copyText} size="icon-xs" variant="ghost" />
            )}
            {expandable ? (
              <CollapsibleTrigger
                render={<Button variant="ghost-muted" size="xs" />}
                className="group/details"
              >
                <span className="@max-[26rem]/conversation:sr-only">
                  <T context="opens the report on finished bot work">Details</T>
                </span>
                <ChevronDownIcon
                  aria-hidden
                  className="transition-transform duration-200 motion-reduce:transition-none group-data-panel-open/details:rotate-180"
                />
              </CollapsibleTrigger>
            ) : null}
            {onViewWork === undefined ? null : (
              <Button
                variant="ghost-muted"
                size="xs"
                onClick={(event) => onViewWork(event.currentTarget)}
              >
                <PanelRightIcon aria-hidden className="hidden @max-[26rem]/conversation:block" />
                <span className="@max-[26rem]/conversation:sr-only">
                  <T context="opens the work a bot did">View work</T>
                </span>
              </Button>
            )}
            {waitingOnOwner && onReply !== undefined ? (
              <Button size="xs" variant="outline" className="ms-1" onClick={onReply}>
                <T context="verb, answer the bot's question">Reply</T>
              </Button>
            ) : null}
          </MessageActions>
        </div>
        {expandable ? (
          <CollapsiblePanel>
            <dl className="flex flex-col gap-2.5 pt-2 pb-1">
              {note === null ? null : <p className="leading-5 text-muted-foreground">{note}</p>}
              {summary === null ? null : (
                <ReceiptDetail title={<T>Summary</T>}>{summary}</ReceiptDetail>
              )}
              {verification === null ? null : (
                <ReceiptDetail title={<T>Verification</T>}>{verification}</ReceiptDetail>
              )}
              {remainingRisks === null ? null : (
                <ReceiptDetail title={<T>Remaining risks</T>}>{remainingRisks}</ReceiptDetail>
              )}
            </dl>
          </CollapsiblePanel>
        ) : null}
      </Collapsible>
    </div>
  );
}
