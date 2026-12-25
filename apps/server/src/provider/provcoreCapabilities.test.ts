import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import * as PooldClient from "../pool/PooldClient.ts";
import {
  probeProvcoreProcessPlane,
  supportsProvcoreProcessPlane,
  supportsProvcoreReducer,
} from "./provcoreCapabilities.ts";

describe("provcoreCapabilities feature gate", () => {
  const legacyDaemonCaps = [
    "pool",
    "scan",
    "provcore",
    "prov-process",
    "prov-process-stats",
    "prov-process-codex",
  ] as const;

  const extendedDaemonCaps = [
    ...legacyDaemonCaps,
    "provcore_acp",
    "provcore_cursor",
    "provcore_opencode",
  ] as const;

  it.effect("gates byte-plane reducers per provider capability with safe legacy fallback", () =>
    Effect.sync(() => {
      // Legacy daemon supports codex/claude only; new providers safely fall back to TS.
      expect(supportsProvcoreReducer(legacyDaemonCaps, "codex-app-server")).toBe(true);
      expect(supportsProvcoreReducer(legacyDaemonCaps, "claude-stream-json")).toBe(true);
      expect(supportsProvcoreReducer(legacyDaemonCaps, "acp-jsonrpc")).toBe(false);
      expect(supportsProvcoreReducer(legacyDaemonCaps, "cursor-stream-json")).toBe(false);
      expect(supportsProvcoreReducer(legacyDaemonCaps, "opencode-stream")).toBe(false);

      // Extended daemon unlocks each provider individually when its capability is advertised.
      expect(supportsProvcoreReducer(extendedDaemonCaps, "acp-jsonrpc")).toBe(true);
      expect(supportsProvcoreReducer(extendedDaemonCaps, "cursor-stream-json")).toBe(true);
      expect(supportsProvcoreReducer(extendedDaemonCaps, "opencode-stream")).toBe(true);

      // Missing base `provcore` capability always disables byte-plane reduction.
      expect(supportsProvcoreReducer(["provcore_acp"], "acp-jsonrpc")).toBe(false);
      expect(supportsProvcoreReducer(["provcore_cursor"], "cursor-stream-json")).toBe(false);
      expect(supportsProvcoreReducer(["provcore_opencode"], "opencode-stream")).toBe(false);
    }),
  );

  it.effect("gates daemon-front process plane per provider capability", () =>
    Effect.sync(() => {
      expect(supportsProvcoreProcessPlane(legacyDaemonCaps, "claude-stream-json")).toBe(true);
      expect(supportsProvcoreProcessPlane(legacyDaemonCaps, "codex-app-server")).toBe(true);
      expect(supportsProvcoreProcessPlane(legacyDaemonCaps, "acp-jsonrpc")).toBe(false);
      expect(supportsProvcoreProcessPlane(legacyDaemonCaps, "cursor-stream-json")).toBe(false);
      expect(supportsProvcoreProcessPlane(legacyDaemonCaps, "opencode-stream")).toBe(false);

      expect(supportsProvcoreProcessPlane(extendedDaemonCaps, "acp-jsonrpc")).toBe(true);
      expect(supportsProvcoreProcessPlane(extendedDaemonCaps, "cursor-stream-json")).toBe(true);
      expect(supportsProvcoreProcessPlane(extendedDaemonCaps, "opencode-stream")).toBe(true);

      // Without prov-process-stats, rollout gate stays closed for all providers.
      const withoutStats = ["prov-process", "provcore_acp", "provcore_cursor", "provcore_opencode"];
      expect(supportsProvcoreProcessPlane(withoutStats, "claude-stream-json")).toBe(false);
      expect(supportsProvcoreProcessPlane(withoutStats, "acp-jsonrpc")).toBe(false);
      expect(supportsProvcoreProcessPlane(withoutStats, "cursor-stream-json")).toBe(false);
      expect(supportsProvcoreProcessPlane(withoutStats, "opencode-stream")).toBe(false);
    }),
  );

  it.effect("probeProvcoreProcessPlane falls back to false when daemon capabilities fail", () =>
    Effect.gen(function* () {
      const supported = yield* probeProvcoreProcessPlane(
        Effect.succeed(extendedDaemonCaps),
        "acp-jsonrpc",
        "acp unavailable",
      );
      expect(supported).toBe(true);

      const unsupported = yield* probeProvcoreProcessPlane(
        Effect.succeed(legacyDaemonCaps),
        "cursor-stream-json",
        "cursor unavailable",
      );
      expect(unsupported).toBe(false);

      const fallbackOnError = yield* probeProvcoreProcessPlane(
        Effect.fail(new PooldClient.PooldStreamClosed()),
        "opencode-stream",
        "opencode unavailable",
      );
      expect(fallbackOnError).toBe(false);
    }),
  );
});
