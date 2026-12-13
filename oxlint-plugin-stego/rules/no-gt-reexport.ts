import { defineRule } from "@oxlint/plugins";

const GT_MODULES = new Set(["gt-react", "gt-react-native", "gt-i18n"]);

const MESSAGE =
  "Import GT functions directly from gt-react / gt-react-native / gt-i18n; re-exporting them hides strings from gt generate.";

const literalStringValue = (node: unknown): string | undefined => {
  if (typeof node !== "object" || node === null) return undefined;
  if (!("type" in node) || node.type !== "Literal") return undefined;
  if (!("value" in node) || typeof node.value !== "string") return undefined;
  return node.value;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow re-exporting GT translation helpers so gt generate can statically discover strings.",
    },
  },
  create(context) {
    return {
      ExportNamedDeclaration(node) {
        const source = literalStringValue(node.source);
        if (source === undefined || !GT_MODULES.has(source)) return;
        context.report({ node, message: MESSAGE });
      },
      ExportAllDeclaration(node) {
        const source = literalStringValue(node.source);
        if (source === undefined || !GT_MODULES.has(source)) return;
        context.report({ node, message: MESSAGE });
      },
    };
  },
});
