// @effect-diagnostics nodeBuiltinImport:off -- Resolve the pinned build dependency, never a project or user plugin.
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

declare const __STEGO_CODING_PLUGINS__: { readonly ponytail: string };

// The packaged server (including SEA) receives only the generated instructions.
// Source runs and tests use the same upstream builder directly.
function loadCodingPlugins() {
  const require = NodeModule.createRequire(import.meta.url);
  const root = NodePath.resolve(require.resolve("@dietrichgebert/ponytail"), "../../..");
  const plugin = require(NodePath.join(root, "hooks/ponytail-instructions.js")) as {
    getPonytailInstructions(mode: "full"): string;
  };
  // Session lifetime and slash commands belong to native plugins. Stego owns this scope.
  const ponytail = plugin
    .getPonytailInstructions("full")
    .replace(
      /^Active for the whole session.*$/m,
      "Apply these rules only to this Stego coding task. Follow the user's current instructions and permissions.",
    );
  return { ponytail };
}

export const codingPlugins =
  typeof __STEGO_CODING_PLUGINS__ === "undefined" ? loadCodingPlugins() : __STEGO_CODING_PLUGINS__;
