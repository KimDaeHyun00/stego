import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, isIdentifier, unwrapExpression } from "../utils.ts";

const MESSAGE =
  "Use effect/cli (Command.make, Flag, Argument) instead of parsing process.argv directly in scripts/.";

const isGlobalProcessObject = (node: unknown): boolean => {
  const expression = unwrapExpression(node);
  if (isIdentifier(expression, "process")) return true;
  if (Option.isNone(expression) || expression.value.type !== "MemberExpression") return false;
  if (expression.value.computed && expression.value.property.type !== "Literal") return false;

  const object = unwrapExpression(expression.value.object);
  const property = getPropertyName(expression.value.property);
  return (
    isIdentifier(object, "globalThis") && Option.isSome(property) && property.value === "process"
  );
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow parsing process.argv directly in repository scripts; use effect/cli instead.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (node.computed && node.property.type !== "Literal") return;
        const property = getPropertyName(node.property);
        if (Option.isNone(property) || property.value !== "argv") return;
        if (!isGlobalProcessObject(node.object)) return;

        context.report({ node, message: MESSAGE });
      },
      ObjectPattern(node) {
        if (node.parent.type !== "VariableDeclarator" || !isGlobalProcessObject(node.parent.init)) {
          return;
        }

        for (const property of node.properties) {
          if (property.type !== "Property") continue;
          if (property.computed && property.key.type !== "Literal") continue;
          const name = getPropertyName(property.key);
          if (Option.isNone(name) || name.value !== "argv") continue;

          context.report({ node: property, message: MESSAGE });
        }
      },
    };
  },
});
