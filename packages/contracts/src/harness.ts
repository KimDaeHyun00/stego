import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const COMPLETION_RECEIPT_SUMMARY_MAX_LENGTH = 600;
export const COMPLETION_RECEIPT_DETAIL_MAX_LENGTH = 1_200;
export const COMPLETION_RECEIPT_BLOCK_MAX_LENGTH = 4_000;
export const BOT_PLAN_MAX_LENGTH = 8_000;

export const CompletionOutcome = Schema.Literals([
  "verified",
  "completed_unverified",
  "failed",
  "cancelled",
  "needs_input",
  "malformed_completion",
]);
export type CompletionOutcome = typeof CompletionOutcome.Type;

const CompletionReceiptText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(COMPLETION_RECEIPT_DETAIL_MAX_LENGTH),
);

/** The machine-checkable completion report an unattended agent owes when its work ends. */
export const CompletionReceipt = Schema.Struct({
  outcome: CompletionOutcome,
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(COMPLETION_RECEIPT_SUMMARY_MAX_LENGTH)),
  verification: Schema.NullOr(CompletionReceiptText),
  remainingRisks: Schema.NullOr(CompletionReceiptText),
});
export type CompletionReceipt = typeof CompletionReceipt.Type;
