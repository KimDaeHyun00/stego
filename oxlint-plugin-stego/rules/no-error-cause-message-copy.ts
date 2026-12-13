import { defineRule, type ESTree } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, unwrapExpression } from "../utils.ts";

const MESSAGE =
  "Do not copy this.cause.message into an error's message getter; keep message fixed or built from structured attributes so Effect formats the cause chain cleanly.";

const staticPropertyName = (
  property: ESTree.Expression | ESTree.PrivateIdentifier,
  computed: boolean,
): Option.Option<string> => {
  if (computed && property.type !== "Literal") return Option.none();
  return getPropertyName(property);
};

const isThisCauseMessage = (node: ESTree.MemberExpression): boolean => {
  const outerProperty = staticPropertyName(node.property, node.computed);
  if (Option.isNone(outerProperty) || outerProperty.value !== "message") return false;

  const object = unwrapExpression(node.object);
  if (Option.isNone(object) || object.value.type !== "MemberExpression") return false;

  const innerProperty = staticPropertyName(object.value.property, object.value.computed);
  if (Option.isNone(innerProperty) || innerProperty.value !== "cause") return false;

  const root = unwrapExpression(object.value.object);
  return Option.isSome(root) && root.value.type === "ThisExpression";
};

const isInsideClassMessageGetter = (node: ESTree.Node): boolean => {
  let current: ESTree.Node | null | undefined = node.parent;
  while (current !== null && current !== undefined) {
    if (current.type === "MethodDefinition") {
      if (current.kind !== "get") return false;
      const keyName = staticPropertyName(current.key, current.computed);
      return Option.isSome(keyName) && keyName.value === "message";
    }
    if (
      current.type === "FunctionDeclaration" ||
      (current.type === "FunctionExpression" && current.parent?.type !== "MethodDefinition") ||
      current.type === "ClassBody" ||
      current.type === "ClassDeclaration" ||
      current.type === "ClassExpression" ||
      current.type === "Program"
    ) {
      return false;
    }
    current = current.parent;
  }
  return false;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow copying this.cause.message inside an error class's message getter so Effect formats the cause chain cleanly.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (!isThisCauseMessage(node)) return;
        if (!isInsideClassMessageGetter(node)) return;
        context.report({ node, message: MESSAGE });
      },
    };
  },
});
