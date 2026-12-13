import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("stego/no-raw-process-argv-in-scripts");

describe("stego/no-raw-process-argv-in-scripts", () => {
  rule.valid(
    "allows other process members and child-process string templates",
    `
      process.exitCode = 1;
      const env = process.env.CI;
      const probe = \`console.log(process.argv[1])\`;
      export const summary = { env, probe };
    `,
  );

  rule.valid(
    "allows non-process argv properties",
    `
      const parse = (input: { readonly argv: ReadonlyArray<string> }) => input.argv.slice(2);
      export const result = parse({ argv: [] });
    `,
  );

  rule.invalid(
    "reports direct process.argv reads",
    `
      export const args = process.argv.slice(2);
    `,
    (output) => {
      assert.match(output, /Use effect\/cli/);
    },
  );

  rule.invalid(
    "reports globalThis.process.argv reads",
    `
      export const first = globalThis.process.argv[2];
    `,
    (output) => {
      assert.match(output, /parsing process\.argv directly in scripts\//);
    },
  );

  rule.invalid(
    "reports destructured process argv reads",
    `
      const { argv } = process;
      export const args = argv.slice(2);
    `,
  );
});
