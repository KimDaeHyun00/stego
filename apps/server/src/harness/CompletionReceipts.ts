import { COMPLETION_RECEIPT_BLOCK_MAX_LENGTH, CompletionReceipt } from "@stego-dev/contracts";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export type CompletionReceiptExtraction =
  | { readonly type: "receipt"; readonly receipt: CompletionReceipt }
  | { readonly type: "missing" }
  | { readonly type: "malformed"; readonly reason: string };

export class CompletionReceipts extends Context.Service<
  CompletionReceipts,
  {
    /** Extracts the one completion receipt from a completed agent turn's final text. */
    readonly extract: (text: string) => CompletionReceiptExtraction;
  }
>()("stego/harness/CompletionReceipts") {}

interface FenceOpening {
  readonly marker: string;
  readonly info: string;
  readonly parts: ReadonlyArray<string>;
}

interface ReceiptFence {
  readonly exact: boolean;
  readonly closed: boolean;
  readonly body: string;
}

const decodeReceipt = Schema.decodeUnknownSync(CompletionReceipt);
const RECEIPT_FIELDS = new Set(["outcome", "summary", "verification", "remainingRisks"]);

function openingOf(line: string): FenceOpening | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (match === null) return undefined;
  const info = (match[2] ?? "").trim();
  return {
    marker: match[1]!,
    info,
    parts: info.length === 0 ? [] : info.toLowerCase().split(/\s+/),
  };
}

function closingOf(line: string): string | undefined {
  return /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
}

function mentionsReceipt(opening: FenceOpening): boolean {
  return opening.parts.includes("receipt") || opening.parts[0]?.startsWith("receipt") === true;
}

function exactReceiptInfo(opening: FenceOpening): boolean {
  return (
    opening.parts[0] === "receipt" &&
    (opening.parts.length === 1 || (opening.parts.length === 2 && opening.parts[1] === "json"))
  );
}

function receiptFences(text: string): ReadonlyArray<ReceiptFence> {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const fences: Array<ReceiptFence> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const opening = openingOf(lines[index]!);
    if (opening === undefined || opening.info.length === 0 || !mentionsReceipt(opening)) continue;
    const bodyLines: Array<string> = [];
    let closed = false;
    let end = lines.length;
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const closing = closingOf(lines[cursor]!);
      if (
        closing !== undefined &&
        closing[0] === opening.marker[0] &&
        closing.length >= opening.marker.length
      ) {
        closed = true;
        end = cursor;
        break;
      }
      bodyLines.push(lines[cursor]!);
    }
    fences.push({
      exact: exactReceiptInfo(opening),
      closed,
      body: bodyLines.join("\n"),
    });
    index = closed ? end : lines.length;
  }
  return fences;
}

function malformed(reason: string): CompletionReceiptExtraction {
  return { type: "malformed", reason };
}

function extractCompletionReceipt(text: string): CompletionReceiptExtraction {
  const fences = receiptFences(text);
  if (fences.length === 0) return { type: "missing" };
  if (fences.some((fence) => !fence.exact)) {
    return malformed("a receipt fence does not use the receipt json format");
  }
  if (fences.length !== 1) return malformed("the output has more than one receipt block");
  const fence = fences[0]!;
  if (!fence.closed) return malformed("the receipt block is not closed");
  if (fence.body.length > COMPLETION_RECEIPT_BLOCK_MAX_LENGTH) {
    return malformed("the receipt block is too large");
  }

  let value: unknown;
  try {
    value = JSON.parse(fence.body);
  } catch {
    return malformed("the receipt block is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return malformed("the receipt is not an object");
  }
  const keys = Object.keys(value);
  if (keys.length !== RECEIPT_FIELDS.size || keys.some((key) => !RECEIPT_FIELDS.has(key))) {
    return malformed("the receipt fields do not match the completion receipt schema");
  }
  try {
    return { type: "receipt", receipt: decodeReceipt(value) };
  } catch {
    return malformed("the receipt does not match the completion receipt schema");
  }
}

export const layer = Layer.succeed(CompletionReceipts, {
  extract: extractCompletionReceipt,
});
