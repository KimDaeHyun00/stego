import { defineRule, type ESTree } from "@oxlint/plugins";

const MESSAGE =
  "Comparing an optional chain with !== null is true when the base is undefined. Use != null to check both null and undefined, or explicitly guard against undefined.";

const compact = (text: string) => text.replace(/\s+/gu, "");

const isNullLiteral = (node: ESTree.Expression) => node.type === "Literal" && node.value === null;

const isUndefinedIdentifier = (node: ESTree.Expression) =>
  node.type === "Identifier" && node.name === "undefined";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow comparing an optional chain with !== null unless undefined is guarded in the same && chain.",
    },
  },
  create(context) {
    const textOf = (node: ESTree.Node) => context.sourceCode.text.slice(node.start, node.end);
    const compactTextOf = (node: ESTree.Node) => compact(textOf(node));

    const isPairingUndefinedGuard = (node: ESTree.Expression, chainText: string): boolean => {
      if (node.type !== "BinaryExpression" || node.operator !== "!==") return false;
      const pairs: ReadonlyArray<readonly [ESTree.Expression, ESTree.Expression]> = [
        [node.left, node.right],
        [node.right, node.left],
      ];
      return pairs.some(
        ([chain, undefinedSide]) =>
          chain.type === "ChainExpression" &&
          compactTextOf(chain) === chainText &&
          isUndefinedIdentifier(undefinedSide),
      );
    };

    const collectAndOperands = (
      node: ESTree.Expression,
      operands: Array<ESTree.Expression> = [],
    ): Array<ESTree.Expression> => {
      if (node.type === "LogicalExpression" && node.operator === "&&") {
        collectAndOperands(node.left, operands);
        collectAndOperands(node.right, operands);
      } else {
        operands.push(node);
      }
      return operands;
    };

    const hasPairedUndefinedGuard = (node: ESTree.BinaryExpression, chainText: string) => {
      let outer: ESTree.Node = node;
      while (outer.parent.type === "LogicalExpression" && outer.parent.operator === "&&") {
        outer = outer.parent;
      }
      if (outer === node) return false;
      if (outer.type !== "LogicalExpression" || outer.operator !== "&&") return false;
      return collectAndOperands(outer).some(
        (operand) => operand !== node && isPairingUndefinedGuard(operand, chainText),
      );
    };

    return {
      BinaryExpression(node) {
        if (node.operator !== "!==") return;
        const pairs: ReadonlyArray<readonly [ESTree.Expression, ESTree.Expression]> = [
          [node.left, node.right],
          [node.right, node.left],
        ];
        for (const [chain, nullSide] of pairs) {
          if (chain.type !== "ChainExpression" || !isNullLiteral(nullSide)) continue;
          const chainText = compactTextOf(chain);
          if (hasPairedUndefinedGuard(node, chainText)) continue;
          context.report({ node, message: MESSAGE });
          return;
        }
      },
    };
  },
});
