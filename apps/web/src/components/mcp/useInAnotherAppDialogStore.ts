import type { EnvironmentId } from "@stego-dev/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export const mcpAppDialogRequestAtom = Atom.make<{
  readonly environmentId: EnvironmentId | null;
  readonly appId: string | null;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mcp:use-in-another-app"));

/**
 * Opens the wizard for `environmentId`, or for the one Sharing & access picks when null. Naming an
 * app skips the step that asks for one.
 */
export function openUseInAnotherApp(
  environmentId: EnvironmentId | null,
  appId: string | null = null,
): void {
  appAtomRegistry.set(mcpAppDialogRequestAtom, { environmentId, appId });
}

export function closeUseInAnotherApp(): void {
  appAtomRegistry.set(mcpAppDialogRequestAtom, null);
}
