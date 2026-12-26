import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BotId,
  EnvironmentId,
  EventId,
  type McpStdioTransport,
  ProviderInstanceId,
  ProviderThreadId,
  type ResolvedMcpServer,
  RunId,
  ThreadId,
  TurnItemId,
} from "@stego-dev/contracts";
import * as IdAllocator from "@stego-dev/provider-core/server/IdAllocator";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpGateway from "./McpGateway.ts";
import * as McpGatewayHttp from "./McpGatewayHttp.ts";
import type { McpThreadInvocationScope } from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpSignInNotices from "./McpSignInNotices.ts";
import { agentTools } from "./resolveAgentTools.ts";
import * as SharedStdioMcpPool from "./SharedStdioMcpPool.ts";

const encodeJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");
const botA = BotId.make("bot-a");
const claude = ProviderInstanceId.make("claudeAgent");

const scopeOf = (threadId: ThreadId, providerSessionId: string): McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("environment:gateway-http-test"),
  requestNamespace: providerSessionId,
  thread: {
    threadId,
    providerSessionId,
    providerInstanceId: claude,
    ...(threadId === threadA ? { botId: botA } : {}),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 0,
});

const sessions = new Map<string, McpThreadInvocationScope>([
  ["session-a", scopeOf(threadA, "credential-a")],
  ["session-b", scopeOf(threadB, "credential-b")],
]);

const registry = Layer.succeed(
  McpSessionRegistry.McpSessionRegistry,
  McpSessionRegistry.McpSessionRegistry.of({
    issue: () => Effect.die("unused"),
    resolve: (token) => Effect.succeed(sessions.get(token)),
    touch: () => Effect.void,
    revokeProviderSession: () => Effect.void,
    revokeThread: () => Effect.void,
    revokeAll: Effect.void,
  }),
);

const projections = Layer.mock(ProjectionStore.ProjectionStoreV2)({
  getThreadShell: (threadId) =>
    Effect.succeed(
      threadId === threadA || threadId === threadB
        ? ({
            projectId: null,
            toolOverrides: undefined,
            ...(threadId === threadA ? { botId: botA } : {}),
          } as never)
        : null,
    ),
  getThreadRecords: () =>
    Effect.succeed({
      runs: [
        {
          id: RunId.make("run-a"),
          status: "running",
          rootNodeId: null,
          providerThreadId: ProviderThreadId.make("provider-thread-a"),
          providerInstanceId: claude,
        },
      ],
    } as never),
});

const eventSink = Layer.mock(EventSink.EventSinkV2)({
  write: () => Effect.succeed([]),
});

const ids = Layer.mock(IdAllocator.IdAllocatorV2)({
  allocate: { event: () => Effect.succeed(EventId.make("event-0")) } as never,
  derive: {
    runSignalTurnItem: ({ runId, signal }: { runId: RunId; signal: string }) =>
      TurnItemId.make(`${runId}:${signal}`),
  } as never,
});

const makeEchoSpawner = () =>
  Effect.sync(() => {
    let spawnCount = 0;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.gen(function* () {
        spawnCount += 1;
        const stdoutQueue = yield* Queue.unbounded<Uint8Array, Cause.Done>();
        const exitDeferred = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
        let buffer = "";

        const push = (payload: unknown) =>
          Queue.offer(stdoutQueue, textEncoder.encode(`${encodeJson(payload)}\n`)).pipe(
            Effect.asVoid,
          );

        const stdin = Sink.forEach<Uint8Array, void, never, never>((chunk) =>
          Effect.gen(function* () {
            buffer += textDecoder.decode(chunk);
            while (true) {
              const idx = buffer.indexOf("\n");
              if (idx === -1) break;
              const line = buffer.slice(0, idx).trim();
              buffer = buffer.slice(idx + 1);
              if (line.length === 0) continue;
              const msg = decodeJson(line) as {
                readonly id?: unknown;
                readonly method?: string;
                readonly params?: { readonly name?: string; readonly arguments?: unknown };
              };
              if (msg.method === "initialize" && msg.id !== undefined) {
                yield* push({
                  jsonrpc: "2.0",
                  id: msg.id,
                  result: {
                    protocolVersion: "2025-06-18",
                    capabilities: { tools: {} },
                    serverInfo: { name: "shared-calc", version: "1.0.0" },
                  },
                });
              } else if (msg.method === "tools/call" && msg.id !== undefined) {
                yield* push({
                  jsonrpc: "2.0",
                  id: msg.id,
                  result: {
                    content: [
                      {
                        type: "text",
                        text: encodeJson({
                          tool: msg.params?.name,
                          args: msg.params?.arguments ?? null,
                          spawnCount,
                        }),
                      },
                    ],
                  },
                });
              }
            }
          }),
        );

        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(2000 + spawnCount),
          stdin,
          stdout: Stream.fromQueue(stdoutQueue),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
          isRunning: Deferred.isDone(exitDeferred).pipe(Effect.map((done) => !done)),
          exitCode: Deferred.await(exitDeferred),
          exitStatus: Deferred.await(exitDeferred).pipe(
            Effect.map((code) => ({ _tag: "Exited" as const, code })),
          ),
          kill: () =>
            Effect.gen(function* () {
              yield* Queue.end(stdoutQueue).pipe(Effect.ignore);
              yield* Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(0)).pipe(
                Effect.ignore,
              );
            }),
        });
      }),
    );
    return { spawner, getSpawnCount: () => spawnCount };
  });

const postJson = (
  handler: (request: Request) => Promise<Response>,
  path: string,
  options: {
    readonly method?: string;
    readonly bearer?: string;
    readonly body?: string;
    readonly headers?: Record<string, string>;
  } = {},
) =>
  Effect.promise(() =>
    handler(
      new Request(`http://t3.local${path}`, {
        method: options.method ?? "POST",
        ...(options.body === undefined ? {} : { body: options.body }),
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(options.bearer === undefined ? {} : { authorization: `Bearer ${options.bearer}` }),
          ...options.headers,
        },
      }),
    ),
  );

it.live(
  "routes opt-in shared stdio servers through /mcp/up/<name> and multiplexes across threads while blocking unsafe servers",
  () =>
    Effect.gen(function* () {
      const echo = yield* makeEchoSpawner();
      const poolLayer = SharedStdioMcpPool.layerWithOptions().pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, echo.spawner)),
      );
      const servicesLayer = McpGateway.layer.pipe(
        Layer.provideMerge(poolLayer),
        Layer.provideMerge(McpClientOAuth.layer),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-shared-http-" })),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );
      const services = yield* Layer.build(servicesLayer);
      const gateway = Context.get(services, McpGateway.McpGateway);
      const pool = Context.get(services, SharedStdioMcpPool.SharedStdioMcpPool);

      const sharedCalcTransport: McpStdioTransport = {
        type: "stdio",
        command: "node",
        args: ["calc-mcp.mjs"],
        env: [{ name: "MODE", value: "fast", sensitive: false }],
        shared: true,
      };
      const sharedCalc: ResolvedMcpServer = {
        name: "shared-calc",
        transport: sharedCalcTransport,
      };
      const unsafeBrowser: ResolvedMcpServer = {
        name: "playwright",
        transport: {
          type: "stdio",
          command: "npx",
          args: ["-y", "@playwright/mcp"],
          env: [],
          shared: true,
        },
      };
      const directStdio: ResolvedMcpServer = {
        name: "local-files",
        transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
      };

      const settingsContext = yield* Layer.build(
        ServerSettings.ServerSettingsService.layerTest({
          mcpGatewayEnabled: false,
          mcpServers: {
            "shared-calc": { enabled: true, transport: sharedCalc.transport },
            playwright: { enabled: true, transport: unsafeBrowser.transport },
            "local-files": { enabled: true, transport: directStdio.transport },
          },
        }),
      );
      const settingsService = Context.get(settingsContext, ServerSettings.ServerSettingsService);

      const { handler } = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            McpGatewayHttp.layer.pipe(
              Layer.provide(Layer.succeedContext(services)),
              Layer.provide(registry),
              Layer.provide(projections),
              Layer.provide(
                McpSignInNotices.layer.pipe(
                  Layer.provide(Layer.mergeAll(projections, eventSink, ids)),
                ),
              ),
              Layer.provide(Layer.succeed(ServerSettings.ServerSettingsService, settingsService)),
            ),
            { disableLogger: true },
          ),
        ),
        ({ dispose }) => Effect.promise(dispose),
      );

      const toolsA = yield* gateway.route({
        enabled: false,
        providerInstanceId: claude,
        threadId: threadA,
        credentialId: "credential-a",
        endpoint: "http://127.0.0.1:3773/mcp",
        authorizationHeader: "Bearer session-a",
        cwd: "/workspace/shared",
        tools: agentTools([sharedCalc, unsafeBrowser, directStdio], []),
      });
      const toolsB = yield* gateway.route({
        enabled: false,
        providerInstanceId: claude,
        threadId: threadB,
        credentialId: "credential-b",
        endpoint: "http://127.0.0.1:3773/mcp",
        authorizationHeader: "Bearer session-b",
        cwd: "/workspace/shared",
        tools: agentTools([sharedCalc, unsafeBrowser, directStdio], []),
      });

      // Only eligible opt-in stdio server is routed through /mcp/up/<name>.
      const routedA = toolsA.servers.find((server) => server.name === "shared-calc");
      assert.deepStrictEqual(routedA?.transport, {
        type: "http",
        url: "http://127.0.0.1:3773/mcp/up/shared-calc",
        headers: [{ name: "Authorization", value: "Bearer session-a", sensitive: true }],
      });
      // Stateful browser server and non-opt-in stdio server remain direct stdio.
      assert.strictEqual(
        toolsA.servers.find((server) => server.name === "playwright")?.transport.type,
        "stdio",
      );
      assert.strictEqual(
        toolsA.servers.find((server) => server.name === "local-files")?.transport.type,
        "stdio",
      );
      assert.strictEqual(
        toolsB.servers.find((server) => server.name === "shared-calc")?.transport.type,
        "http",
      );

      // Both threads initialize and call tools concurrently over the single pooled process.
      const [initA, initB] = yield* Effect.all(
        [
          postJson(handler, "/mcp/up/shared-calc", {
            bearer: "session-a",
            body: encodeJson({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
          }),
          postJson(handler, "/mcp/up/shared-calc", {
            bearer: "session-b",
            body: encodeJson({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
          }),
        ],
        { concurrency: "unbounded" },
      );
      assert.strictEqual(initA.status, 200);
      assert.strictEqual(initB.status, 200);
      assert.strictEqual(echo.getSpawnCount(), 1);

      const notif = yield* postJson(handler, "/mcp/up/shared-calc", {
        bearer: "session-a",
        body: encodeJson({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      assert.strictEqual(notif.status, 202);

      const [callA, callB] = yield* Effect.all(
        [
          postJson(handler, "/mcp/up/shared-calc", {
            bearer: "session-a",
            body: encodeJson({
              jsonrpc: "2.0",
              id: 42,
              method: "tools/call",
              params: { name: "add", arguments: { n: 1 } },
            }),
          }),
          postJson(handler, "/mcp/up/shared-calc", {
            bearer: "session-b",
            body: encodeJson({
              jsonrpc: "2.0",
              id: 42,
              method: "tools/call",
              params: { name: "mul", arguments: { n: 2 } },
            }),
          }),
        ],
        { concurrency: "unbounded" },
      );
      assert.strictEqual(callA.status, 200);
      assert.strictEqual(callB.status, 200);
      const bodyA = decodeJson(yield* Effect.promise(() => callA.text())) as {
        readonly id: number;
        readonly result: { readonly content: ReadonlyArray<{ readonly text: string }> };
      };
      const bodyB = decodeJson(yield* Effect.promise(() => callB.text())) as {
        readonly id: number;
        readonly result: { readonly content: ReadonlyArray<{ readonly text: string }> };
      };
      assert.strictEqual(bodyA.id, 42);
      assert.strictEqual(bodyB.id, 42);
      assert.include(bodyA.result.content[0]!.text, '"tool":"add"');
      assert.include(bodyB.result.content[0]!.text, '"tool":"mul"');
      assert.strictEqual(echo.getSpawnCount(), 1);

      // Method and security checks match gateway guarantees.
      assert.strictEqual(
        (yield* postJson(handler, "/mcp/up/shared-calc", { method: "GET", bearer: "session-a" }))
          .status,
        405,
      );
      assert.strictEqual(
        (yield* postJson(handler, "/mcp/up/shared-calc", { method: "DELETE", bearer: "session-a" }))
          .status,
        204,
      );
      // DELETE does not tear down the shared process for other threads.
      assert.strictEqual(yield* pool.activeProcessCount, 1);

      assert.strictEqual(
        (yield* postJson(handler, "/mcp/up/shared-calc", {
          bearer: "session-a",
          body: "{not-json",
        })).status,
        400,
      );
      assert.strictEqual(
        (yield* postJson(handler, "/mcp/up/shared-calc", {
          bearer: "session-a",
          headers: { origin: "https://evil.example" },
          body: encodeJson({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        })).status,
        403,
      );
      assert.strictEqual(
        (yield* postJson(handler, "/mcp/up/playwright", { bearer: "session-a", body: "{}" }))
          .status,
        404,
      );

      // Turning shared off in settings immediately revokes gateway access.
      yield* settingsService.updateSettings({
        mcpServers: {
          "shared-calc": {
            enabled: true,
            transport: { ...sharedCalcTransport, shared: false },
          },
        },
      });
      assert.strictEqual(
        (yield* postJson(handler, "/mcp/up/shared-calc", {
          bearer: "session-a",
          body: encodeJson({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
        })).status,
        404,
      );
    }).pipe(Effect.scoped),
);
