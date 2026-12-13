import { defineRule } from "@oxlint/plugins";

const ACP_AGENT_IDS = new Set(["claude-code", "codex-acp", "cursor-acp", "opencode-acp"]);

const MESSAGE =
  "Do not branch on hardcoded ACP agent IDs in generic provider-acp; read capabilities or driver metadata instead.";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Disallow hardcoded ACP agent ID string literals in generic provider-acp code.",
    },
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value !== "string" || !ACP_AGENT_IDS.has(node.value)) return;
        context.report({ node, message: MESSAGE });
      },
      TemplateLiteral(node) {
        if (node.expressions.length !== 0) return;
        const cooked = node.quasis[0]?.value.cooked;
        if (cooked === undefined || cooked === null || !ACP_AGENT_IDS.has(cooked)) return;
        context.report({ node, message: MESSAGE });
      },
    };
  },
});
