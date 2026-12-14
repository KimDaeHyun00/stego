import type { OrchestrationV2TurnItem } from "@stego-dev/contracts";
import { completionReceiptDisplay } from "@stego-dev/shared/completionReceipt";

/**
 * A bot's reply carries its completion receipt for the server; the conversation shows the prose
 * around it — or the receipt's summary when prose is absent — and never the protocol block.
 */
export function botDisplayText(text: string): string {
  const display = completionReceiptDisplay(text);
  if (display.extraction.type === "missing") return text;
  return display.text.trim().length > 0
    ? display.text
    : display.extraction.type === "receipt"
      ? display.extraction.receipt.summary
      : display.text;
}

/** Rows keep identity unless their text actually changes; the incremental timeline relies on it. */
export function stripBotReceiptRows<Row extends { readonly item: OrchestrationV2TurnItem }>(
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> {
  return rows.map((row) => {
    if (row.item.type !== "assistant_message") return row;
    const text = (row.item as { readonly text?: string }).text;
    if (typeof text !== "string") return row;
    const stripped = botDisplayText(text);
    if (stripped === text) return row;
    return { ...row, item: { ...row.item, text: stripped } };
  });
}
