import { withoutExecutedModelNote } from "@stego-dev/provider-core/server/subagentProjection";
import { completionReceiptDisplay } from "@stego-dev/shared/completionReceipt";

// Older bot rows stored the subagent's no-result diagnostic as if it were assistant text.
export function botProse(text: string | null): string | null {
  if (text === null) return null;
  const prose = completionReceiptDisplay(withoutExecutedModelNote(text)).text.trim();
  return prose === "" || prose === "Child task completed without an assistant result."
    ? null
    : prose;
}
