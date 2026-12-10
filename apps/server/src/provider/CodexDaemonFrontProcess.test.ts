// @effect-diagnostics nodeBuiltinImport:off - mode resolution tests need no daemon child.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { assert, describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as CodexDaemonFrontProcess from "./CodexDaemonFrontProcess.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const isWindows = HostProcess.Platform.defaultValue() === "win32";
const executableName = (base: string) => (isWindows ? `${base}.exe` : base);
const pooldPath = [
  NodePath.join(repoRoot, "crates", "target", "debug", executableName("stego-poold")),
  NodePath.join(repoRoot, "crates", "target", "release", executableName("stego-poold")),
].find((candidate) => NodeFS.existsSync(candidate));

// M16: daemon-front is the default codex process plane. An unset mode variable
// selects it; only the explicit escape hatches and the exclusive experimental
// modes disable it.
describe("codexDaemonFrontModeEnabled", () => {
  it.effect("unset mode enables daemon-front (default-on)", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled(undefined), true);
    }),
  );
  it.effect("explicit daemon-front enables daemon-front", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("daemon-front"), true);
    }),
  );
  it.effect("off disables daemon-front completely", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("off"), false);
    }),
  );
  it.effect("legacy forces the local spawn plane", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("legacy"), false);
    }),
  );
  it.effect("empty string does not enable daemon-front", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled(""), false);
    }),
  );
  it.effect("mirror and shadow stay exclusive experimental modes", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("mirror"), false);
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("shadow"), false);
    }),
  );
});

const layerForMode = (mode: string | undefined) =>
  CodexDaemonFrontProcess.layer.pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "codex-daemon-front-mode-test-" }),
    ),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(
      Layer.succeed(HostProcess.Environment, {
        ...process.env,
        ...(mode === undefined
          ? (() => {
              const env = { ...process.env };
              delete env.STEGO_PROVCORE_MODE;
              return env;
            })()
          : { STEGO_PROVCORE_MODE: mode }),
        ...(pooldPath === undefined ? {} : { STEGO_POOLD_PATH: pooldPath }),
      }),
    ),
  );

const serviceModeEnabled = (mode: string | undefined) =>
  Effect.gen(function* () {
    const service = yield* CodexDaemonFrontProcess.CodexDaemonFrontProcess;
    return service.modeEnabled;
  }).pipe(Effect.provide(layerForMode(mode)), Effect.scoped);

describe("CodexDaemonFrontProcess mode resolution", () => {
  it.effect("service is mode-enabled with the variable unset", () =>
    Effect.gen(function* () {
      assert.equal(yield* serviceModeEnabled(undefined), true);
    }),
  );
  it.effect("service is mode-enabled with explicit daemon-front", () =>
    Effect.gen(function* () {
      assert.equal(yield* serviceModeEnabled("daemon-front"), true);
    }),
  );
  it.effect("service is disabled with off", () =>
    Effect.gen(function* () {
      assert.equal(yield* serviceModeEnabled("off"), false);
    }),
  );
  it.effect("service is disabled with legacy", () =>
    Effect.gen(function* () {
      assert.equal(yield* serviceModeEnabled("legacy"), false);
    }),
  );
  it.effect("disabled service opens no session and reports no daemon pid", () =>
    Effect.gen(function* () {
      const service = yield* CodexDaemonFrontProcess.CodexDaemonFrontProcess;
      assert.equal(service.modeEnabled, false);
      assert.equal(Option.isNone(yield* service.daemonPid), true);
      const opened = yield* service
        .openCodexSession({ providerSessionId: "mode-test-disabled", argv: ["missing"] })
        .pipe(Effect.scoped);
      assert.equal(Option.isNone(opened), true);
    }).pipe(Effect.provide(layerForMode("off"))),
  );
});
