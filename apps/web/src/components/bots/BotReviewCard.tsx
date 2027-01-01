import type { BotTask } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import {
  BotFailureText,
  useBotFailureText,
  useBotWaitText,
  VerifyAccountButton,
} from "./BotFailure";
import { arriveClassName } from "./BotMessage";

type ReviewTone =
  | "queued"
  | "unverified"
  | "live"
  | "paused"
  | "passed"
  | "sent-back"
  | "failed"
  | "stopped";

function useReviewStatus(review: BotTask): { readonly label: string; readonly tone: ReviewTone } {
  const gt = useGT();
  switch (review.status) {
    case "queued":
      return { label: gt`Queued`, tone: "queued" };
    case "planning":
    case "active":
    case "awaiting_approval":
    case "reviewing":
      return { label: gt`In review`, tone: "live" };
    case "done":
      if (review.outcome === "verified") return { label: gt`Passed`, tone: "passed" };
      if (review.outcome === "failed" || review.outcome === "needs_input") {
        return { label: gt`Sent back`, tone: "sent-back" };
      }
      return { label: gt`No verdict`, tone: "unverified" };
    case "failed":
      return { label: gt`Failed`, tone: "failed" };
    case "cancelled":
      return { label: gt`Cancelled`, tone: "stopped" };
  }
}

const marks: Record<ReviewTone, DotMatrixMark> = {
  queued: "queued",
  unverified: "done",
  live: "scanning",
  paused: "paused",
  passed: "done",
  "sent-back": "problem",
  failed: "failed",
  stopped: "stopped",
};

function ReviewFrame({
  round,
  label,
  tone,
  children,
  ...props
}: {
  readonly round: string;
  readonly label: string;
  readonly tone: ReviewTone;
  readonly children?: ReactNode;
  readonly "data-bot-task-id"?: string;
  readonly "data-bot-review-task-id"?: string;
}) {
  const gt = useGT();
  return (
    <section
      {...props}
      className={cn(
        "flex w-full max-w-2xl min-w-0 gap-2 text-xs leading-5 starting:translate-y-2",
        arriveClassName,
      )}
    >
      <DotMatrix
        mark={marks[tone]}
        className={cn("mt-0.5", tone === "unverified" && "text-muted-foreground")}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="font-medium text-foreground">{gt`Review round ${{ round }}`}</span>
          <span
            className={
              tone === "failed"
                ? "text-error-foreground"
                : tone === "sent-back"
                  ? "text-warning-foreground"
                  : "text-muted-foreground"
            }
          >
            {label}
          </span>
        </div>
        {children}
      </div>
    </section>
  );
}

/** One pass by a fresh reviewer over the bot's finished work. */
export function BotReviewCard({
  review,
  children,
}: {
  readonly review: BotTask;
  /** What the reviewer itself is waiting on: a permission prompt or a plan. */
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const status = useReviewStatus(review);
  const failure = useBotFailureText(review);
  const waitText = useBotWaitText(review);
  const verificationUrl = review.failureDetail?.verificationUrl;
  return (
    <ReviewFrame
      data-bot-task-id={review.id}
      data-bot-review-task-id={review.id}
      round={String(review.reviewRound + 1)}
      label={status.label}
      tone={waitText === null ? status.tone : "paused"}
    >
      {waitText !== null ? (
        <p className="leading-5 text-muted-foreground">{waitText}</p>
      ) : review.outcomeDetail !== null ? (
        <>
          <p className="leading-5 whitespace-pre-wrap wrap-anywhere text-foreground/90">
            {review.outcomeDetail.summary}
          </p>
          {review.outcomeDetail.verification !== null ? (
            <p className="leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
              {gt`Verified: ${{ detail: review.outcomeDetail.verification }}`}
            </p>
          ) : null}
        </>
      ) : status.tone === "unverified" ? (
        <p className="leading-5 text-muted-foreground">
          {gt`The review ended without a clear verdict.`}
        </p>
      ) : review.status === "failed" ? (
        <>
          <p className="leading-5 wrap-anywhere text-muted-foreground">
            {failure === null ? gt`Review failed.` : <BotFailureText failure={failure} />}
          </p>
          {verificationUrl === undefined ? null : (
            <div className="pt-1">
              <VerifyAccountButton url={verificationUrl} />
            </div>
          )}
        </>
      ) : null}
      {children}
    </ReviewFrame>
  );
}

/** Feedback older versions wrote into the prompt itself, shown as the review it was. */
export function BotLegacyReviewCard({
  round,
  summary,
}: {
  readonly round: string;
  readonly summary: string;
}) {
  const gt = useGT();
  return (
    <ReviewFrame round={round} label={gt`Sent back`} tone="sent-back">
      <p className="leading-5 whitespace-pre-wrap wrap-anywhere text-foreground/90">{summary}</p>
    </ReviewFrame>
  );
}
