import { describe, expect, it } from "vite-plus/test";

import { completionReceiptDisplay, extractCompletionReceipt } from "./completionReceipt.ts";

const VALID = `\`\`\`receipt json
{"outcome":"verified","summary":"Done the thing.","verification":"Ran tests.","remainingRisks":null}
\`\`\``;

describe("extractCompletionReceipt", () => {
  it("extracts the one valid receipt", () => {
    const result = extractCompletionReceipt(`All done.\n\n${VALID}\n`);
    expect(result).toMatchObject({
      type: "receipt",
      receipt: { outcome: "verified", summary: "Done the thing." },
    });
  });

  it("reports a missing receipt", () => {
    expect(extractCompletionReceipt("just prose")).toEqual({ type: "missing" });
  });

  it("reports an unclosed receipt as malformed", () => {
    const result = extractCompletionReceipt("prose\n```receipt json\n{}");
    expect(result).toMatchObject({ type: "malformed", reason: "the receipt block is not closed" });
  });

  it("reports duplicates as malformed", () => {
    const result = extractCompletionReceipt(`${VALID}\n${VALID}`);
    expect(result).toMatchObject({
      type: "malformed",
      reason: "the output has more than one receipt block",
    });
  });

  it("reports wrong fields as malformed", () => {
    const result = extractCompletionReceipt('```receipt json\n{"outcome":"verified"}\n```');
    expect(result).toMatchObject({
      type: "malformed",
      reason: "the receipt fields do not match the completion receipt schema",
    });
  });
});

describe("completionReceiptDisplay", () => {
  it("keeps prose and drops the receipt block", () => {
    const display = completionReceiptDisplay(`All done, master.\n\n${VALID}\n`);
    expect(display.text).toBe("All done, master.");
    expect(display.extraction.type).toBe("receipt");
  });

  it("hides a partial receipt while it streams in", () => {
    const partial = 'Working on it.\n\n```receipt json\n{"outcome":"veri';
    const display = completionReceiptDisplay(partial);
    expect(display.text).toBe("Working on it.");
    expect(display.extraction.type).toBe("malformed");
  });

  it("drops malformed receipt blocks too — broken JSON is not conversation", () => {
    const display = completionReceiptDisplay("prose\n```receipt json\n{oops\n```\n");
    expect(display.text).toBe("prose");
    expect(display.extraction.type).toBe("malformed");
  });

  it("strips every fence when duplicates appear", () => {
    const display = completionReceiptDisplay(`before\n${VALID}\nmiddle\n${VALID}\nafter`);
    expect(display.text).toBe("before\nmiddle\nafter");
  });

  it("leaves ordinary code blocks and prose byte-identical", () => {
    const text = "Here is code:\n```ts\nconst x = 1;\n```\nAnd a quote > receipt json\nend";
    const display = completionReceiptDisplay(text);
    expect(display.text).toBe(text);
    expect(display.extraction.type).toBe("missing");
  });

  it("does not disturb CRLF prose outside the fence", () => {
    const display = completionReceiptDisplay(
      `line one\r\nline two\r\n${VALID.replace(/\n/g, "\r\n")}\r\n`,
    );
    expect(display.text).toBe("line one\r\nline two");
    expect(display.extraction.type).toBe("receipt");
  });

  it("handles tilde fences", () => {
    const display = completionReceiptDisplay(
      'prose\n~~~receipt json\n{"outcome":"verified","summary":"s","verification":"v","remainingRisks":null}\n~~~',
    );
    expect(display.text).toBe("prose");
    expect(display.extraction.type).toBe("receipt");
  });

  it("strips an indented fence within the three-space allowance", () => {
    const display = completionReceiptDisplay(`prose\n  ${VALID.replace(/\n/g, "\n  ")}`);
    expect(display.text).toBe("prose");
  });

  it("returns an empty body for a reply that is only a receipt", () => {
    const display = completionReceiptDisplay(VALID);
    expect(display.text).toBe("");
    expect(display.extraction.type).toBe("receipt");
  });
});
