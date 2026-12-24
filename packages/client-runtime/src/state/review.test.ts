import {
  EnvironmentId,
  WS_METHODS,
  type ReviewDiffPreviewInput,
  type ReviewDiffPreviewResult,
} from "@stego-dev/contracts";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type NetworkStatus,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type * as RpcSession from "../rpc/session.ts";
import { createReviewEnvironmentAtoms, REVIEW_USER_REFRESHES_IDLE_TTL_MS } from "./review.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("review-ttl-env"),
  label: "Review TTL Env",
  httpBaseUrl: "https://review.example.test",
  wsBaseUrl: "wss://review.example.test",
});

const makeReviewHarness = Effect.fn("ReviewTest.makeHarness")(function* (options?: {
  readonly userRefreshesIdleTtlMs?: number;
}) {
  let fileVersion = "A";
  let patchReads = 0;
  let generatedAtTick = 100;

  const rpcSession = {
    client: {
      [WS_METHODS.reviewGetDiffPreview]: (input: ReviewDiffPreviewInput) =>
        Effect.sync((): ReviewDiffPreviewResult => {
          if (input.file) patchReads += 1;
          generatedAtTick += 1;
          return {
            cwd: input.cwd,
            generatedAt: DateTime.makeUnsafe(generatedAtTick),
            sources: [
              {
                id: "working-tree",
                kind: "working-tree",
                title: "Uncommitted",
                baseRef: "HEAD",
                headRef: null,
                diff: input.file ? `diff-${fileVersion}` : "",
                diffHash: fileVersion,
                truncated: false,
                patchesDeferred: input.file === undefined,
                files: [
                  {
                    path: "a.ts",
                    previousPath: null,
                    additions: 1,
                    deletions: 0,
                    fingerprint: fileVersion,
                  },
                ],
              },
            ],
          };
        }),
    },
  } as unknown as RpcSession.RpcSession;

  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
      attempt: 1,
      generation: 1,
    }),
    session: yield* SubscriptionRef.make(Option.some(rpcSession)),
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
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

  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
  );
  const review = createReviewEnvironmentAtoms(
    runtime,
    options?.userRefreshesIdleTtlMs === undefined
      ? undefined
      : { userRefreshesIdleTtlMs: options.userRefreshesIdleTtlMs },
  );

  const registry = yield* Effect.acquireRelease(
    Effect.sync(() =>
      AtomRegistry.make({
        defaultIdleTTL: 100,
        timeoutResolution: 5,
        scheduleTask: (task) => {
          let cancelled = false;
          queueMicrotask(() => {
            if (!cancelled) task();
          });
          return () => {
            cancelled = true;
          };
        },
      }),
    ),
    (instance) => Effect.sync(() => instance.dispose()),
  );

  return {
    review,
    registry,
    setFileVersion: (version: string) => {
      fileVersion = version;
    },
    getPatchReads: () => patchReads,
  };
});

function awaitSettledSuccess<A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) {
  return AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }).pipe(
    Effect.tap(() => Effect.yieldNow),
  );
}

function countUserRefreshNodes(registry: AtomRegistry.AtomRegistry): number {
  let count = 0;
  for (const node of registry.getNodes().values()) {
    if (node.atom.label?.[0] === "environment-data:review:user-refreshes") {
      count += 1;
    }
  }
  return count;
}

describe("createReviewEnvironmentAtoms userRefreshes idle TTL", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses a finite 15-minute default idle TTL instead of infinite keepAlive", () => {
    expect(REVIEW_USER_REFRESHES_IDLE_TTL_MS).toBe(15 * 60_000);
  });

  it.effect(
    "keeps userRefreshes alive while mounted, sweeps after idle TTL, and avoids fake refreshes on reopen",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
        const idleTtlMs = 200;
        const h = yield* makeReviewHarness({ userRefreshesIdleTtlMs: idleTtlMs });
        const previewTarget = {
          environmentId: TARGET.environmentId,
          input: { cwd: "/repo", sourceKind: "working-tree", metadataOnly: true },
        } as const;
        const preview = h.review.diffPreview(previewTarget);
        const patch = h.review.diffFilePatch({
          environmentId: TARGET.environmentId,
          input: {
            request: {
              cwd: "/repo",
              sourceKind: "working-tree",
              file: { sourceKind: "working-tree", path: "a.ts", previousPath: null },
            },
            cacheKey: "a.ts",
            preview: previewTarget.input,
          },
        });

        const unmountPreview = h.registry.mount(preview);
        const unmountPatch = h.registry.mount(patch);
        yield* awaitSettledSuccess(h.registry, preview);
        expect((yield* awaitSettledSuccess(h.registry, patch)).diff).toBe("diff-A");
        expect(h.getPatchReads()).toBe(1);
        expect(countUserRefreshNodes(h.registry)).toBe(1);

        // Staying mounted longer than the idle TTL must never sweep or reset userRefreshes.
        vi.advanceTimersByTime(idleTtlMs * 5);
        expect(countUserRefreshNodes(h.registry)).toBe(1);

        // Explicit user refresh re-reads the patch even when the file fingerprint is unchanged.
        h.review.markDiffPreviewUserRefresh(h.registry, previewTarget);
        h.registry.refresh(preview);
        yield* awaitSettledSuccess(h.registry, preview);
        yield* awaitSettledSuccess(h.registry, patch);
        expect(h.getPatchReads()).toBe(2);

        // Closing the review panel lets userRefreshes expire and be swept after its idle TTL.
        unmountPatch();
        unmountPreview();
        yield* Effect.promise(() => Promise.resolve().then(() => Promise.resolve()));
        vi.advanceTimersByTime(idleTtlMs + 50);
        expect(countUserRefreshNodes(h.registry)).toBe(0);

        // Reopening with the same fingerprint must not fake a Refresh when userRefreshes resets to 0.
        const remountPreview = h.registry.mount(preview);
        const remountPatch = h.registry.mount(patch);
        yield* awaitSettledSuccess(h.registry, preview);
        yield* awaitSettledSuccess(h.registry, patch);
        const readsAfterReopen = h.getPatchReads();

        // A background refresh with unchanged fingerprint skips an extra patch read.
        h.registry.refresh(preview);
        yield* awaitSettledSuccess(h.registry, preview);
        yield* awaitSettledSuccess(h.registry, patch);
        expect(h.getPatchReads()).toBe(readsAfterReopen);

        // A real user Refresh after reopen still triggers a patch re-read.
        h.review.markDiffPreviewUserRefresh(h.registry, previewTarget);
        h.registry.refresh(preview);
        yield* awaitSettledSuccess(h.registry, preview);
        yield* awaitSettledSuccess(h.registry, patch);
        expect(h.getPatchReads()).toBe(readsAfterReopen + 1);

        remountPatch();
        remountPreview();
      }),
  );
});
