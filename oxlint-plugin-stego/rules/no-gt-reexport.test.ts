import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("stego/no-gt-reexport");

describe("stego/no-gt-reexport", () => {
  rule.valid(
    "allows direct imports from gt packages",
    `
      import { msg, useGT } from "gt-react";
      import { mFallback } from "gt-i18n";

      export const label = msg("Save");
      export const useTranslator = () => useGT();
      export const renderLabel = () => mFallback(label);
    `,
  );

  rule.valid(
    "allows re-exporting from non-gt modules",
    `
      export { something } from "./other.ts";
      export * from "./helpers.ts";
    `,
  );

  rule.invalid(
    "reports named re-export from gt-react",
    `
      export { msg, useGT } from "gt-react";
    `,
    (output) => {
      assert.match(output, /re-exporting them hides strings from gt generate/);
    },
  );

  rule.invalid(
    "reports named re-export from gt-react-native",
    `
      export { T } from "gt-react-native";
    `,
    (output) => {
      assert.match(output, /Import GT functions directly/);
    },
  );

  rule.invalid(
    "reports named re-export from gt-i18n",
    `
      export { msg, m } from "gt-i18n";
    `,
  );

  rule.invalid(
    "reports wildcard re-export from gt-react",
    `
      export * from "gt-react";
    `,
  );

  rule.invalid(
    "reports namespace re-export from gt-i18n",
    `
      export * as GT from "gt-i18n";
    `,
  );
});
