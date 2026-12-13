// @effect-diagnostics nodeBuiltinImport:off - integration tests spawn the real daemon and mock peer.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as CodexClient from "effect-codex-app-server/client";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import { describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as ProviderIngestionMirror from "./ProviderIngestionMirror.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const isWindows = HostProcess.Platform.defaultValue() === "win32";
const pooldPath = NodePath.join(
  repoRoot,
  "crates/target/debug",
  isWindows ? "stego-poold.exe" : "stego-poold",
);

const layerMirror = (environment: NodeJS.ProcessEnv) =>
  ProviderIngestionMirror.layer.pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "provcore-mirror-test-" })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.Environment, environment)),
  );

const mirrorEnvironment = (overrides: NodeJS.ProcessEnv = {}) => ({
  ...process.env,
  STEGO_PROVCORE_MODE: "mirror",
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
      {
        cwd: peerCwd,
      },
    ),
  );
});

const openMirroredClient = Effect.gen(function* () {
  const mirrorService = yield* ProviderIngestionMirror.ProviderIngestionMirror;
  const handle = yield* makePeer;
  const scope = yield* Scope.make();
  const opened = yield* mirrorService
    .openCodexSession({ providerSessionId: "mirror-test-session" })
    .pipe(Effect.provideService(Scope.Scope, scope));
  assert.equal(Option.isSome(opened), true);
  if (Option.isNone(opened)) throw new Error("mirror session disabled");
  const context = yield* Layer.buildWithScope(
    CodexClient.layerChildProcess(handle, { incoming: "external" }),
    scope,
  );
  const baseClient = yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
    Effect.provide(context),
  );
  yield* opened.value
    .attach({ handle, client: baseClient })
    .pipe(Effect.provideService(Scope.Scope, scope));
  return {
    client: { ...baseClient, provcoreMirror: opened.value.mirror },
    baseClient,
    handle,
    scope,
    session: opened.value,
  };
});

const initialize = (client: CodexClient.CodexAppServerClient["Service"]) =>
  Effect.gen(function* () {
    yield* client.request("initialize", {
      clientInfo: { name: "mirror-test", title: "Mirror Test", version: "0" },
      capabilities: { experimentalApi: true, optOutNotificationMethods: null },
    });
    yield* client.notify("initialized", undefined);
  });

describe("ProviderIngestionMirror", () => {
  it.effect("stays completely disabled without mirror mode", () =>
    Effect.gen(function* () {
      const service = yield* ProviderIngestionMirror.ProviderIngestionMirror;
      const opened = yield* Effect.scoped(
        service.openCodexSession({ providerSessionId: "disabled-session" }),
      );
      assert.equal(Option.isNone(opened), true);
    }).pipe(Effect.provide(layerMirror({ ...process.env, STEGO_POOLD_PATH: pooldPath }))),
  );

  it.effect("drives client routing, hot increments, and schema-drop passthrough", () =>
    Effect.gen(function* () {
      const { client, scope } = yield* openMirroredClient;
      const textEvents = yield* Queue.unbounded<unknown>();
      const outputEvents = yield* Queue.unbounded<unknown>();
      assert.isDefined(client.provcoreMirror);
      yield* client.provcoreMirror!.handleTextIncrement((event) =>
        Queue.offer(textEvents, event).pipe(Effect.asVoid),
      );
      yield* client.provcoreMirror!.handleOutputIncrement((event) =>
        Queue.offer(outputEvents, event).pipe(Effect.asVoid),
      );
      yield* initialize(client);
      const initial = (yield* Queue.take(textEvents)) as { text?: string };
      assert.equal(initial.text, "Mock server is ready.");

      // A schema-invalid hot notification is daemon passthrough. The production
      // client schema gate must drop it without terminating or reordering later frames.
      const invalid = JSON.stringify({
        method: "item/agentMessage/delta",
        params: { itemId: "item-invalid", threadId: "thread-1", turnId: "turn-1" },
      });
      yield* client.raw.request("mock/writeRaw", { text: invalid });
      const response = yield* client.raw.request("mock/notifyThenRespond", {
        notification: {
          method: "item/commandExecution/outputDelta",
          params: {
            delta: "output ",
            itemId: "item-command",
            threadId: "thread-1",
            turnId: "turn-1",
          },
        },
      });
      assert.deepEqual(response, { answered: true });
      const output = (yield* Queue.take(outputEvents)) as { text?: string };
      assert.equal(output.text, "output ");

      yield* client.raw.request("mock/exit", {});
      const exit = yield* Effect.exit(client.awaitTermination);
      assert.equal(Exit.isFailure(exit), true);
      if (Exit.isFailure(exit)) {
        assert.match(Cause.pretty(exit.cause), /InputStreamEnded|ProcessExited/u);
      }
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(layerMirror(mirrorEnvironment())), Effect.scoped),
  );

  it.effect.skipIf(isWindows)(
    "daemon death is session-fatal and later sessions degrade to legacy",
    () =>
      Effect.gen(function* () {
        const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-fake-poold-"));
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })).pipe(
            Effect.ignore,
          ),
        );
        const fakePath = NodePath.join(directory, "fake-poold.mjs");
        NodeFS.writeFileSync(
          fakePath,
          `let rest="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>{rest+=c;const lines=rest.split("\\n");rest=lines.pop()??"";for(const line of lines){if(!line.trim())continue;const m=JSON.parse(line);if(m.type==="hello")process.stdout.write(JSON.stringify({type:"hello",id:m.id,protocolVersion:1,capabilities:["provcore"]})+"\\n");else if(m.type==="provOpen")process.stdout.write(JSON.stringify({type:"provOpened",id:m.id})+"\\n");else if(m.type==="provInBytes")process.exit(0)}});`,
        );
        const launcher = NodePath.join(directory, isWindows ? "poold.cmd" : "poold");
        NodeFS.writeFileSync(
          launcher,
          isWindows
            ? `@echo off\r\n"${process.execPath}" "${fakePath}" %*\r\n`
            : `#!/bin/sh\nexec "${process.execPath}" "${fakePath}" "$@"\n`,
          { mode: 0o755 },
        );
        const environment = mirrorEnvironment({ STEGO_POOLD_PATH: launcher });
        yield* Effect.gen(function* () {
          const service = yield* ProviderIngestionMirror.ProviderIngestionMirror;
          const scope = yield* Scope.make();
          const first = yield* service
            .openCodexSession({ providerSessionId: "death-session" })
            .pipe(Effect.provideService(Scope.Scope, scope));
          assert.equal(Option.isSome(first), true);
          if (Option.isNone(first)) throw new Error("fake daemon did not open");
          const handle = yield* makePeer;
          const context = yield* Layer.buildWithScope(
            CodexClient.layerChildProcess(handle, { incoming: "external" }),
            scope,
          );
          const client = yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
            Effect.provide(context),
          );
          yield* first.value
            .attach({ handle, client })
            .pipe(Effect.provideService(Scope.Scope, scope));
          yield* initialize(client).pipe(Effect.ignore);
          const exit = yield* Effect.exit(
            client.awaitTermination.pipe(Effect.timeout("3 seconds")),
          );
          assert.equal(Exit.isFailure(exit), true);
          const second = yield* service
            .openCodexSession({ providerSessionId: "after-death" })
            .pipe(Effect.provideService(Scope.Scope, scope));
          assert.equal(Option.isNone(second), true);
          yield* Scope.close(scope, Exit.void);
        }).pipe(Effect.scoped, Effect.provide(layerMirror(environment)));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
