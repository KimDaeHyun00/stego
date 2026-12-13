import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("stego/no-acp-agent-id-literals");

describe("stego/no-acp-agent-id-literals", () => {
  rule.valid(
    "allows capability checks and unrelated string literals",
    `
      export const supportsHttpMcp = (capabilities: { readonly httpMcp: boolean }) =>
        capabilities.httpMcp;
      export const label = "generic-acp";
      export const note = \`connected via \${label}\`;
    `,
  );

  rule.invalid(
    "reports claude-code literal",
    `
      export const isClaude = (agentId: string) => agentId === "claude-code";
    `,
    (output) => {
      assert.match(output, /Do not branch on hardcoded ACP agent IDs/);
    },
  );

  rule.invalid(
    "reports codex-acp literal",
    `
      export const isCodex = (agentId: string) => agentId === "codex-acp";
    `,
  );

  rule.invalid(
    "reports cursor-acp literal",
    `
      export const isCursor = (agentId: string) => agentId === "cursor-acp";
    `,
  );

  rule.invalid(
    "reports opencode-acp static template literal",
    `
      export const isOpenCode = (agentId: string) => agentId === \`opencode-acp\`;
    `,
    (output) => {
      assert.match(output, /read capabilities or driver metadata instead/);
    },
  );
});
