import { assert, it } from "@effect/vitest";
import { COMPLETION_RECEIPT_BLOCK_MAX_LENGTH } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";

import * as CompletionReceipts from "./CompletionReceipts.ts";

const extract = (text: string) =>
  Effect.gen(function* () {
    const receipts = yield* CompletionReceipts.CompletionReceipts;
    return receipts.extract(text);
  }).pipe(Effect.provide(CompletionReceipts.layer));

it.effect("extracts and validates one receipt block leniently", () =>
  Effect.gen(function* () {
    const result = yield* extract(`Work is done.

\`\`\`receipt json
{
  "outcome": "verified",
  "summary": "  Added the receipt and checked it end to end.  ",
  "verification": "Ran the focused parser tests.",
  "remainingRisks": null
}
\`\`\`

Trailing prose does not hide the terminal receipt.`);

    assert.deepStrictEqual(result, {
      type: "receipt",
      receipt: {
        outcome: "verified",
        summary: "Added the receipt and checked it end to end.",
        verification: "Ran the focused parser tests.",
        remainingRisks: null,
      },
    });
  }),
);

it.effect("missing receipt output is distinct from malformed receipt output", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual(yield* extract("Done, but no structured receipt."), {
      type: "missing",
    });
    const malformed = yield* extract(`\`\`\`receipt json
{"outcome":"verified"
\`\`\``);
    assert.strictEqual(malformed.type, "malformed");
  }),
);

it.effect("strict validation rejects receipt-shaped drift", () =>
  Effect.gen(function* () {
    const extraField = `{"outcome":"verified","summary":"Done.","verification":"Checked.","remainingRisks":null,"extra":true}`;
    const multiple = `\`\`\`receipt json
{"outcome":"verified","summary":"Done.","verification":"Checked.","remainingRisks":null}
\`\`\`
\`\`\`receipt json
{"outcome":"verified","summary":"Done again.","verification":"Checked.","remainingRisks":null}
\`\`\``;
    const oversized = `{"outcome":"verified","summary":"${"x".repeat(COMPLETION_RECEIPT_BLOCK_MAX_LENGTH)}","verification":"Checked.","remainingRisks":null}`;

    for (const body of [extraField, oversized]) {
      const result = yield* extract(`\`\`\`receipt json
${body}
\`\`\``);
      assert.strictEqual(result.type, "malformed");
    }
    assert.strictEqual((yield* extract(multiple)).type, "malformed");
  }),
);
