import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("stego/no-unpaired-optional-chain-not-null", {
  filename: "fixture.ts",
});

describe("stego/no-unpaired-optional-chain-not-null", () => {
  rule.valid("allows loose nullish comparison", `const ready = thread.latestRun != null;`);
  rule.valid(
    "allows an undefined guard before the null comparison",
    `if (data?.nextCursor !== undefined && data?.nextCursor !== null) console.log(data.nextCursor);`,
  );
  rule.valid(
    "allows an undefined guard after the null comparison",
    `if (data?.nextCursor !== null && data?.nextCursor !== undefined) console.log(data.nextCursor);`,
  );
  rule.valid(
    "allows a guard elsewhere in a longer && chain",
    `if (ready && data?.nextCursor !== null && data?.nextCursor !== undefined) console.log(data.nextCursor);`,
  );
  rule.valid(
    "allows non-optional members compared with null",
    `if (thread.latestRun.completedAt !== null) console.log(thread.latestRun.completedAt);`,
  );
  rule.valid(
    "allows optional chains compared against other values",
    `if (thread.latestRun?.completedAt !== 0) console.log(thread.latestRun?.completedAt);`,
  );

  rule.invalid(
    "reports an unguarded optional chain compared with null",
    `if (thread.latestRun?.completedAt !== null) console.log("done");`,
    (output) => {
      assert.match(output, /Comparing an optional chain with !== null/);
    },
  );
  rule.invalid(
    "reports null on the left side",
    `if (null !== thread.latestRun?.completedAt) console.log("done");`,
  );
  rule.invalid(
    "reports a comparison paired with an or guard",
    `if (thread.latestRun?.completedAt !== null || thread.latestRun?.completedAt !== undefined) console.log("done");`,
  );
  rule.invalid(
    "reports a guard for a different chain",
    `if (thread.latestRun?.completedAt !== null && thread.latestRun?.startedAt !== undefined) console.log("done");`,
  );
  rule.invalid(
    "reports a non-strict undefined comparison as unpaired",
    `if (thread.latestRun?.completedAt !== null && thread.latestRun?.completedAt != undefined) console.log("done");`,
  );
});
