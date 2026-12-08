// @effect-diagnostics nodeBuiltinImport:off - integration tests spawn the real daemon and mock peer.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as CodexClient from "effect-codex-app-server/client";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import { describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as ProviderIngestionShadow from "./ProviderIngestionShadow.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const pooldPath = NodePath.join(
  repoRoot,
  "crates",
  "target",
  "debug",
  HostProcess.Platform.defaultValue() === "win32" ? "stego-poold.exe" : "stego-poold",
);

const layerShadow = (environment: NodeJS.ProcessEnv) =>
  ProviderIngestionShadow.layer.pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "provcore-shadow-test-" })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.Environment, environment)),
  );

const shadowEnvironment = (overrides: NodeJS.ProcessEnv = {}) => ({
  ...process.env,
  STEGO_PROVCORE_MODE: "shadow",
  STEGO_POOLD_PATH: pooldPath,
  ...overrides,
});

const makePeer = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const peerCwd = NodePath.join(repoRoot, "packages", "effect-codex-app-server");
  return yield* spawner.spawn(
    ChildProcess.make(
      process.execPath,
      [path.join(peerCwd, "test/fixtures/codex-app-server-mock-peer.ts")],
      { cwd: peerCwd },
    ),
  );
});

const openShadowedClient = (options: { readonly corruptByteOffset?: number } = {}) =>
  Effect.gen(function* () {
    const shadowService = yield* ProviderIngestionShadow.ProviderIngestionShadow;
    const handle = yield* makePeer;
    const scope = yield* Scope.make();
    const shadow = yield* shadowService
      .openCodexSession({ providerSessionId: "shadow-test-session" })
      .pipe(Effect.provideService(Scope.Scope, scope));
    assert.equal(Option.isSome(shadow), true);
    if (Option.isNone(shadow)) throw new Error("shadow session disabled");
    let observedBytes = 0;
    let corrupted = false;
    const context = yield* Layer.buildWithScope(
      CodexClient.layerChildProcess(handle, {
        logIncoming: true,
        logger: shadow.value.protocolLogger,
        onIncomingBytes: (chunk) => {
          if (options.corruptByteOffset === undefined) {
            shadow.value.observeStdoutBytes(chunk);
            return;
          }
          const copy = new Uint8Array(chunk);
          const localIndex = options.corruptByteOffset - observedBytes;
          if (!corrupted && localIndex >= 0 && localIndex < copy.byteLength) {
            copy[localIndex] = copy[localIndex]! ^ 1;
            corrupted = true;
          }
          observedBytes += chunk.byteLength;
          shadow.value.observeStdoutBytes(copy);
        },
        onIncomingBytesEnd: shadow.value.observeStdoutEnd,
      }),
      scope,
    );
    const client = yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
      Effect.provide(context),
    );
    yield* shadow.value.attach(client).pipe(Effect.provideService(Scope.Scope, scope));
    return { client, handle, scope, shadow: shadow.value };
  });

const initializeAndDrive = (client: CodexClient.CodexAppServerClient["Service"]) =>
  Effect.gen(function* () {
    yield* client.request("initialize", {
      clientInfo: { name: "shadow-test", title: "Shadow Test", version: "0" },
      capabilities: { experimentalApi: true, optOutNotificationMethods: null },
    });
    yield* client.notify("initialized", undefined);
    yield* client.raw.request("mock/notifyThenRespond", {
      notification: {
        method: "item/agentMessage/delta",
        params: {
          delta: "shadowed ",
          itemId: "item-shadow",
          threadId: "thread-1",
          turnId: "turn-1",
        },
      },
    });
    yield* client.raw.request("mock/notifyThenRespond", {
      notification: {
        method: "item/agentMessage/delta",
        params: {
          delta: "text",
          itemId: "item-shadow",
          threadId: "thread-1",
          turnId: "turn-1",
        },
      },
    });
    yield* client.raw.request("mock/notifyThenRespond", {
      notification: {
        method: "item/commandExecution/outputDelta",
        params: {
          delta: "command-output",
          itemId: "item-command",
          threadId: "thread-1",
          turnId: "turn-1",
        },
      },
    });
  });

describe.skipIf(!NodeFS.existsSync(pooldPath))("ProviderIngestionShadow", () => {
  it.live("is inert when shadow mode is disabled", () =>
    Effect.gen(function* () {
      const service = yield* ProviderIngestionShadow.ProviderIngestionShadow;
      const scope = yield* Scope.make();
      const shadow = yield* service
        .openCodexSession({ providerSessionId: "disabled-shadow-test" })
        .pipe(Effect.provideService(Scope.Scope, scope));
      expect(Option.isNone(shadow)).toBe(true);
      yield* Scope.close(scope, Exit.void);
    }).pipe(
      Effect.provide(
        layerShadow(
          shadowEnvironment({
            STEGO_PROVCORE_MODE: "off",
          }),
        ),
      ),
    ),
  );

  it.live("matches daemon and production ingestion for a realistic app-server stream", () =>
    Effect.gen(function* () {
      const { client, scope, shadow } = yield* openShadowedClient();
      yield* initializeAndDrive(client);
      yield* client.raw.notify("mock/exit", {});
      yield* shadow.awaitSettled;
      const diagnostics = yield* shadow.diagnostics;
      expect(diagnostics.degradedReason).toBeUndefined();
      expect(diagnostics.divergences).toEqual([]);
      expect(diagnostics.byteFramesSent).toBeGreaterThan(0);
      expect(diagnostics.passthroughCompared).toBeGreaterThan(0);
      expect(diagnostics.textKeysCompared).toBe(2);
      expect(diagnostics.outputKeysCompared).toBe(1);
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(layerShadow(shadowEnvironment()))),
  );

  it.live("matches clean parse-error termination without passthrough leakage", () =>
    Effect.gen(function* () {
      const { client, scope, shadow } = yield* openShadowedClient();
      yield* client.request("initialize", {
        clientInfo: { name: "shadow-test", title: "Shadow Test", version: "0" },
        capabilities: { experimentalApi: true, optOutNotificationMethods: null },
      });
      yield* client.raw.notify("mock/writeRaw", { text: "{not-json" });
      yield* shadow.awaitSettled;
      const diagnostics = yield* shadow.diagnostics;
      expect(diagnostics.degradedReason).toBeUndefined();
      expect(diagnostics.divergences).toEqual([]);
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(layerShadow(shadowEnvironment()))),
  );

  it.live("reports a divergence when the daemon byte input differs", () =>
    Effect.gen(function* () {
      const { client, scope, shadow } = yield* openShadowedClient({ corruptByteOffset: 320 });
      yield* initializeAndDrive(client);
      yield* client.raw.notify("mock/exit", {});
      yield* shadow.awaitSettled;
      const diagnostics = yield* shadow.diagnostics;
      expect(diagnostics.degradedReason).toBeUndefined();
      expect(diagnostics.divergences.length).toBeGreaterThan(0);
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(layerShadow(shadowEnvironment()))),
  );

  it.live("daemon spawn failure does not break the production client", () =>
    Effect.gen(function* () {
      const { client, scope, shadow } = yield* openShadowedClient();
      yield* initializeAndDrive(client);
      yield* client.raw.notify("mock/exit", {});
      // Initialization, hot-path frames, and output frames complete while the configured
      // daemon cannot handshake; the shadow degrades itself instead of touching production.
      yield* shadow.awaitSettled;
      const diagnostics = yield* shadow.diagnostics;
      expect(diagnostics.degradedReason).toBe("daemon-pump-failure");
      yield* Scope.close(scope, Exit.void);
    }).pipe(
      Effect.provide(
        layerShadow(
          shadowEnvironment({
            STEGO_POOLD_PATH: process.execPath,
          }),
        ),
      ),
    ),
  );
});
