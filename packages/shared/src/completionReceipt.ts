import { COMPLETION_RECEIPT_BLOCK_MAX_LENGTH, CompletionReceipt } from "@stego-dev/contracts";
import * as Schema from "effect/Schema";

/**
 * The completion-receipt protocol shared by the server's run grading and the clients' display.
 * A bot's reply carries its machine-readable receipt in one fenced block; the conversation shows
 * the prose around it, never the block itself. Scanning tracks character offsets in the original
 * text so display stripping does not disturb a single byte outside the protocol artifact.
 */

export type CompletionReceiptExtraction =
  | { readonly type: "receipt"; readonly receipt: CompletionReceipt }
  | { readonly type: "missing" }
  | { readonly type: "malformed"; readonly reason: string };

interface FenceOpening {
  readonly marker: string;
  readonly info: string;
  readonly parts: ReadonlyArray<string>;
}

export interface ReceiptFenceSpan {
  readonly exact: boolean;
  readonly closed: boolean;
  readonly body: string;
  /** Offset of the fence opening line's first character in the original text. */
  readonly start: number;
  /** Offset one past the fence closing line's terminator — or the text end when unclosed. */
  readonly end: number;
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

interface ScanLine {
  readonly line: string;
  readonly start: number;
  /** One past the line terminator, or the text length for the final unterminated line. */
  readonly end: number;
}

/** Lines of the text with their offsets, splitting CRLF, CR and LF without altering the source. */
function linesWithOffsets(text: string): ReadonlyArray<ScanLine> {
  const lines: Array<ScanLine> = [];
  const splitter = /\r\n|\r|\n/g;
  let lineStart = 0;
  let match: RegExpExecArray | null;
  while ((match = splitter.exec(text)) !== null) {
    lines.push({
      line: text.slice(lineStart, match.index),
      start: lineStart,
      end: match.index + match[0].length,
    });
    lineStart = match.index + match[0].length;
  }
  lines.push({ line: text.slice(lineStart), start: lineStart, end: text.length });
  return lines;
}

function scanReceiptFences(text: string): ReadonlyArray<ReceiptFenceSpan> {
  const lines = linesWithOffsets(text);
  const fences: Array<ReceiptFenceSpan> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const opening = openingOf(lines[index]!.line);
    if (opening === undefined || opening.info.length === 0 || !mentionsReceipt(opening)) continue;
    const bodyLines: Array<string> = [];
    let closed = false;
    let endLine = lines.length - 1;
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const closing = closingOf(lines[cursor]!.line);
      if (
        closing !== undefined &&
        closing[0] === opening.marker[0] &&
        closing.length >= opening.marker.length
      ) {
        closed = true;
        endLine = cursor;
        break;
      }
      bodyLines.push(lines[cursor]!.line);
    }
    fences.push({
      exact: exactReceiptInfo(opening),
      closed,
      body: bodyLines.join("\n"),
      start: lines[index]!.start,
      end: closed ? lines[endLine]!.end : text.length,
    });
    // A scanned fence never rescans: a closed one continues after its closing line, an unclosed
    // one already consumed the rest of the text.
    index = closed ? endLine : lines.length;
  }
  return fences;
}

function malformed(reason: string): CompletionReceiptExtraction {
  return { type: "malformed", reason };
}

export function extractCompletionReceipt(text: string): CompletionReceiptExtraction {
  const fences = scanReceiptFences(text);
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
  const keys = Object.keys(value).filter((key) => key !== "continueAt");
  if (keys.length !== RECEIPT_FIELDS.size || keys.some((key) => !RECEIPT_FIELDS.has(key))) {
    return malformed("the receipt fields do not match the completion receipt schema");
  }
  try {
    return { type: "receipt", receipt: decodeReceipt(value) };
  } catch {
    return malformed("the receipt does not match the completion receipt schema");
  }
}

export interface CompletionReceiptDisplay {
  /** The message text with every receipt-fence span removed and the ragged edge trimmed. */
  readonly text: string;
  readonly extraction: CompletionReceiptExtraction;
}

/**
 * Separates a bot reply's prose from its protocol artifact for display. Closed receipt fences go
 * regardless of validity — broken JSON is no more conversation than valid JSON — and an unclosed
 * trailing fence goes with them, because markdown would swallow the rest of the reply into it
 * anyway, and because a streaming turn delivers its receipt one partial chunk at a time.
 */
export function completionReceiptDisplay(text: string): CompletionReceiptDisplay {
  const fences = scanReceiptFences(text);
  if (fences.length === 0) {
    return { text, extraction: { type: "missing" } };
  }
  let stripped = "";
  let cursor = 0;
  for (const fence of fences) {
    stripped += text.slice(cursor, fence.start);
    cursor = fence.end;
  }
  stripped += text.slice(cursor);
  return {
    text: stripped.replace(/[ \t]+$/gm, "").trimEnd(),
    extraction: extractCompletionReceipt(text),
  };
}
