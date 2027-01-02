import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import type { Bot, BotRoutine, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { replyWithSentMessages } from "@stego-dev/shared/toolOutput";
import { part, plural, T, useGT } from "gt-react";
import { CircleStopIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import type { BotActivity } from "~/state/bots";
import { useAssistantMessageText } from "~/state/entities";
import { ChildThreadApprovals } from "../chat/ChildThreadApprovals";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { BotTurnRoutines } from "./BotChatRoutines";
import {
  isLiveTask,
  liveReplyText,
  settledReplyText,
  splitLegacyReviewFeedback,
  stoppedBy,
  type BotExchange,
} from "./BotConversation.logic";
import {
  BotFailureText,
  isUnmetRule,
  OpenWorkRulesButton,
  useBotFailureText,
  VerifyAccountButton,
} from "./BotFailure";
import { BotMarkdown } from "./BotFiles";
import { BotHelpers } from "./BotHelpers";
import { BotLiveText } from "./BotLiveText";
import { BotLiveActivity, useBotLiveTurn } from "./BotLiveTurn";
import {
  BotTurnFrame,
  FoldingText,
  MessageAction,
  MessageActions,
  arriveClassName,
} from "./BotMessage";
import { BotRequestCards } from "./BotRequestCards";
import { BotLegacyReviewCard, BotReviewCard } from "./BotReviewCard";
import { BotTurnReceipt } from "./BotTurnReceipt";

export type BotTurnHandlers = {
  readonly onReply?: ((task: BotTask) => void) | undefined;
  readonly onRetry?: ((task: BotTask) => void) | undefined;
  /** Ends a turn, or takes one that has not begun out of the line. */
  readonly onStop?: ((task: BotTask) => void) | undefined;
  readonly onViewWork?: ((task: BotTask, opener: HTMLButtonElement) => void) | undefined;
  readonly renderPlan?: ((task: BotTask) => ReactNode) | undefined;
  /** What the bot keeps from this turn, or null. */
  readonly renderLearned?: ((task: BotTask) => ReactNode) | undefined;
  readonly onOpenRoutine?: ((routine: BotRoutine) => void) | undefined;
};

function QuietLine({ children }: { readonly children: ReactNode }) {
  return (
    <p className="flex min-h-5 items-center gap-2 text-xs text-muted-foreground">{children}</p>
  );
}

/** Reviews run in their own thread, so each one shows the prompts its own turn is blocked on. */
function TurnReviews({
  exchange,
  botName,
  environmentId,
  renderPlan,
}: {
  readonly exchange: BotExchange;
  readonly botName: string;
  readonly environmentId: EnvironmentId;
} & Pick<BotTurnHandlers, "renderPlan">) {
  const { task, reviews } = exchange;
  if (reviews.length === 0) {
    if (task === null) return null;
    return splitLegacyReviewFeedback(task.prompt).legacyFeedbacks.map((feedback) => (
      <BotLegacyReviewCard
        key={`${feedback.round}:${feedback.summary}`}
        round={feedback.round}
        summary={feedback.summary}
      />
    ));
  }
  return reviews.map((review) => (
    <BotReview
      key={review.id}
      review={review}
      botName={botName}
      environmentId={environmentId}
      renderPlan={renderPlan}
    />
  ));
}

export function BotReview({
  review,
  botName,
  environmentId,
  renderPlan,
}: {
  readonly review: BotTask;
  readonly botName: string;
  readonly environmentId: EnvironmentId;
} & Pick<BotTurnHandlers, "renderPlan">) {
  const threadRef =
    (review.status === "active" || review.status === "planning") && review.threadId !== null
      ? scopeThreadRef(environmentId, review.threadId)
      : null;
  return (
    <BotReviewCard review={review}>
      {threadRef === null ? null : (
        <>
          <ChildThreadApprovals threadRef={threadRef} />
          <BotRequestCards
            key={threadRef.threadId}
            threadRef={threadRef}
            botName={botName}
            taskId={review.id}
          />
        </>
      )}
      {review.status === "awaiting_approval" ? (renderPlan?.(review) ?? null) : null}
    </BotReviewCard>
  );
}

/**
 * The bot's side of one exchange, from the first sign of life to the settled answer. It stays one
 * component the whole way, so the text a reader is following never remounts when the turn ends.
 */
export function BotTurn({
  bot,
  exchange,
  task,
  environmentId,
  activity,
  waitingOnOwner,
  stopping,
  routines,
  roster,
  allTasks,
  partsAtWork,
  onReply,
  onRetry,
  onStop,
  onViewWork,
  renderPlan,
  renderLearned,
  onOpenRoutine,
}: {
  readonly bot: Bot;
  readonly exchange: BotExchange;
  readonly task: BotTask;
  readonly environmentId: EnvironmentId;
  /** Set on the newest turn only: its avatar wears the bot's current mood. */
  readonly activity: BotActivity | undefined;
  readonly waitingOnOwner: boolean;
  readonly stopping: boolean;
  /** Those the bot set up or changed in this turn, its own and those of bots it leads. */
  readonly routines: ReadonlyArray<BotRoutine>;
  readonly roster: ReadonlyArray<Bot>;
  readonly allTasks: ReadonlyArray<BotTask>;
  /** How many other bots have a part of this work. Stop ends those parts too. */
  readonly partsAtWork: number;
} & BotTurnHandlers) {
  const gt = useGT();
  const live = isLiveTask(task);
  const threadRef =
    live && task.threadId !== null ? scopeThreadRef(environmentId, task.threadId) : null;
  const turn = useBotLiveTurn(live ? task : null, threadRef);
  const streamed = useAssistantMessageText(threadRef, turn.textItemId);
  const failure = useBotFailureText(task);
  const verificationUrl = task.failureDetail?.verificationUrl;
  // A planning turn streams its plan in the agent's own markup; the card shows it once it is whole.
  const text = !live
    ? settledReplyText(task)
    : task.status === "planning"
      ? ""
      : replyWithSentMessages(turn.sent, liveReplyText(streamed ?? turn.rowText));
  // The engine's own words on what holds the work up, where the line above does not say it all.
  // What the bot itself put off, its reply has told.
  const trouble =
    !live ||
    task.failureDetail === null ||
    task.failureDetail.class === "usage_limit" ||
    (task.failureDetail.code === "waits_until" && text !== "")
      ? null
      : task.failureDetail.message;
  // Nothing runs for it while it is in line, so there is no time to count.
  const startedAt = task.status === "queued" ? null : task.startedAt;
  const isWork = task.kind === "task";
  const openWork =
    onViewWork === undefined ? undefined : (opener: HTMLButtonElement) => onViewWork(task, opener);
  const planned =
    task.status === "awaiting_approval" || (task.plan !== null && task.status !== "planning");
  const settledSilently = !live && text === "";
  const copies = !isWork && task.status === "done" && text !== "";
  const learned = renderLearned?.(task) ?? null;
  const scheduled = onOpenRoutine !== undefined && routines.length > 0;
  const isStopping = stopping || turn.phase === "stopping";
  const stopper = stoppedBy(task, roster, allTasks);
  // The composer has a Stop of its own, but gives the place to Send as soon as there are words.
  const stop =
    !live || onStop === undefined || (task.status !== "queued" && task.threadId === null) ? null : (
      <MessageAction
        icon={CircleStopIcon}
        label={
          isStopping
            ? gt`Stopping…`
            : partsAtWork === 0
              ? gt`Stop this work`
              : gt`${plural(
                  { count: partsAtWork },
                  {
                    one: part`Stop this work and what ${{ count: partsAtWork }} other bot does for it`,
                    other: part`Stop this work and what ${{ count: partsAtWork }} other bots do for it`,
                  },
                )}`
        }
        disabled={isStopping}
        onClick={() => onStop(task)}
      />
    );
  const receipt =
    isWork && task.status === "done" ? (
      <BotTurnReceipt
        task={task}
        waitingOnOwner={waitingOnOwner}
        newest={activity !== undefined}
        replyIsSummary={task.replyExcerpt === null}
        copyText={text}
        onReply={onReply === undefined ? undefined : () => onReply(task)}
        onViewWork={openWork}
      />
    ) : null;

  return (
    <BotTurnFrame
      bot={bot}
      activity={activity}
      live={live}
      at={live ? null : (task.completedAt ?? task.startedAt)}
    >
      {planned ? (renderPlan?.(task) ?? null) : null}
      {live && text === "" ? (
        <div className="flex min-h-6 max-w-full min-w-0 items-center gap-1">
          <BotLiveActivity
            live={turn}
            planning={task.status === "planning"}
            startedAt={startedAt}
            environmentId={environmentId}
            onOpen={openWork}
          />
          {stop}
        </div>
      ) : null}
      {text !== "" || receipt !== null ? (
        <div
          data-bot-reply=""
          className={cn(
            "relative w-full min-w-0 text-sm leading-relaxed text-foreground starting:translate-y-2",
            arriveClassName,
          )}
        >
          {text === "" ? null : (
            <div
              ref={live ? observeVisibleAnimation : undefined}
              className={cn("min-w-0", live && turn.phase === "writing" && "reply-caret")}
            >
              <BotMarkdown
                text={text}
                previewMarkdownFences
                isStreaming={live}
                streamingId={task.id}
                lineBreaks
              />
            </div>
          )}
          {receipt}
          {copies ? (
            <MessageActions
              // With something below the reply, a button that comes and goes would leave a hole.
              pinned={activity !== undefined || learned !== null || scheduled}
              className="absolute -start-1.5 top-full pt-0.5"
            >
              <MessageCopyButton text={text} size="icon-xs" variant="ghost" />
            </MessageActions>
          ) : null}
        </div>
      ) : null}
      {live && text !== "" ? (
        <div className="flex min-h-6 max-w-full min-w-0 items-center gap-1">
          <div
            inert={turn.phase === "writing"}
            className="min-w-0 transition-opacity duration-200 ease-out motion-reduce:transition-none inert:opacity-0"
          >
            <BotLiveActivity
              live={turn}
              planning={false}
              startedAt={startedAt}
              environmentId={environmentId}
              onOpen={openWork}
            />
          </div>
          {stop}
        </div>
      ) : null}
      {trouble === null ? null : (
        <div className="-mt-1 max-w-2xl min-w-0 ps-6 text-xs leading-5 text-muted-foreground">
          <FoldingText text={trouble} />
        </div>
      )}
      {learned === null ? null : (
        // Beside the copy button, which hangs below the reply.
        <div className={cn("max-w-full min-w-0", copies && "-mt-1 ps-6")}>{learned}</div>
      )}
      {scheduled ? (
        <BotTurnRoutines
          environmentId={environmentId}
          bot={bot}
          routines={routines}
          roster={roster}
          onOpen={onOpenRoutine}
          // The copy button hangs below the reply.
          className={copies && learned === null ? "mt-6" : undefined}
        />
      ) : null}
      {task.threadId === null ? null : (
        <BotHelpers
          threadRef={scopeThreadRef(environmentId, task.threadId)}
          taskId={task.id}
          className={copies && learned === null && !scheduled ? "mt-6" : undefined}
        />
      )}
      {/* What was set aside shares its thread with the work that goes on meanwhile. */}
      {threadRef === null || task.status === "queued" ? null : (
        <>
          <div className="w-full max-w-2xl min-w-0 empty:hidden">
            <ChildThreadApprovals threadRef={threadRef} />
          </div>
          <BotRequestCards
            key={threadRef.threadId}
            threadRef={threadRef}
            botName={bot.name}
            // A run that a helper woke asks here too, and it may belong to an earlier turn or to none.
            taskId={null}
          />
        </>
      )}
      {task.status === "reviewing" && exchange.reviews.length === 0 ? (
        <span
          ref={observeVisibleAnimation}
          className="flex min-h-5 items-center gap-2 text-xs text-secondary-label"
        >
          <DotMatrix mark="scanning" />
          <BotLiveText>{gt`Being checked by a fresh reviewer.`}</BotLiveText>
        </span>
      ) : null}
      {task.status === "failed" ? (
        <div
          role="alert"
          className={cn(
            "flex w-full max-w-2xl min-w-0 flex-col gap-2 text-sm leading-relaxed starting:translate-y-2",
            arriveClassName,
          )}
        >
          <span className="flex min-w-0 items-start gap-2">
            <DotMatrix mark="failed" className="mt-0.75" />
            <span className="min-w-0 wrap-anywhere text-foreground">
              {failure === null ? gt`This wasn't finished.` : <BotFailureText failure={failure} />}
            </span>
          </span>
          {onRetry === undefined &&
          openWork === undefined &&
          !isUnmetRule(task) &&
          verificationUrl === undefined ? null : (
            <span data-message-actions="" className="flex flex-wrap items-center gap-1.5 ps-6">
              {verificationUrl === undefined ? null : <VerifyAccountButton url={verificationUrl} />}
              {isUnmetRule(task) ? <OpenWorkRulesButton environmentId={environmentId} /> : null}
              {onRetry === undefined ? null : (
                <Button variant="outline" size="xs" onClick={() => onRetry(task)}>
                  <T>Try again</T>
                </Button>
              )}
              {openWork === undefined ? null : (
                <Button
                  variant="ghost-muted"
                  size="xs"
                  // Alone in the row its words line up with the message, not its invisible edge.
                  className="first:-ms-2"
                  onClick={(event) => openWork(event.currentTarget)}
                >
                  <T context="opens the work a bot did">View work</T>
                </Button>
              )}
            </span>
          )}
        </div>
      ) : null}
      {task.status === "cancelled" ? (
        <div className="flex min-h-6 flex-wrap items-center gap-x-2">
          <QuietLine>
            <DotMatrix mark="stopped" />
            {stopper === null
              ? gt({ context: "the owner stopped the bot while it was working" })`Stopped`
              : gt({
                  context: "another bot stopped the bot while it was working",
                })`Stopped by ${{ bot: stopper.name }}`}
          </QuietLine>
          <MessageActions pinned={activity !== undefined}>
            {text === "" ? null : <MessageCopyButton text={text} size="icon-xs" variant="ghost" />}
            {openWork === undefined ? null : (
              <Button
                variant="ghost-muted"
                size="xs"
                onClick={(event) => openWork(event.currentTarget)}
              >
                <T context="opens the work a bot did">View work</T>
              </Button>
            )}
          </MessageActions>
          {task.stop?.reason == null ? null : (
            <p className="basis-full ps-6 text-xs leading-5 wrap-anywhere text-muted-foreground">
              {task.stop.reason}
            </p>
          )}
        </div>
      ) : null}
      {settledSilently && task.status === "done" && !isWork ? (
        <QuietLine>{gt`Finished without anything to add.`}</QuietLine>
      ) : null}
      <TurnReviews
        exchange={exchange}
        botName={bot.name}
        environmentId={environmentId}
        renderPlan={renderPlan}
      />
    </BotTurnFrame>
  );
}
