import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import {
  type CompletionReceiptExtraction,
  extractCompletionReceipt,
} from "@stego-dev/shared/completionReceipt";

export type { CompletionReceiptExtraction };

export class CompletionReceipts extends Context.Service<
  CompletionReceipts,
  {
    /** Extracts the one completion receipt from a completed agent turn's final text. */
    readonly extract: (text: string) => CompletionReceiptExtraction;
  }
>()("stego/harness/CompletionReceipts") {}

// The scanner itself lives in @stego-dev/shared: clients strip the same fences for display that
// the server grades completion against, and one implementation keeps the two in lockstep.
export const layer = Layer.succeed(CompletionReceipts, {
  extract: extractCompletionReceipt,
});
