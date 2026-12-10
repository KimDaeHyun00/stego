// @effect-diagnostics nodeBuiltinImport:off - integration harness writes a directly spawnable peer shim.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  CodexSettings,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as IdAllocator from "@stego-dev/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@stego-dev/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@stego-dev/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@stego-dev/provider-core/server/ProviderEventLoggers";

import * as ServerConfig from "../config.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as CodexAdapterV2 from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CodexDaemonFrontProcess from "./CodexDaemonFrontProcess.ts";
import * as ProviderIngestionMirror from "./ProviderIngestionMirror.ts";

const isWindows = HostProcess.Platform.defaultValue() === "win32";
export const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
export const pooldPath = NodePath.join(
  repoRoot,
  "crates/target/debug",
  isWindows ? "stego-poold.exe" : "stego-poold",
);

const MODEL_SELECTION = {
  instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
  model: "gpt-5.4",
} satisfies ModelSelection;

const RUNTIME_POLICY = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

const mirrorEnvironment = (mode: "legacy" | "mirror" | "daemon-front") => ({
  ...process.env,
  STEGO_POOLD_PATH: pooldPath,
  ...(mode === "legacy" ? { STEGO_PROVCORE_MODE: "" } : { STEGO_PROVCORE_MODE: mode }),
});

const mirrorStack = (mode: "legacy" | "mirror" | "daemon-front") =>
  Layer.mergeAll(ProviderIngestionMirror.layer, CodexDaemonFrontProcess.layer).pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: `provcore-${mode}-adapter-test-` }),
    ),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.Environment, mirrorEnvironment(mode))),
  );

const decodeCodexSettings = Schema.decodeEffect(CodexSettings);

const productionFactoryLayer = (mode: "legacy" | "mirror" | "daemon-front") =>
  CodexAdapterV2.layerAppServerClientFactory.pipe(
    Layer.provideMerge(mirrorStack(mode)),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(PortScanner.layerTest),
    Layer.provideMerge(
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
  );

/** Copy the peer into an ASCII-only temp path; cmd.exe shims are unreliable with Unicode source paths. */
export const makeScriptedCodexLauncher = Effect.fnUntraced(function* (scenario: string) {
  yield* Effect.void;
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-scripted-codex-"));
  const peerPath = NodePath.join(directory, "scripted-peer.mjs");
  NodeFS.copyFileSync(
    NodePath.join(repoRoot, "apps/server/src/provider/fixtures/codex-scripted-app-server.mjs"),
    peerPath,
  );
  const launcher = NodePath.join(directory, isWindows ? "codex.cmd" : "codex");
  NodeFS.writeFileSync(
    launcher,
    isWindows
      ? `@echo off\r\n"${process.execPath}" "${peerPath}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${peerPath}" "$@"\n`,
    { mode: 0o755 },
  );
  return { directory, launcher, peerPath, scenario };
});

const makeAppThread = (input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: import("effect/DateTime").Utc;
}): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id: input.threadId,
  projectId: ProjectId.make(`project-${input.threadId}`),
  title: "Provcore mirror integration",
  providerInstanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
  modelSelection: MODEL_SELECTION,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: input.providerThread.id,
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: input.threadId,
  },
  forkedFrom: null,
  createdAt: input.now,
  updatedAt: input.now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

export interface ScriptedAdapterTurnResult {
  readonly events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>;
  readonly streamFailure: unknown;
  readonly launcherDirectory: string;
  readonly daemonPid: Effect.Effect<import("effect/Option").Option<number>, never>;
}

/**
 * Runs the production Codex app-server client factory and the full adapter. The
 * child is the deterministic scripted peer; `mirror` mode therefore exercises
 * the real factory, daemon, pump, provEvents consumer, adapter, and completion path.
 */
export const runScriptedAdapterTurn = Effect.fn("runScriptedAdapterTurn")(function* (input: {
  readonly mode: "legacy" | "mirror" | "daemon-front";
  readonly scenario?: "integration" | "heavy";
  readonly eventLimit?: number;
  readonly onEvent?: (
    event: ProviderAdapter.ProviderAdapterV2Event,
  ) => Effect.Effect<void, never, never>;
  readonly beforeStartTurn?: (
    daemonPid: Effect.Effect<import("effect/Option").Option<number>, never>,
  ) => Effect.Effect<void, never, never>;
  readonly expectStreamFailure?: boolean;
}) {
  const scenario = input.scenario ?? "integration";
  const launcher = yield* makeScriptedCodexLauncher(scenario);
  const factoryContext = yield* Layer.build(productionFactoryLayer(input.mode));
  const clientFactory = yield* Effect.service(CodexAdapterV2.CodexAppServerClientFactory).pipe(
    Effect.provide(factoryContext),
  );
  const mirrorService = yield* Effect.service(ProviderIngestionMirror.ProviderIngestionMirror).pipe(
    Effect.provide(factoryContext),
  );
  const settings = yield* decodeCodexSettings({
    binaryPath: launcher.launcher,
  }).pipe(Effect.orDie);
  const adapter = yield* CodexAdapterV2.makeCodexAdapterV2({
    instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
    settings,
    environment: { STEGO_SCRIPTED_PEER_SCENARIO: scenario },
    clientFactory,
    digest: yield* Digest.Digest,
    fileSystem: yield* FileSystem.FileSystem,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    serverConfig: yield* ServerConfig.ServerConfig,
  });

  const threadId = ThreadId.make(`thread-provcore-${input.mode}-${scenario}`);
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make(
      `provider-session-provcore-${input.mode}-${scenario}`,
    ),
    modelSelection: MODEL_SELECTION,
    runtimePolicy: RUNTIME_POLICY,
  });
  const providerThread = yield* runtime.ensureThread({
    threadId,
    modelSelection: MODEL_SELECTION,
    runtimePolicy: RUNTIME_POLICY,
  });
  const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
  const terminal = yield* Deferred.make<void>();
  const streamFailure = yield* Deferred.make<unknown>();
  yield* runtime.events.pipe(
    Stream.runForEach((event) =>
      Effect.sync(() => {
        events.push(event);
      }).pipe(
        Effect.andThen(input.onEvent === undefined ? Effect.void : input.onEvent(event)),
        Effect.andThen(
          event.type === "turn.terminal" ? Deferred.succeed(terminal, undefined) : Effect.void,
        ),
      ),
    ),
    Effect.catch((error) => Deferred.succeed(streamFailure, error).pipe(Effect.asVoid)),
    Effect.forkScoped,
  );

  if (input.beforeStartTurn !== undefined) {
    yield* input.beforeStartTurn(mirrorService.daemonPid);
  }
  const now = yield* DateTime.now;
  const attemptId = RunAttemptId.make(`attempt-provcore-${input.mode}-${scenario}`);
  yield* runtime.startTurn({
    appThread: makeAppThread({ threadId, providerThread, now }),
    threadId,
    runId: RunId.make(`run-${attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: 1,
    attemptId,
    rootNodeId: NodeId.make(`node-${attemptId}`),
    providerThread,
    message: {
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message-${attemptId}`),
      text: "Run the scripted turn.",
      attachments: [],
    },
    modelSelection: MODEL_SELECTION,
    runtimePolicy: RUNTIME_POLICY,
  });
  const failure =
    input.expectStreamFailure === true
      ? yield* Deferred.await(streamFailure).pipe(Effect.timeout("10 seconds"), Effect.option)
      : yield* Deferred.await(terminal).pipe(
          Effect.timeout("10 seconds"),
          Effect.as(Option.none()),
        );
  return {
    events,
    streamFailure: failure._tag === "Some" ? failure.value : undefined,
    launcherDirectory: launcher.directory,
    daemonPid: mirrorService.daemonPid,
  } satisfies ScriptedAdapterTurnResult;
});

export const integrationHarnessLayer = Layer.mergeAll(
  NodeCrypto.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "provcore-adapter-harness-" }),
).pipe(Layer.provideMerge(NodeServices.layer));
