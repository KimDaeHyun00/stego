import * as Effect from "effect/Effect";

import type * as PooldClient from "../pool/PooldClient.ts";

/**
 * Checks whether the connected `stego-poold` advertises byte-plane reducer support
 * (`provOpen`) for the given provider; unsupported daemons fall back to TS ingestion.
 */
export const supportsProvcoreReducer = (
  capabilities: ReadonlyArray<string>,
  provider: PooldClient.ProvcoreProvider,
): boolean => {
  if (!capabilities.includes("provcore")) return false;
  switch (provider) {
    case "codex-app-server":
    case "claude-stream-json":
      return true;
    case "acp-jsonrpc":
      return capabilities.includes("provcore_acp");
    case "cursor-stream-json":
      return capabilities.includes("provcore_cursor");
    case "opencode-stream":
      return capabilities.includes("provcore_opencode");
  }
};

/**
 * Checks whether the connected `stego-poold` advertises daemon-front process-plane
 * support (`provSpawn`) with byte/credit stats for the given provider.
 */
export const supportsProvcoreProcessPlane = (
  capabilities: ReadonlyArray<string>,
  provider: PooldClient.ProvcoreProvider,
): boolean => {
  if (!capabilities.includes("prov-process") || !capabilities.includes("prov-process-stats")) {
    return false;
  }
  switch (provider) {
    case "claude-stream-json":
      return true;
    case "codex-app-server":
      return capabilities.includes("prov-process-codex");
    case "acp-jsonrpc":
      return capabilities.includes("provcore_acp");
    case "cursor-stream-json":
      return capabilities.includes("provcore_cursor");
    case "opencode-stream":
      return capabilities.includes("provcore_opencode");
  }
};

/**
 * Resolves daemon-front availability from `poold.capabilities`, logging and falling
 * back to `false` (legacy TypeScript ingestion) whenever the daemon is missing or older.
 */
export const probeProvcoreProcessPlane = (
  pooldCapabilities: PooldClient.PooldClientService["capabilities"],
  provider: PooldClient.ProvcoreProvider,
  unavailableLogMessage: string,
): Effect.Effect<boolean> =>
  pooldCapabilities.pipe(
    Effect.map((capabilities) => supportsProvcoreProcessPlane(capabilities, provider)),
    Effect.catch((error) =>
      Effect.logWarning(unavailableLogMessage, { provider, cause: error }).pipe(Effect.as(false)),
    ),
  );
