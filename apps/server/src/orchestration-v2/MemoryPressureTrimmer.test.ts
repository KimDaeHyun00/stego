import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderSessionId,
  type ThreadId,
} from "@stego-dev/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { describe, expect } from "vite-plus/test";

import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as McpProviderSessions from "@stego-dev/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@stego-dev/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@stego-dev/provider-core/server/ProviderAdapter";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { HostPressureDetails } from "../harness/HostPressure.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as MemoryPressureTrimmer from "./MemoryPressureTrimmer.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const makePressureDetails = (overrides: Partial<HostPressureDetails> = {}): HostPressureDetails => {
  const memoryHold = overrides.memoryHold ?? false;
  const cpuHold = overrides.cpuHold ?? false;
  const hold = overrides.hold ?? (memoryHold || cpuHold);
  return {
    reason: null,
    freeBytes: 8 * 1024 ** 3,
    totalBytes: 32 * 1024 ** 3,
    freeRatio: 0.25,
    heapUsedBytes: 128 * 1024 ** 2,
    rssBytes: 256 * 1024 ** 2,
    cpuBusyRatio: 0.15,
    ...overrides,
    hold,
    memoryHold,
    cpuHold,
  };
};

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const runtimePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: process.cwd(),
} satisfies ProviderAdapter.ProviderAdapterV2RuntimePolicy;

const makeMockSessionManagerLayer = (
  releaseSettledMemory?: ProviderSessionManager.ProviderSessionManagerV2Shape["releaseSettledMemory"],
) =>
  Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)(
    releaseSettledMemory === undefined ? {} : { releaseSettledMemory },
  );

const makeRealSessionManagerLayer = (
  eventQueuesRef: Ref.Ref<
    ReadonlyMap<string, Queue.Queue<ProviderAdapter.ProviderAdapterV2Event, Cause.Done>>
  >,
) => {
  const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerDb = SqlitePersistence.layerMemory;
  const layerStores = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
    Layer.provide(layerDb),
  );
  const layerEventSink = EventSink.layer.pipe(Layer.provide(Layer.mergeAll(layerStores, layerDb)));
  const layerAdapter = ProviderAdapterRegistry.layerSingle(
    ProviderAdapter.ProviderAdapterV2.of({
      instanceId: modelSelection.instanceId,
      driver: CODEX_DRIVER,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: (input) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const events = yield* Queue.unbounded<
            ProviderAdapter.ProviderAdapterV2Event,
            Cause.Done
          >();
          yield* Ref.update(eventQueuesRef, (current) => {
            const updated = new Map(current);
            updated.set(String(input.providerSessionId), events);
            return updated;
          });
          const session: OrchestrationV2ProviderSession = {
            id: input.providerSessionId,
            driver: CODEX_DRIVER,
            providerInstanceId: modelSelection.instanceId,
            status: "ready",
            cwd: process.cwd(),
            model: "gpt-5.4",
            capabilities: {
              ...CodexProviderCapabilitiesV2,
              sessions: {
                ...CodexProviderCapabilitiesV2.sessions,
                supportsMultipleProviderThreadsPerSession: false,
              },
            },
            createdAt: now,
            updatedAt: now,
            lastError: null,
          };
          return {
            instanceId: modelSelection.instanceId,
            driver: CODEX_DRIVER,
            providerSessionId: input.providerSessionId,
            providerSession: session,
            events: Stream.fromQueue(events),
            ensureThread: () => Effect.die("unused"),
            resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
            startTurn: () => Effect.void,
            steerTurn: () => Effect.void,
            interruptTurn: () => Effect.void,
            respondToRuntimeRequest: () => Effect.void,
            readThreadSnapshot: () => Effect.die("unused"),
            rollbackThread: () => Effect.die("unused"),
            forkThread: () => Effect.die("unused"),
          } satisfies ProviderAdapter.ProviderAdapterV2SessionRuntime;
        }),
    }),
  );
  const layerMockMcpRegistry = Layer.mock(McpSessionRegistry.McpSessionRegistry)({
    revokeThread: () => Effect.void,
    revokeProviderSession: () => Effect.void,
  });
  const layerCommandOutput = CommandOutputHub.layer.pipe(
    Layer.provide(Layer.merge(layerEventSink, layerStores)),
  );
  const layerIngestor = ProviderEventIngestor.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          getInstance: () => Effect.undefined,
        }),
        layerEventSink,
        IdAllocator.layer,
        layerStores,
        ThreadCommandExecutor.layer,
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          resolveBranchName: () => Effect.succeed(null),
        }),
      ),
    ),
  );
  const layerBase = Layer.mergeAll(
    layerStores,
    layerEventSink,
    EffectOutbox.layer.pipe(Layer.provide(layerDb)),
    IdAllocator.layer,
    layerMockMcpRegistry,
    McpProviderSessions.layer,
    ThreadCommandExecutor.layer,
  );
  const layerManager = ProviderSessionManager.layerWithOptions({
    idleTimeoutMs: 60 * 60_000,
    configureMcp: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerAdapter,
        layerCommandOutput,
        layerIngestor,
        ProviderInstallationGate.layer,
      ),
    ),
    Layer.provideMerge(layerBase),
    Layer.provide(layerPlatform),
  );

  return layerManager;
};

describe("computeNextTrimCooldownMs", () => {
  it("caps long GC pauses at MAX_BUSY_TRIM_INTERVAL_MS (2 minutes) and floors short pauses", () => {
    expect(MemoryPressureTrimmer.MAX_BUSY_TRIM_INTERVAL_MS).toBe(120_000);
    expect(MemoryPressureTrimmer.computeNextTrimCooldownMs(0)).toBe(
      MemoryPressureTrimmer.MIN_TRIM_INTERVAL_MS,
    );
    expect(MemoryPressureTrimmer.computeNextTrimCooldownMs(-50)).toBe(
      MemoryPressureTrimmer.MIN_TRIM_INTERVAL_MS,
    );
    expect(MemoryPressureTrimmer.computeNextTrimCooldownMs(Number.NaN)).toBe(
      MemoryPressureTrimmer.MIN_TRIM_INTERVAL_MS,
    );
    expect(MemoryPressureTrimmer.computeNextTrimCooldownMs(50)).toBe(10_000);
    // 5s GC pause * 200 = 1,000,000ms (16.6 min) -> must cap at 120,000ms (2 min).
    expect(MemoryPressureTrimmer.computeNextTrimCooldownMs(5_000)).toBe(120_000);
    expect(MemoryPressureTrimmer.computeNextTrimCooldownMs(Number.POSITIVE_INFINITY)).toBe(120_000);
  });
});

describe("MemoryPressureTrimmer", () => {
  it.effect(
    "runs onBeforeTrim and releaseSettledMemory strictly before GC, then notifies host pressure recheck",
    () =>
      Effect.gen(function* () {
        const order: Array<string> = [];
        let fakeHeapBytes = 512 * 1024 ** 2;
        let fakePauseClock = 1_000;

        const trimmerLayer = MemoryPressureTrimmer.layerWithOptions({
          startMonitor: false,
          readPressureDetails: () => makePressureDetails({ heapUsedBytes: fakeHeapBytes }),
          onBeforeTrim: ({ reason, aggressive }) =>
            Effect.sync(() => {
              order.push(`before:${reason}:${aggressive}`);
            }),
          gc: () => {
            order.push("gc");
            fakePauseClock += 25;
            fakeHeapBytes = 192 * 1024 ** 2;
          },
          readPauseNowMs: () => fakePauseClock,
          notifyRecheck: () => {
            order.push("notifyRecheck");
          },
        }).pipe(
          Layer.provide(
            makeMockSessionManagerLayer((options) =>
              Effect.sync(() => {
                order.push(`releaseSettledMemory:${options?.aggressive === true}`);
                return {
                  releasedSessions: 3,
                  clearedSuggestions: 5,
                  prunedSubscribers: 2,
                };
              }),
            ),
          ),
        );

        const report = yield* Effect.gen(function* () {
          const trimmer = yield* MemoryPressureTrimmer.MemoryPressureTrimmer;
          return yield* trimmer.trimOnce({ reason: "memory_pressure", aggressive: true });
        }).pipe(Effect.provide(trimmerLayer), Effect.scoped);

        expect(order).toEqual([
          "before:memory_pressure:true",
          "releaseSettledMemory:true",
          "gc",
          "notifyRecheck",
        ]);
        expect(report.executed).toBe(true);
        expect(report.skippedReason).toBeNull();
        expect(report.releasedSessions).toBe(3);
        expect(report.clearedSuggestions).toBe(5);
        expect(report.prunedSubscribers).toBe(2);
        expect(report.gcRan).toBe(true);
        expect(report.gcPauseMs).toBe(25);
        expect(report.heapBeforeBytes).toBe(512 * 1024 ** 2);
        expect(report.heapAfterBytes).toBe(192 * 1024 ** 2);
      }),
  );

  it.effect(
    "caps cooldown at 2 minutes after a 5-second GC pause so trimming resumes right after 120s (senpi#9321)",
    () =>
      Effect.gen(function* () {
        let fakePauseClock = 0;
        let gcCount = 0;

        const trimmerLayer = MemoryPressureTrimmer.layerWithOptions({
          startMonitor: false,
          readPressureDetails: () => makePressureDetails(),
          gc: () => {
            gcCount += 1;
            fakePauseClock += 5_000;
          },
          readPauseNowMs: () => fakePauseClock,
          notifyRecheck: () => undefined,
        }).pipe(
          Layer.provide(
            makeMockSessionManagerLayer(() =>
              Effect.succeed({
                releasedSessions: 1,
                clearedSuggestions: 0,
                prunedSubscribers: 0,
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const trimmer = yield* MemoryPressureTrimmer.MemoryPressureTrimmer;

          const first = yield* trimmer.trimOnce({ reason: "memory_pressure", aggressive: true });
          expect(first.executed).toBe(true);
          expect(first.gcPauseMs).toBe(5_000);
          expect(first.nextCooldownMs).toBe(MemoryPressureTrimmer.MAX_BUSY_TRIM_INTERVAL_MS);
          expect(gcCount).toBe(1);

          // At 119s, cooldown is still active.
          yield* TestClock.adjust("119 seconds");
          const blocked = yield* trimmer.trimOnce({ reason: "memory_pressure", aggressive: true });
          expect(blocked.executed).toBe(false);
          expect(blocked.skippedReason).toBe("cooldown");
          expect(gcCount).toBe(1);

          // At 120s (not 16.6 minutes), trimming resumes cleanly.
          yield* TestClock.adjust("1 second");
          const resumed = yield* trimmer.trimOnce({ reason: "memory_pressure", aggressive: true });
          expect(resumed.executed).toBe(true);
          expect(resumed.skippedReason).toBeNull();
          expect(gcCount).toBe(2);
        }).pipe(Effect.provide(trimmerLayer), Effect.scoped);
      }),
  );

  it.effect(
    "triggers aggressive trim on host pressure rising edge, periodic idle trim on idle interval, and stops on scope close",
    () =>
      Effect.gen(function* () {
        let held = false;
        const calls: Array<{ readonly aggressive: boolean }> = [];

        const trimmerLayer = MemoryPressureTrimmer.layerWithOptions({
          pollIntervalMs: 1_000,
          periodicIdleIntervalMs: 5 * 60_000,
          readPressureDetails: () => makePressureDetails({ memoryHold: held }),
          gc: null,
          notifyRecheck: () => undefined,
        }).pipe(
          Layer.provide(
            makeMockSessionManagerLayer((options) =>
              Effect.sync(() => {
                calls.push({ aggressive: options?.aggressive === true });
                return { releasedSessions: 0, clearedSuggestions: 0, prunedSubscribers: 0 };
              }),
            ),
          ),
        );

        const scope = yield* Scope.make();
        const services = yield* Layer.buildWithScope(trimmerLayer, scope);
        const trimmer = Context.get(services, MemoryPressureTrimmer.MemoryPressureTrimmer);

        // Transition false -> true triggers immediate aggressive trim once.
        held = true;
        yield* TestClock.adjust("1 second");
        expect(calls).toEqual([{ aggressive: true }]);
        expect((yield* trimmer.getLastReport)?.reason).toBe("memory_pressure");

        // Staying held does not re-trigger aggressive trims on every poll.
        yield* TestClock.adjust("10 seconds");
        expect(calls).toHaveLength(1);

        // Recovering and idling for 5 minutes triggers a non-aggressive periodic_idle trim.
        held = false;
        yield* TestClock.adjust("5 minutes");
        expect(calls).toEqual([{ aggressive: true }, { aggressive: false }]);
        expect((yield* trimmer.getLastReport)?.reason).toBe("periodic_idle");

        // Closing the scope tears down the monitor fiber cleanly.
        yield* Scope.close(scope, Exit.void);
        held = true;
        yield* TestClock.adjust("10 minutes");
        expect(calls).toHaveLength(2);
      }),
  );

  it.effect(
    "does not trigger memory_pressure trimming on a CPU >= 95% spike when memoryHold is false",
    () =>
      Effect.gen(function* () {
        let memoryHold = false;
        let cpuHold = false;
        let cpuBusyRatio = 0.1;
        const calls: Array<{ readonly aggressive: boolean }> = [];
        let gcCount = 0;

        const trimmerLayer = MemoryPressureTrimmer.layerWithOptions({
          pollIntervalMs: 1_000,
          periodicIdleIntervalMs: 5 * 60_000,
          readPressureDetails: () =>
            makePressureDetails({
              hold: memoryHold || cpuHold,
              memoryHold,
              cpuHold,
              cpuBusyRatio,
              reason: cpuHold ? "CPU was 98.0% busy" : null,
            }),
          gc: () => {
            gcCount += 1;
          },
          notifyRecheck: () => undefined,
        }).pipe(
          Layer.provide(
            makeMockSessionManagerLayer((options) =>
              Effect.sync(() => {
                calls.push({ aggressive: options?.aggressive === true });
                return { releasedSessions: 0, clearedSuggestions: 0, prunedSubscribers: 0 };
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const trimmer = yield* MemoryPressureTrimmer.MemoryPressureTrimmer;

          // CPU spike (98% busy) sets hold=true, cpuHold=true, memoryHold=false -> must NOT trim.
          cpuHold = true;
          cpuBusyRatio = 0.98;
          yield* TestClock.adjust("10 seconds");
          expect(calls).toEqual([]);
          expect(gcCount).toBe(0);
          expect(yield* trimmer.getLastReport).toBeNull();

          // Real memory pressure (memoryHold=true) triggers aggressive trim immediately.
          memoryHold = true;
          yield* TestClock.adjust("1 second");
          expect(calls).toEqual([{ aggressive: true }]);
          expect(gcCount).toBe(1);
          expect((yield* trimmer.getLastReport)?.reason).toBe("memory_pressure");
        }).pipe(Effect.provide(trimmerLayer), Effect.scoped);
      }),
  );

  it.effect(
    "backs off polling from 5s to 30s when calm and idle, and returns to 5s immediately upon pressure",
    () =>
      Effect.gen(function* () {
        let pressure = makePressureDetails();
        let reads = 0;

        const trimmerLayer = MemoryPressureTrimmer.layerWithOptions({
          periodicIdleIntervalMs: 5 * 60_000,
          readPressureDetails: () => {
            reads += 1;
            return pressure;
          },
          gc: null,
          notifyRecheck: () => undefined,
        }).pipe(Layer.provide(makeMockSessionManagerLayer()));

        yield* Effect.gen(function* () {
          // First 3 calm polls run at the 5s active interval (5s, 10s, 15s).
          yield* TestClock.adjust("15 seconds");
          expect(reads).toBe(3);

          // Once backed off to 30s, the next 60s only wakes twice (45s, 75s) instead of 12 times.
          yield* TestClock.adjust("60 seconds");
          expect(reads).toBe(5);

          // Pressure resets backoff immediately back to 5s on the next poll (105s -> 110s -> 115s).
          pressure = makePressureDetails({ cpuHold: true, cpuBusyRatio: 0.97 });
          yield* TestClock.adjust("30 seconds");
          expect(reads).toBe(6);

          yield* TestClock.adjust("10 seconds");
          expect(reads).toBe(8);
        }).pipe(Effect.provide(trimmerLayer), Effect.scoped);
      }),
  );

  it.effect(
    "isolates onBeforeTrim defects and synchronous throws so release and GC still complete",
    () =>
      Effect.gen(function* () {
        const scenarios: ReadonlyArray<() => Effect.Effect<void>> = [
          () => Effect.die(new Error("hook defect")),
          () => {
            throw new Error("hook sync throw");
          },
        ];

        for (const scenario of scenarios) {
          let releasedCalls = 0;
          let gcCalls = 0;
          let notifyCalls = 0;

          const trimmerLayer = MemoryPressureTrimmer.layerWithOptions({
            startMonitor: false,
            readPressureDetails: () => makePressureDetails({ memoryHold: true }),
            onBeforeTrim: () => scenario(),
            gc: () => {
              gcCalls += 1;
            },
            notifyRecheck: () => {
              notifyCalls += 1;
            },
          }).pipe(
            Layer.provide(
              makeMockSessionManagerLayer(() =>
                Effect.sync(() => {
                  releasedCalls += 1;
                  return { releasedSessions: 1, clearedSuggestions: 0, prunedSubscribers: 0 };
                }),
              ),
            ),
          );

          const report = yield* Effect.gen(function* () {
            const trimmer = yield* MemoryPressureTrimmer.MemoryPressureTrimmer;
            return yield* trimmer.trimOnce({
              reason: "memory_pressure",
              aggressive: true,
              force: true,
            });
          }).pipe(Effect.provide(trimmerLayer), Effect.scoped);

          expect(report.executed).toBe(true);
          expect(report.releasedSessions).toBe(1);
          expect(report.gcRan).toBe(true);
          expect(releasedCalls).toBe(1);
          expect(gcCalls).toBe(1);
          expect(notifyCalls).toBe(1);
        }
      }),
  );

  it.effect(
    "strips launcher-injected --expose-gc from NODE_OPTIONS on initialization while preserving user options",
    () =>
      Effect.gen(function* () {
        const fakeEnv: NodeJS.ProcessEnv = {
          NODE_OPTIONS: "--max-old-space-size=4096 --expose-gc",
          STEGO_LAUNCHER_STRIP_EXPOSE_GC: "1",
        };

        const trimmerLayer = MemoryPressureTrimmer.layerWithOptions({
          startMonitor: false,
        }).pipe(Layer.provide(makeMockSessionManagerLayer()));

        yield* Effect.void.pipe(
          Effect.provide(trimmerLayer),
          Effect.provideService(HostProcess.Environment, fakeEnv),
          Effect.scoped,
        );

        expect(fakeEnv.NODE_OPTIONS).toBe("--max-old-space-size=4096");
        expect(fakeEnv.STEGO_LAUNCHER_STRIP_EXPOSE_GC).toBeUndefined();

        // When --expose-gc was the only NODE_OPTIONS entry, remove NODE_OPTIONS cleanly.
        const onlyExposeGcEnv: NodeJS.ProcessEnv = {
          NODE_OPTIONS: "--expose-gc",
          STEGO_LAUNCHER_STRIP_EXPOSE_GC: "1",
        };
        yield* Effect.void.pipe(
          Effect.provide(trimmerLayer),
          Effect.provideService(HostProcess.Environment, onlyExposeGcEnv),
          Effect.scoped,
        );
        expect(onlyExposeGcEnv.NODE_OPTIONS).toBeUndefined();
        expect(onlyExposeGcEnv.STEGO_LAUNCHER_STRIP_EXPOSE_GC).toBeUndefined();
      }),
  );

  it.effect("provides the default MemoryPressureTrimmer.layer cleanly", () =>
    Effect.gen(function* () {
      const trimmer = yield* MemoryPressureTrimmer.MemoryPressureTrimmer;
      const report = yield* trimmer.trimOnce({ reason: "manual", aggressive: false });
      expect(report.executed).toBe(true);
      expect(report.reason).toBe("manual");
    }).pipe(
      Effect.provide(
        MemoryPressureTrimmer.layer.pipe(Layer.provide(makeMockSessionManagerLayer())),
      ),
      Effect.scoped,
    ),
  );

  it.effect(
    "soak regression: 20 settled sessions x 12 cycles leave zero lingering sessions, suggestions, or subscribers while never releasing a busy session",
    () =>
      Effect.gen(function* () {
        const eventQueuesRef = yield* Ref.make<
          ReadonlyMap<string, Queue.Queue<ProviderAdapter.ProviderAdapterV2Event, Cause.Done>>
        >(new Map());
        const baseLayer = makeRealSessionManagerLayer(eventQueuesRef);
        const trimmerLayer = MemoryPressureTrimmer.layerWithOptions({
          startMonitor: false,
          readPressureDetails: () => makePressureDetails({ memoryHold: true }),
          gc: () => undefined,
          readPauseNowMs: () => 10,
          notifyRecheck: () => undefined,
        }).pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const trimmer = yield* MemoryPressureTrimmer.MemoryPressureTrimmer;
          const eventSink = yield* EventSink.EventSinkV2;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
          const now = yield* DateTime.now;
          const projectId = yield* idAllocator.allocate.project({ fixtureName: "soak-project" });

          const createThread = (name: string) =>
            Effect.gen(function* () {
              const threadId = yield* idAllocator.allocate.thread({
                fixtureName: name,
                projectId,
              });
              const providerThreadId = idAllocator.derive.providerThread({
                driver: CODEX_DRIVER,
                nativeThreadId: `native-${name}`,
              });
              const thread: OrchestrationV2AppThread = {
                createdBy: "user",
                creationSource: "web",
                id: threadId,
                projectId,
                title: name,
                providerInstanceId: modelSelection.instanceId,
                modelSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                activeProviderThreadId: providerThreadId,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: threadId,
                },
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
                deletedAt: null,
              };
              yield* eventSink.write({
                events: [
                  {
                    id: yield* idAllocator.allocate.event({ threadId }),
                    type: "thread.created",
                    threadId,
                    occurredAt: now,
                    payload: thread,
                  },
                ],
              });
              return { threadId, providerThreadId };
            });

          // Open one actively busy session that must survive every aggressive soak trim untouched.
          const busyThread = yield* createThread("busy-guard-thread");
          const busySessionId = yield* idAllocator.allocate.providerSession({
            providerInstanceId: modelSelection.instanceId,
            threadId: busyThread.threadId,
          });
          const busyRuntime = yield* manager.open({
            threadId: busyThread.threadId,
            providerSessionId: busySessionId,
            modelSelection,
            runtimePolicy,
          });
          const busyRunId = idAllocator.derive.run({ threadId: busyThread.threadId, ordinal: 1 });
          const busyProviderThread: OrchestrationV2ProviderThread = {
            id: busyThread.providerThreadId,
            driver: CODEX_DRIVER,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId: busySessionId,
            appThreadId: busyThread.threadId,
            ownerNodeId: null,
            nativeThreadRef: {
              driver: CODEX_DRIVER,
              nativeId: "native-busy-guard-thread",
              strength: "strong",
            },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          };
          yield* busyRuntime.startTurn({
            appThread: (yield* projectionStore.getThreadProjection(busyThread.threadId)).thread,
            threadId: busyThread.threadId,
            runId: busyRunId,
            runOrdinal: 1,
            providerTurnOrdinal: 1,
            attemptId: idAllocator.derive.runAttempt({ runId: busyRunId, attemptOrdinal: 1 }),
            rootNodeId: idAllocator.derive.rootNode({ runId: busyRunId }),
            providerThread: busyProviderThread,
            message: {
              createdBy: "user",
              creationSource: "server",
              messageId: yield* idAllocator.allocate.message({
                threadId: busyThread.threadId,
                ordinal: 1,
              }),
              text: "Active busy turn",
              attachments: [],
            },
            modelSelection,
            runtimePolicy,
          });

          const sessionsPerRound = 20;
          const rounds = 12;
          const residualPerRound: Array<number> = [];
          let totalReleased = 0;
          let totalSuggestionsCleared = 0;
          let totalSubscribersPruned = 0;

          for (let round = 0; round < rounds; round += 1) {
            const roundItems: Array<{
              readonly threadId: ThreadId;
              readonly sessionId: ProviderSessionId;
            }> = [];

            for (let index = 0; index < sessionsPerRound; index += 1) {
              const name = `soak-r${round}-s${index}`;
              const { threadId } = yield* createThread(name);
              const sessionId = yield* idAllocator.allocate.providerSession({
                providerInstanceId: modelSelection.instanceId,
                threadId,
              });
              const runtime = yield* manager.open({
                threadId,
                providerSessionId: sessionId,
                modelSelection,
                runtimePolicy,
              });

              // Leak an unconsumed event subscription to prove orphan subscriber pruning.
              yield* runtime.subscribeEvents!;
              // Subscribe and interrupt runtime.events to prove scope finalizer cleanup.
              const ephemeralFiber = yield* runtime.events.pipe(
                Stream.runDrain,
                Effect.forkChild({ startImmediately: true }),
              );
              yield* Fiber.interrupt(ephemeralFiber);

              // Publish a prompt suggestion and verify it is cached before trim.
              const eventQueue = (yield* Ref.get(eventQueuesRef)).get(String(sessionId))!;
              yield* Queue.offer(eventQueue, {
                type: "prompt_suggestion.updated",
                driver: CODEX_DRIVER,
                threadId,
                runId: idAllocator.derive.run({ threadId, ordinal: 1 }),
                text: `Next prompt for ${name}`,
              });
              const suggestion = yield* manager.subscribePromptSuggestion(threadId).pipe(
                Stream.filter((value) => value !== null),
                Stream.runHead,
              );
              assert.isTrue(Option.isSome(suggestion));
              roundItems.push({ threadId, sessionId });
            }

            const report = yield* trimmer.trimOnce({
              reason: "memory_pressure",
              aggressive: true,
              force: true,
            });
            assert.isTrue(report.executed);
            assert.equal(report.releasedSessions, sessionsPerRound);
            assert.equal(report.clearedSuggestions, sessionsPerRound);
            assert.equal(report.prunedSubscribers, sessionsPerRound);

            totalReleased += report.releasedSessions;
            totalSuggestionsCleared += report.clearedSuggestions;
            totalSubscribersPruned += report.prunedSubscribers;

            // Active busy session must remain untouched across every soak round.
            assert.isTrue(yield* manager.isLive(busySessionId));

            // Every settled session and cached suggestion from this round must converge to 0.
            let residualCount = 0;
            for (const item of roundItems) {
              if (yield* manager.isLive(item.sessionId)) residualCount += 1;
              const currentSuggestion = yield* manager
                .subscribePromptSuggestion(item.threadId)
                .pipe(Stream.runHead);
              if (Option.isSome(currentSuggestion) && currentSuggestion.value !== null) {
                residualCount += 1;
              }
            }
            residualPerRound.push(residualCount);
          }

          assert.equal(totalReleased, sessionsPerRound * rounds);
          assert.equal(totalSuggestionsCleared, sessionsPerRound * rounds);
          assert.equal(totalSubscribersPruned, sessionsPerRound * rounds);
          assert.deepEqual(
            residualPerRound,
            Array.from({ length: rounds }, () => 0),
          );

          // Once the busy turn finishes, aggressive trim can safely release it too.
          const busyQueue = (yield* Ref.get(eventQueuesRef)).get(String(busySessionId))!;
          yield* Queue.offer(busyQueue, {
            type: "turn.terminal",
            driver: CODEX_DRIVER,
            providerThreadId: busyThread.providerThreadId,
            providerTurnId: idAllocator.derive.providerTurn({
              driver: CODEX_DRIVER,
              nativeTurnId: "native-busy-turn",
            }),
            runOrdinal: 1,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* TestClock.adjust("1 second");
          const finalReport = yield* trimmer.trimOnce({
            reason: "memory_pressure",
            aggressive: true,
            force: true,
          });
          assert.equal(finalReport.releasedSessions, 1);
          assert.isFalse(yield* manager.isLive(busySessionId));
        }).pipe(Effect.provide(trimmerLayer), Effect.scoped);
      }),
  );

  it.effect(
    "runs dynamically registered before-trim hooks in isolation and unregisters cleanly",
    () =>
      Effect.gen(function* () {
        const events: Array<string> = [];
        const trimmerLayer = MemoryPressureTrimmer.layerWithOptions({
          startMonitor: false,
          gc: () => {
            events.push("gc");
          },
          notifyRecheck: () => undefined,
          onBeforeTrim: ({ aggressive }) =>
            Effect.sync(() => {
              events.push(`static:${aggressive}`);
            }),
        }).pipe(Layer.provide(makeMockSessionManagerLayer()));

        yield* Effect.gen(function* () {
          const trimmer = yield* MemoryPressureTrimmer.MemoryPressureTrimmer;
          const unregisterFailing = yield* trimmer.registerBeforeTrimHook("failing", () =>
            Effect.die("boom"),
          );
          const unregisterOk = yield* trimmer.registerBeforeTrimHook(
            "server-browser",
            ({ reason }) =>
              Effect.sync(() => {
                events.push(`dynamic:${reason}`);
              }),
          );

          yield* trimmer.trimOnce({ reason: "memory_pressure", aggressive: true, force: true });
          expect(events).toEqual(["static:true", "dynamic:memory_pressure", "gc"]);

          unregisterFailing();
          unregisterOk();
          events.length = 0;

          yield* trimmer.trimOnce({ reason: "periodic_idle", aggressive: false, force: true });
          expect(events).toEqual(["static:false", "gc"]);
        }).pipe(Effect.provide(trimmerLayer), Effect.scoped);
      }),
  );
});
