import {
  EnvironmentId,
  EventId,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadHistoryPage,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadDetailSnapshot,
  type OrchestrationV2ThreadStreamItem,
} from "@stego-dev/contracts";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type NetworkStatus,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Persistence from "../platform/persistence.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import { v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import * as ThreadHistoryController from "./threadHistoryController.ts";
import {
  createEnvironmentThreadStateAtoms,
  THREAD_RESUME_CACHE_MAX_ENTRIES,
  THREAD_RESUME_PREFETCH_MAX_ENTRIES,
  THREAD_RESUME_VISITED_MAX_ENTRIES,
  type EnvironmentThreadState,
  type ThreadResumeCacheLimits,
} from "./threads.ts";
import * as ThreadSnapshotLoader from "./threadSnapshotHttp.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const THREAD_ID = v2ThreadId;
const THREAD: OrchestrationV2ThreadProjection = {
  ...v2Projection,
  thread: { ...v2Projection.thread, title: "Cached thread" },
};
const SNAPSHOT: OrchestrationV2ThreadDetailSnapshot = { snapshotSequence: 7, projection: THREAD };

const makeHarness = Effect.fn("TestThreadAtoms.makeHarness")(function* (options?: {
  readonly snapshot?: OrchestrationV2ThreadDetailSnapshot;
  readonly socketSnapshot?: false;
  readonly resumeCacheLimits?: ThreadResumeCacheLimits;
  readonly prepared?: Option.Option<PreparedConnection>;
  readonly snapshotByThreadId?: ReadonlyMap<ThreadId, OrchestrationV2ThreadDetailSnapshot>;
  readonly onHttpLoad?: (threadId: ThreadId) => Effect.Effect<void>;
}) {
  const subscriptions = yield* Queue.unbounded<{
    readonly threadId: ThreadId;
    readonly afterSequence: number | undefined;
    readonly events: Queue.Queue<OrchestrationV2ThreadStreamItem>;
    readonly closed: Deferred.Deferred<void>;
  }>();
  const olderLoads = yield* Queue.unbounded<{
    readonly cursor: string | null;
    readonly response: Deferred.Deferred<OrchestrationV2ThreadHistoryPage>;
    readonly closed: Deferred.Deferred<void>;
  }>();
  const snapshot = options?.snapshot ?? SNAPSHOT;
  const snapshotFor = (threadId: ThreadId): OrchestrationV2ThreadDetailSnapshot =>
    options?.snapshotByThreadId?.get(threadId) ?? {
      ...snapshot,
      projection: {
        ...snapshot.projection,
        thread: {
          ...snapshot.projection.thread,
          id: threadId,
          title: `Thread ${threadId}`,
        },
      },
    };
  let httpLoads = 0;
  let diskLoads = 0;
  let opened = 0;
  let active = 0;
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: {
      readonly threadId: ThreadId;
      readonly afterSequence?: number;
    }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const events = yield* Queue.unbounded<OrchestrationV2ThreadStreamItem>();
          const closed = yield* Deferred.make<void>();
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              opened += 1;
              active += 1;
            }),
            () =>
              Effect.sync(() => {
                active -= 1;
              }).pipe(Effect.andThen(Deferred.succeed(closed, undefined))),
          );
          yield* Queue.offer(subscriptions, {
            threadId: input.threadId,
            afterSequence: input.afterSequence,
            events,
            closed,
          });
          // Like a paging server, a fresh subscribe opens with the bounded snapshot.
          if (input.afterSequence === undefined && options?.socketSnapshot !== false) {
            yield* Queue.offer(events, { kind: "snapshot", ...snapshotFor(input.threadId) });
          }
          return Stream.fromQueue(events);
        }),
      ),
  } as unknown as WsRpcProtocolClient;
  const session: RpcSession = {
    client,
    initialConfig: Effect.succeed({
      threadResumeCompletionMarker: true,
      threadSnapshotPagination: true,
    } as never),
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
      options?.prepared ??
        Option.some({
          environmentId: TARGET.environmentId,
          label: TARGET.label,
          httpBaseUrl: TARGET.httpBaseUrl,
          socketUrl: TARGET.wsBaseUrl,
          httpAuthorization: null,
          target: TARGET,
        }),
    ),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
      new Map(),
    ),
    networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
    start: Effect.void,
    register: () => Effect.die("Unexpected environment registration"),
    relayGeneration: Effect.succeed(0),
    assertKnownAddress: () => Effect.die("Unexpected address check"),
    reconcilePlatform: () => Effect.die("Unexpected environment reconciliation"),
    remove: () => Effect.die("Unexpected environment removal"),
    removeRoute: () => Effect.die("Unexpected route removal"),
    reorderRoutes: () => Effect.die("Unexpected route reorder"),
    followServerLabel: () => Effect.succeedNone,
    removeRelayEnvironments: () => Effect.die("Unexpected environment removal"),
    retryNow: () => Effect.void,
    setEnabled: () => Effect.die("Unexpected environment toggle"),
    setPinned: () => Effect.die("Unexpected environment pin"),
    setCompatibility: () => Effect.die("Unexpected compatibility update"),
    state: () => SubscriptionRef.get(supervisor.state),
    stateChanges: () => SubscriptionRef.changes(supervisor.state),
    run: (_environmentId, effect) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    runStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  });
  const historyController = yield* Effect.service(
    ThreadHistoryController.ThreadHistoryController,
  ).pipe(Effect.provide(ThreadHistoryController.layer));
  const historyHttpClient = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const response = yield* Deferred.make<OrchestrationV2ThreadHistoryPage>();
      const closed = yield* Deferred.make<void>();
      yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined));
      yield* Queue.offer(olderLoads, { cursor: url.searchParams.get("cursor"), response, closed });
      const page = yield* Deferred.await(response);
      return HttpClientResponse.fromWeb(request, Response.json(page));
    }).pipe(Effect.scoped),
  );
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(ThreadHistoryController.ThreadHistoryController, historyController),
      Layer.succeed(HttpClient.HttpClient, historyHttpClient),
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      Layer.succeed(
        Persistence.EnvironmentCacheStore,
        Persistence.EnvironmentCacheStore.of({
          loadShell: () => Effect.succeedNone,
          saveShell: () => Effect.void,
          loadThread: () =>
            Effect.sync(() => {
              diskLoads += 1;
              return Option.none();
            }),
          saveThread: () => Effect.void,
          removeThread: () => Effect.void,
          loadServerConfig: () => Effect.succeedNone,
          saveServerConfig: () => Effect.void,
          loadVcsRefs: () => Effect.succeedNone,
          saveVcsRefs: () => Effect.void,
          removeVcsRefs: () => Effect.void,
          clearVcsRefs: () => Effect.void,
          clear: () => Effect.void,
        }),
      ),
      Layer.succeed(
        ThreadSnapshotLoader.ThreadSnapshotLoader,
        ThreadSnapshotLoader.ThreadSnapshotLoader.of({
          load: (_prepared, threadId) =>
            Effect.gen(function* () {
              httpLoads += 1;
              if (options?.onHttpLoad !== undefined) {
                yield* options.onHttpLoad(threadId);
              }
              const loaded = snapshotFor(threadId);
              return {
                _tag: "present" as const,
                snapshot: loaded,
                ...(loaded.historyCursor === undefined
                  ? {}
                  : {
                      history: {
                        historyCursor: loaded.historyCursor,
                        hasMoreHistory: loaded.hasMoreHistory ?? false,
                        latestLocalTurnOrdinal: loaded.latestLocalTurnOrdinal ?? null,
                      },
                    }),
              };
            }),
        }),
      ),
    ),
  );
  const raw = createEnvironmentThreadStateAtoms(
    runtime,
    options?.resumeCacheLimits === undefined
      ? undefined
      : { resumeCacheLimits: options.resumeCacheLimits },
  );
  const details = createEnvironmentThreadDetailAtoms(raw.stateAtom);
  const ref = { environmentId: TARGET.environmentId, threadId: THREAD_ID };
  const stateAtom = details.stateAtom(ref);
  const makeRegistry = Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make({ defaultIdleTTL: 60_000, timeoutResolution: 1 })),
    (registry) => Effect.sync(() => registry.dispose()),
  );
  const registry = yield* makeRegistry;

  return {
    registry,
    makeRegistry,
    rawAtoms: raw,
    stateAtom,
    details,
    ref,
    subscriptions,
    olderLoads,
    replaceSession: SubscriptionRef.set(supervisor.session, Option.some({ ...session })),
    entries: environmentRegistry.entries,
    loadEarlier: () => historyController.loadEarlier(TARGET.environmentId, THREAD_ID),
    counts: () => ({ httpLoads, diskLoads, opened, active }),
  };
});

function observeState(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<EnvironmentThreadState>,
  predicate: (state: EnvironmentThreadState) => boolean,
) {
  return AtomRegistry.toStream(registry, atom).pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
}

function currentThread(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<EnvironmentThreadState>,
) {
  return Option.getOrThrow(registry.get(atom).data);
}

describe("createEnvironmentThreadStateAtoms", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.effect("keeps warm data and resumes a completed cursor without loading another snapshot", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const unmount = h.registry.mount(h.stateAtom);
      const first = yield* Queue.take(h.subscriptions);
      yield* Queue.offer(first.events, {
        kind: "event",
        sequence: 8,
        event: {
          id: EventId.make("metadata-1"),
          type: "thread.metadata-updated",
          threadId: THREAD_ID,
          occurredAt: THREAD.thread.updatedAt,
          payload: { ...THREAD.thread, title: "Retained title" },
        },
      });
      yield* Queue.offer(first.events, { kind: "synchronized" });
      yield* observeState(h.registry, h.stateAtom, (state) => state.status === "live");
      const before = currentThread(h.registry, h.stateAtom);
      unmount();
      yield* Deferred.await(first.closed);
      const remount = h.registry.mount(h.stateAtom);
      expect(currentThread(h.registry, h.stateAtom)).toBe(before);
      const next = yield* Queue.take(h.subscriptions);
      expect(next.afterSequence).toBe(8);
      expect(h.counts()).toEqual({ httpLoads: 0, diskLoads: 1, opened: 2, active: 1 });
      remount();
      yield* Deferred.await(next.closed);
    }),
  );

  it.effect("cancels older-page work on unmount and permits it again on a warm return", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        snapshot: {
          ...SNAPSHOT,
          historyCursor: "older-1",
          hasMoreHistory: true,
        },
      });
      const unmount = h.registry.mount(h.stateAtom);
      const first = yield* Queue.take(h.subscriptions);
      yield* Queue.offer(first.events, { kind: "synchronized" });
      yield* observeState(h.registry, h.stateAtom, (state) => state.status === "live");
      const loading = yield* h.loadEarlier().pipe(Effect.forkScoped);
      const older = yield* Queue.take(h.olderLoads);
      expect(h.registry.get(h.stateAtom).history.loading).toBe(true);
      unmount();
      yield* Deferred.await(first.closed);
      yield* Deferred.await(older.closed);
      yield* Fiber.await(loading);
      const remount = h.registry.mount(h.stateAtom);
      const next = yield* Queue.take(h.subscriptions);
      expect(h.registry.get(h.stateAtom).history.loading).toBe(false);
      const retrying = yield* h.loadEarlier().pipe(Effect.forkScoped);
      const retried = yield* Queue.take(h.olderLoads);
      expect(retried.cursor).toBe("older-1");
      expect(h.counts().httpLoads).toBe(0);
      remount();
      yield* Deferred.await(next.closed);
      yield* Deferred.await(retried.closed);
      yield* Fiber.await(retrying);
    }),
  );

  it.effect("opens from the bounded socket snapshot without HTTP and merges older history", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ socketSnapshot: false });
      const unmount = h.registry.mount(h.stateAtom);
      const subscription = yield* Queue.take(h.subscriptions);
      expect(subscription.afterSequence).toBeUndefined();

      yield* Queue.offer(subscription.events, {
        kind: "snapshot",
        snapshotSequence: 12,
        projection: THREAD,
        historyCursor: "socket-older-1",
        hasMoreHistory: true,
        latestLocalTurnOrdinal: 4,
      });
      yield* Queue.offer(subscription.events, { kind: "synchronized" });
      yield* observeState(
        h.registry,
        h.stateAtom,
        (state) => state.status === "live" && state.history.historyCursor === "socket-older-1",
      );

      const loading = yield* h.loadEarlier().pipe(Effect.forkScoped);
      const request = yield* Queue.take(h.olderLoads);
      expect(request.cursor).toBe("socket-older-1");
      const olderItem = {
        id: TurnItemId.make("socket-fallback-older-item"),
        type: "command_execution" as const,
        threadId: THREAD_ID,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed" as const,
        title: "Earlier command",
        input: "pwd",
        output: "/workspace",
        exitCode: 0,
        startedAt: THREAD.thread.createdAt,
        completedAt: THREAD.thread.createdAt,
        updatedAt: THREAD.thread.createdAt,
      };
      yield* Deferred.succeed(request.response, {
        snapshotSequence: 12,
        items: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: THREAD_ID,
            sourceItemId: olderItem.id,
            item: olderItem,
          },
        ],
        nextCursor: null,
        hasMoreHistory: false,
      });
      expect(yield* Fiber.join(loading)).toEqual({ _tag: "loaded" });

      const state = h.registry.get(h.stateAtom);
      expect(Option.getOrThrow(state.data).visibleTurnItems.map((row) => row.sourceItemId)).toEqual(
        [olderItem.id],
      );
      expect(state.history).toMatchObject({
        historyCursor: null,
        hasMoreHistory: false,
        loading: false,
        error: null,
        expanded: true,
        latestLocalTurnOrdinal: 4,
      });
      expect(h.counts().httpLoads).toBe(0);

      unmount();
      yield* Deferred.await(subscription.closed);
    }),
  );
});

it.effect("keeps snapshot boundaries and completion markers ordered inside a replay batch", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness();
    const unmount = h.registry.mount(h.stateAtom);
    const first = yield* Queue.take(h.subscriptions);
    const title = (sequence: number, value: string): OrchestrationV2ThreadStreamItem => ({
      kind: "event",
      sequence,
      event: {
        id: EventId.make(`batch-title-${sequence}`),
        type: "thread.metadata-updated",
        threadId: THREAD_ID,
        occurredAt: THREAD.thread.updatedAt,
        payload: { ...THREAD.thread, title: value },
      },
    });
    yield* Queue.offerAll(first.events, [
      title(8, "Before snapshot"),
      {
        kind: "snapshot",
        snapshotSequence: 20,
        projection: THREAD,
        historyCursor: "older-batch",
        hasMoreHistory: true,
        latestLocalTurnOrdinal: 10,
      },
      title(21, "After snapshot"),
      title(19, "Stale replay"),
      { kind: "synchronized" },
    ]);
    const state = yield* observeState(h.registry, h.stateAtom, (value) => value.status === "live");
    expect(Option.getOrThrow(state.data).thread.title).toBe("After snapshot");
    expect(state.history.historyCursor).toBe("older-batch");
    expect(state.history.latestLocalTurnOrdinal).toBe(10);
    unmount();
    yield* Deferred.await(first.closed);
    const remount = h.registry.mount(h.stateAtom);
    const next = yield* Queue.take(h.subscriptions);
    expect(next.afterSequence).toBe(21);
    remount();
    yield* Deferred.await(next.closed);
  }),
);

describe("resumeFamily unified 12-slot bounded LRU and read-only HTTP prefetch", () => {
  const visitAndUnmount = Effect.fn("TestThreadAtoms.visitAndUnmount")(function* (
    h: Effect.Success<ReturnType<typeof makeHarness>>,
    threadId: ThreadId,
  ) {
    const atom = h.details.stateAtom({ environmentId: TARGET.environmentId, threadId });
    const unmount = h.registry.mount(atom);
    const sub = yield* Queue.take(h.subscriptions);
    yield* Queue.offer(sub.events, { kind: "synchronized" });
    yield* observeState(h.registry, atom, (state) => state.status === "live");
    unmount();
    yield* Deferred.await(sub.closed);
    return sub;
  });

  it("uses unified 12-slot limits (10 visited + 2 prefetch) by default", () => {
    expect(THREAD_RESUME_CACHE_MAX_ENTRIES).toBe(12);
    expect(THREAD_RESUME_VISITED_MAX_ENTRIES).toBe(10);
    expect(THREAD_RESUME_PREFETCH_MAX_ENTRIES).toBe(2);
  });

  it.effect(
    "bounds visited entries to 10 slots and evicts the oldest visited snapshot on overflow",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const threadIds = Array.from({ length: 11 }, (_, index) =>
          ThreadId.make(`visited-thread-${index + 1}`),
        );

        for (const id of threadIds) {
          const sub = yield* visitAndUnmount(h, id);
          expect(sub.afterSequence).toBeUndefined();
        }

        const stats = h.rawAtoms.resumeCacheStats(h.registry);
        expect(stats.visited).toBe(10);
        expect(stats.prefetch).toBe(0);
        expect(stats.total).toBe(10);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, threadIds[0]!)).toBe(
          false,
        );
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, threadIds[1]!)).toBe(
          true,
        );
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, threadIds[10]!)).toBe(
          true,
        );

        // Reopening the evicted oldest thread loads fresh (no afterSequence), whereas a retained
        // thread resumes warmly from sequence 7.
        const evictedReopen = yield* visitAndUnmount(h, threadIds[0]!);
        expect(evictedReopen.afterSequence).toBeUndefined();

        const retainedReopen = yield* visitAndUnmount(h, threadIds[10]!);
        expect(retainedReopen.afterSequence).toBe(7);
      }),
  );

  it.effect(
    "prefetches over HTTP without opening WS subscriptions, bounds prefetch to 2 slots, and promotes on open",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const p1 = ThreadId.make("prefetch-1");
        const p2 = ThreadId.make("prefetch-2");
        const p3 = ThreadId.make("prefetch-3");

        expect(yield* h.rawAtoms.prefetchSnapshot(h.registry, TARGET.environmentId, p1)).toEqual({
          _tag: "prefetched",
        });
        expect(yield* h.rawAtoms.prefetchSnapshot(h.registry, TARGET.environmentId, p2)).toEqual({
          _tag: "prefetched",
        });
        // Zero WS subscriptions opened during prefetch.
        expect(h.counts()).toEqual({ httpLoads: 2, diskLoads: 0, opened: 0, active: 0 });
        expect(h.rawAtoms.resumeCacheStats(h.registry)).toMatchObject({
          total: 2,
          visited: 0,
          prefetch: 2,
        });

        // Re-prefetching an already cached thread is a no-op with zero extra HTTP loads.
        expect(yield* h.rawAtoms.prefetchSnapshot(h.registry, TARGET.environmentId, p2)).toEqual({
          _tag: "noop",
          reason: "cached",
        });
        expect(h.counts().httpLoads).toBe(2);

        // A 3rd prefetch evicts the oldest prefetch entry (p1), retaining p2 and p3.
        expect(yield* h.rawAtoms.prefetchSnapshot(h.registry, TARGET.environmentId, p3)).toEqual({
          _tag: "prefetched",
        });
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, p1)).toBe(false);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, p2)).toBe(true);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, p3)).toBe(true);
        expect(h.counts().opened).toBe(0);

        // Opening p3 promotes it from prefetch -> visited and resumes immediately via afterSequence.
        const atom = h.details.stateAtom({ environmentId: TARGET.environmentId, threadId: p3 });
        const unmount = h.registry.mount(atom);
        expect(Option.getOrThrow(h.registry.get(atom).data).thread.id).toBe(p3);
        const sub = yield* Queue.take(h.subscriptions);
        expect(sub.afterSequence).toBe(7);
        expect(h.rawAtoms.resumeCacheStats(h.registry)).toMatchObject({
          total: 2,
          visited: 1,
          prefetch: 1,
        });
        // Prefetching a live visited thread is a no-op.
        expect(yield* h.rawAtoms.prefetchSnapshot(h.registry, TARGET.environmentId, p3)).toEqual({
          _tag: "noop",
          reason: "cached",
        });
        expect(h.counts().httpLoads).toBe(3);

        unmount();
        yield* Deferred.await(sub.closed);
      }),
  );

  it.effect(
    "evicts prefetch partition before oldest visited when exceeding unified total capacity",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          resumeCacheLimits: { maxTotal: 4, maxVisited: 4, maxPrefetch: 2 },
        });
        const v1 = ThreadId.make("v-1");
        const v2 = ThreadId.make("v-2");
        const v3 = ThreadId.make("v-3");
        const v4 = ThreadId.make("v-4");
        const p1 = ThreadId.make("p-1");
        const p2 = ThreadId.make("p-2");

        yield* visitAndUnmount(h, v1);
        yield* visitAndUnmount(h, v2);
        yield* h.rawAtoms.prefetchSnapshot(h.registry, TARGET.environmentId, p1);
        yield* h.rawAtoms.prefetchSnapshot(h.registry, TARGET.environmentId, p2);
        expect(h.rawAtoms.resumeCacheStats(h.registry)).toMatchObject({
          total: 4,
          visited: 2,
          prefetch: 2,
        });

        // Adding v3 pushes total over 4 -> evicts oldest prefetch (p1) first, keeping v1 & v2.
        yield* visitAndUnmount(h, v3);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, p1)).toBe(false);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, p2)).toBe(true);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, v1)).toBe(true);

        // Adding v4 evicts remaining prefetch (p2) before touching any visited entry.
        yield* visitAndUnmount(h, v4);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, p2)).toBe(false);
        expect(h.rawAtoms.resumeCacheStats(h.registry)).toMatchObject({
          total: 4,
          visited: 4,
          prefetch: 0,
        });

        // Once prefetch is empty, a 5th visited entry evicts oldest visited (v1).
        const v5 = ThreadId.make("v-5");
        yield* visitAndUnmount(h, v5);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, v1)).toBe(false);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, v2)).toBe(true);
        expect(h.rawAtoms.hasCachedSnapshot(h.registry, TARGET.environmentId, v5)).toBe(true);
      }),
  );

  it.effect("deduplicates concurrent in-flight prefetches and skips when not prepared", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const h = yield* makeHarness({
        onHttpLoad: () =>
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(gate))),
      });
      const targetId = ThreadId.make("dedupe-prefetch");

      const first = yield* h.rawAtoms
        .prefetchSnapshot(h.registry, TARGET.environmentId, targetId)
        .pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      const second = yield* h.rawAtoms
        .prefetchSnapshot(h.registry, TARGET.environmentId, targetId)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Effect.yieldNow;

      yield* Deferred.succeed(gate, undefined);
      expect(yield* Fiber.join(first)).toEqual({ _tag: "prefetched" });
      expect(yield* Fiber.join(second)).toEqual({ _tag: "prefetched" });
      expect(h.counts().httpLoads).toBe(1);
      expect(h.counts().opened).toBe(0);

      const unprepared = yield* makeHarness({ prepared: Option.none() });
      expect(
        yield* unprepared.rawAtoms.prefetchSnapshot(
          unprepared.registry,
          TARGET.environmentId,
          targetId,
        ),
      ).toEqual({
        _tag: "noop",
        reason: "not-prepared",
      });
      expect(unprepared.counts().httpLoads).toBe(0);
    }),
  );
});
