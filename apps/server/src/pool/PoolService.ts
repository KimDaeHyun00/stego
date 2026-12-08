import {
  ProviderInstanceId,
  ProviderPoolError,
  ProviderPoolId,
  type ProviderPoolState,
  type ServerProvider,
  type ServerSettings,
  isUnconfiguredDefaultInstanceEnabled,
  resolveProviderInstanceEnabled,
} from "@stego-dev/contracts";
import { writeFileStringAtomically } from "@stego-dev/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PooldBinary from "./PooldBinary.ts";
import * as PooldClient from "./PooldClient.ts";

export const POOL_STATE_FILE_NAME = "pool-state-v1.json";

const PERSIST_DEBOUNCE = Duration.seconds(2);

const isPoolExhausted = Schema.is(PooldClient.PoolExhausted);

// The file is a rehydration seed, not a ledger: a corrupt or missing one only
// costs cooldown memory, so reads stay forgiving and writes stay atomic.
const PersistedPoolState = Schema.Struct({
  version: Schema.Literal(1),
  exportedAtMs: Schema.Number,
  cooldowns: Schema.Array(PooldClient.CooldownEntry),
  affinity: Schema.Array(PooldClient.AffinityEntry),
});
type PersistedPoolState = typeof PersistedPoolState.Type;

const decodePersistedPoolState = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PersistedPoolState),
);
const encodePersistedPoolState = Schema.encodeSync(Schema.fromJsonString(PersistedPoolState));

export interface DerivedDaemonConfig {
  readonly pools: ReadonlyArray<PooldClient.PoolInput>;
  readonly accounts: ReadonlyArray<PooldClient.PoolAccountInput>;
  /** Human-readable reasons a configured member did not survive validation. */
  readonly dropped: ReadonlyArray<string>;
}

/**
 * Settings are the only config document; the daemon holds no member validation
 * of its own. A member survives when it is a configured instance of the pool's
 * driver, or the pool driver's own default instance id (which exists even with
 * no settings entry). Anything else would route nowhere, so it drops out here
 */
export const deriveDaemonConfig = (
  settings: Pick<ServerSettings, "providerInstances" | "providerPools">,
): DerivedDaemonConfig => {
  const accountsById = new Map<string, PooldClient.PoolAccountInput>();
  const pools: Array<PooldClient.PoolInput> = [];
  const dropped: Array<string> = [];
  for (const [poolId, pool] of Object.entries(settings.providerPools)) {
    if (!pool.enabled) continue;
    const memberIds: Array<string> = [];
    pool.memberInstanceIds.forEach((instanceId, index) => {
      const configured = Object.hasOwn(settings.providerInstances, instanceId)
        ? settings.providerInstances[instanceId]
        : undefined;
      if (configured !== undefined && configured.driver !== pool.driver) {
        dropped.push(
          `pool '${poolId}' drops member '${instanceId}': driver '${configured.driver}' is not '${pool.driver}'`,
        );
        return;
      }
      if (configured === undefined && (instanceId as string) !== (pool.driver as string)) {
        dropped.push(`pool '${poolId}' drops member '${instanceId}': no such provider instance`);
        return;
      }
      memberIds.push(instanceId);
      if (accountsById.has(instanceId)) return;
      const enabled =
        configured !== undefined
          ? resolveProviderInstanceEnabled(configured)
          : isUnconfiguredDefaultInstanceEnabled(instanceId);
      accountsById.set(instanceId, {
        id: instanceId,
        provider: pool.driver,
        label: configured?.displayName ?? null,
        enabled,
        priority: index,
      });
    });
    pools.push({
      id: poolId,
      provider: pool.driver,
      accounts: memberIds,
      policy: pool.strategy,
      ...(pool.exhaustionThreshold !== undefined
        ? { exhaustionThreshold: pool.exhaustionThreshold }
        : {}),
    });
  }
  return { pools, accounts: [...accountsById.values()], dropped };
};

const stableConfigKey = (config: DerivedDaemonConfig): string =>
  JSON.stringify({ pools: config.pools, accounts: config.accounts });

const usageWindowsKey = (
  windows: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly usedPercent: number;
    readonly resetsAt?: string | undefined;
  }>,
): string =>
  JSON.stringify(
    windows.map((window) => [window.id, window.kind, window.usedPercent, window.resetsAt ?? null]),
  );

/** Milliseconds since epoch of an ISO timestamp, or undefined when absent or unparsable. */
const isoToMs = (iso: string | undefined): number | undefined => {
  if (iso === undefined) return undefined;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
};

export interface PoolServiceOptions {
  /** Test hook: shorten the state-file debounce. Defaults to two seconds. */
  readonly persistDebounce?: Duration.Duration;
}

export class PoolService extends Context.Service<
  PoolService,
  {
    /**
     * Pick the account a pooled thread runs on. Fails with PoolExhausted (carrying
     * nextAvailableAtMs) when every member is saturated, or ProviderPoolError when
     * the pool is unknown, disabled, or the daemon cannot answer.
     */
    readonly resolveInstance: (input: {
      readonly poolId: ProviderPoolId;
      readonly threadId: string;
    }) => Effect.Effect<
      {
        readonly instanceId: ProviderInstanceId;
        readonly reason: PooldClient.SelectionReason;
      },
      PooldClient.PoolExhausted | ProviderPoolError
    >;

    /** Quota wall hit on an instance: cool it down in every pool that holds it. */
    readonly reportUsageLimit: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly resetAtMs?: number;
    }) => Effect.Effect<void>;

    /** Rate-limit (rpm) hit on an instance, distinct from a quota exhaustion. */
    readonly reportRpmLimit: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly untilMs?: number;
    }) => Effect.Effect<void>;

    /** A turn completed on an instance; clears its error backoff in holding pools. */
    readonly reportSuccess: (input: {
      readonly instanceId: ProviderInstanceId;
    }) => Effect.Effect<void>;

    /** Drop a thread's sticky affinity, e.g. when the user picks an account by hand. */
    readonly releaseAffinity: (input: { readonly threadId: string }) => Effect.Effect<void>;

    /** Live runtime view for settings UI and pickers; empty while no daemon is configured. */
    readonly listPoolStates: Effect.Effect<
      { readonly pools: ReadonlyArray<ProviderPoolState> },
      ProviderPoolError
    >;
  }
>()("stego/pool/PoolService") {}

const readPersistedState = Effect.fn("pool.PoolService.readPersistedState")(function* (
  fs: FileSystem.FileSystem,
  filePath: string,
) {
  const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => undefined));
  if (raw === undefined) return undefined;
  return yield* decodePersistedPoolState(raw).pipe(Effect.orElseSucceed(() => undefined));
});

/**
 * The daemon forgets everything on respawn, so every fresh process first hears
 * the current pools/accounts from settings and then the persisted cooldown and
 * affinity memory. Configure ordering matters: restore references account ids.
 * A state-file problem must never cost the fresh daemon, so reads stay forgiving.
 */
const rehydrateDaemon = Effect.fn("pool.PoolService.rehydrateDaemon")(function* (input: {
  readonly poold: PooldClient.PooldCommandSurface;
  readonly serverSettings: ServerSettingsModule.ServerSettingsService["Service"];
  readonly stateFilePath: string;
  readonly fileSystem: FileSystem.FileSystem;
}) {
  const settings = yield* input.serverSettings.getSettings.pipe(
    Effect.mapError(
      (error) =>
        new PooldClient.PooldDaemonError({
          operation: "rehydrate",
          daemonMessage: `settings unavailable: ${String(error)}`,
        }),
    ),
  );
  const config = deriveDaemonConfig(settings);
  if (config.pools.length > 0) {
    yield* input.poold.configure(config.pools, config.accounts);
  }
  const persisted = yield* readPersistedState(input.fileSystem, input.stateFilePath);
  if (persisted === undefined) return;
  const nowMs = yield* Clock.currentTimeMillis;
  yield* input.poold.restoreState({
    cooldowns: persisted.cooldowns.filter((cooldown) => cooldown.untilMs > nowMs),
    affinity: persisted.affinity,
  });
});

const make = Effect.fn("pool.PoolService.make")(function* (options: PoolServiceOptions) {
  const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
  // Usage feeding sharpens selection but pools route without it, so the registry
  // stays optional: minimal embeddings (CLI-side servers, test harnesses) need no provider graph.
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const ownerScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
    Scope.close(scope, Exit.void),
  );

  const stateFilePath = path.join(serverConfig.stateDir, POOL_STATE_FILE_NAME);
  const debounce = options.persistDebounce ?? PERSIST_DEBOUNCE;

  // The client is built inside the service so its rehydrate hook can close over
  // the settings and file system already in hand; no layer gymnastics can offer that.
  const client = yield* PooldClient.make({
    rehydrate: (poold) =>
      rehydrateDaemon({
        poold,
        serverSettings,
        stateFilePath,
        fileSystem,
      }),
  }).pipe(Effect.provide(PooldBinary.layer));

  // Mutation traffic marks the daemon's memory worth persisting; without any,
  // exportState would only boot a daemon to read empty state back out of it.
  const dirtyRef = yield* Ref.make(false);
  const configuredRef = yield* Ref.make(false);
  const poolMembersRef = yield* Ref.make<ReadonlySet<string>>(new Set());
  const saveRequests = yield* Queue.unbounded<void>();
  // Per-instance last-forwarded usage keys, so re-probes of unchanged windows
  // do not push identical snapshots into the daemon on every registry refresh.
  const usageKeys = new Map<string, string>();

  const requestSave = Ref.set(dirtyRef, true).pipe(
    Effect.andThen(Queue.offer(saveRequests, undefined)),
    Effect.asVoid,
  );

  const logWarning = (message: string, extra?: Record<string, unknown>) =>
    Effect.asVoid(Effect.logWarning(message, extra));

  const toPoolError = (operation: string) => (error: PooldClient.PooldClientError) =>
    new ProviderPoolError({ detail: `${operation}: ${error.message}` });

  const applyConfig = Effect.fn("pool.PoolService.applyConfig")(function* (
    config: DerivedDaemonConfig,
  ) {
    if (config.pools.length === 0) {
      const wasConfigured = yield* Ref.get(configuredRef);
      if (!wasConfigured) return;
      // The last pool is gone: keep no idle daemon around. Memory worth keeping
      // is already on disk through the debounced writer.
      yield* Ref.set(configuredRef, false);
      yield* Ref.set(poolMembersRef, new Set());
      yield* client.stop;
      return;
    }
    yield* client.configure(config.pools, config.accounts);
    yield* Ref.set(configuredRef, true);
    yield* Ref.set(poolMembersRef, new Set(config.accounts.map((account) => account.id)));
  });

  const settingsStream = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading so a write landing in between still arrives.
      const changes = yield* serverSettings.subscribeChanges;
      const current = yield* serverSettings.getSettings;
      return Stream.concat(Stream.succeed(current), changes);
    }),
  );

  const configSyncWorker = settingsStream.pipe(
    Stream.map((settings) => deriveDaemonConfig(settings)),
    Stream.changesWith((left, right) => stableConfigKey(left) === stableConfigKey(right)),
    Stream.runForEach((config) =>
      Effect.forEach(config.dropped, (message) => logWarning(message), { discard: true }).pipe(
        Effect.andThen(
          applyConfig(config).pipe(
            Effect.catch((error) =>
              logWarning("pool config sync failed; retrying on the next settings change", {
                detail: String(error),
              }),
            ),
          ),
        ),
      ),
    ),
  );

  const usageKeyUnchanged = (accountId: string, key: string) =>
    Effect.sync(() => {
      if (usageKeys.get(accountId) === key) return true;
      usageKeys.set(accountId, key);
      return false;
    });

  const reportUsageSnapshot = Effect.fn("pool.PoolService.reportUsageSnapshot")(function* (entry: {
    readonly accountId: string;
    readonly key: string;
    readonly snapshot: PooldClient.UsageSnapshotInput;
  }) {
    if (yield* usageKeyUnchanged(entry.accountId, entry.key)) return;
    yield* client.reportUsage(entry.snapshot).pipe(
      Effect.andThen(requestSave),
      Effect.catch((error) => logWarning("pool usage report failed", { detail: error.message })),
    );
  });

  const providerStream: Stream.Stream<ReadonlyArray<ServerProvider>> = Option.isSome(
    providerRegistry,
  )
    ? providerRegistry.value.streamChanges
    : Stream.empty;
  const usageWorker = providerStream.pipe(
    Stream.mapEffect((providers) =>
      Effect.gen(function* () {
        const members = yield* Ref.get(poolMembersRef);
        if (members.size === 0) return [];
        const observedAtMs = yield* Clock.currentTimeMillis;
        const snapshots: Array<{
          accountId: string;
          key: string;
          snapshot: PooldClient.UsageSnapshotInput;
        }> = [];
        for (const provider of providers) {
          if (!members.has(provider.instanceId)) continue;
          const windows = provider.usageLimits?.windows;
          if (windows === undefined || windows.length === 0) continue;
          snapshots.push({
            accountId: provider.instanceId,
            key: usageWindowsKey(windows),
            snapshot: {
              accountId: provider.instanceId,
              // The window's own kind label (session/weekly/monthly/other) is the most
              // faithful label the daemon can carry; engine math does not key on it.
              windows: windows.map((window) => {
                const resetAtMs = isoToMs(window.resetsAt);
                return {
                  kind: window.kind,
                  usedFraction: window.usedPercent / 100,
                  ...(resetAtMs !== undefined ? { resetAtMs } : {}),
                };
              }),
              observedAtMs,
            },
          });
        }
        return snapshots;
      }),
    ),
    Stream.runForEach((snapshots) =>
      Effect.forEach(snapshots, (entry) => reportUsageSnapshot(entry), { discard: true }),
    ),
  );

  const writeCacheFile = (contents: string) =>
    writeFileStringAtomically({ filePath: stateFilePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const writePersistedState = Effect.gen(function* () {
    const isDirty = yield* Ref.get(dirtyRef);
    if (!isDirty) return;
    const exported = yield* client.exportState().pipe(
      Effect.map((value) => value as PooldClient.ExportedState | undefined),
      Effect.catch((error) =>
        logWarning("pool state export failed; skipping this persist cycle", {
          detail: error.message,
        }).pipe(Effect.as(undefined)),
      ),
    );
    if (exported === undefined) return;
    const exportedAtMs = yield* Clock.currentTimeMillis;
    const contents = encodePersistedPoolState({
      version: 1 as const,
      exportedAtMs,
      cooldowns: exported.cooldowns,
      affinity: exported.affinity,
    });
    yield* writeCacheFile(contents).pipe(
      Effect.catch((error) => logWarning("pool state persist failed", { detail: String(error) })),
    );
    yield* Ref.set(dirtyRef, false);
  });

  const persistenceWorker = Stream.fromQueue(saveRequests).pipe(
    Stream.debounce(debounce),
    Stream.runForEach(() => writePersistedState),
  );

  const workers: ReadonlyArray<Effect.Effect<void, never>> = [
    configSyncWorker.pipe(
      Effect.catchCause((cause) =>
        Effect.logError("pool config sync worker died", { detail: cause.toString() }),
      ),
    ),
    usageWorker.pipe(
      Effect.catchCause((cause) =>
        Effect.logError("pool usage feed worker died", { detail: cause.toString() }),
      ),
    ),
    persistenceWorker.pipe(
      Effect.catchCause((cause) =>
        Effect.logError("pool persistence worker died", { detail: cause.toString() }),
      ),
    ),
  ];
  for (const worker of workers) {
    yield* worker.pipe(Effect.forkIn(ownerScope));
  }

  // Flush on shutdown while the daemon client (finalized after this service) still runs.
  yield* Effect.addFinalizer(() => writePersistedState.pipe(Effect.ignore));

  const isPoolMember = (instanceId: ProviderInstanceId) =>
    Effect.map(Ref.get(poolMembersRef), (members) => members.has(instanceId));

  const reportRateLimited = Effect.fn("pool.PoolService.reportRateLimited")(function* (input: {
    readonly instanceId: ProviderInstanceId;
    readonly kind: "quota" | "rpm";
    readonly untilMs?: number;
  }) {
    if (!(yield* isPoolMember(input.instanceId))) return;
    yield* client.reportRateLimited(input.instanceId, input.kind, input.untilMs).pipe(
      Effect.andThen(requestSave),
      Effect.catch((error) =>
        logWarning("pool rate-limit report failed", { detail: error.message }),
      ),
    );
  });

  const resolveInstance = Effect.fn("pool.PoolService.resolveInstance")(function* (input: {
    readonly poolId: ProviderPoolId;
    readonly threadId: string;
  }) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        (error) => new ProviderPoolError({ detail: `read settings: ${String(error)}` }),
      ),
    );
    const pool = settings.providerPools[input.poolId];
    if (pool === undefined || !pool.enabled) {
      return yield* new ProviderPoolError({
        detail: `pool '${input.poolId}' is unknown or disabled`,
      });
    }
    const selection = yield* client
      .select(input.poolId, input.threadId)
      .pipe(
        Effect.mapError((error) => (isPoolExhausted(error) ? error : toPoolError("select")(error))),
      );
    // A successful select means the daemon is configured (rehydrate did it on
    // spawn, the sync worker keeps it current), so the read model may open up.
    yield* Ref.set(configuredRef, true);
    yield* Ref.set(
      poolMembersRef,
      new Set(deriveDaemonConfig(settings).accounts.map((account) => account.id)),
    );
    yield* requestSave;
    return {
      instanceId: ProviderInstanceId.make(selection.accountId),
      reason: selection.reason,
    };
  });

  const listPoolStates: PoolService["Service"]["listPoolStates"] = Effect.gen(function* () {
    const configured = yield* Ref.get(configuredRef);
    if (!configured) return { pools: [] };
    const snapshots = yield* client.snapshotAll().pipe(Effect.mapError(toPoolError("snapshotAll")));
    return {
      pools: snapshots.map((snapshot): ProviderPoolState => {
        const members = Object.values(snapshot.accounts).map((view) => ({
          instanceId: ProviderInstanceId.make(view.account.id),
          eligible: view.eligible,
          effectiveUsedFraction: view.effectiveUsedFraction,
          windows: (view.usage?.windows ?? []).map((window) => ({
            kind: window.kind,
            usedFraction: window.usedFraction,
            ...(window.resetAtMs !== null ? { resetAtMs: window.resetAtMs } : {}),
          })),
          ...(view.cooldown !== null
            ? {
                cooldown: {
                  kind: view.cooldown.kind,
                  untilMs: view.cooldown.untilMs,
                  errorCount: view.cooldown.errorCount,
                },
              }
            : {}),
        }));
        // Earliest moment any saturated member comes back, when none is available now.
        const anyEligible = members.some((member) => member.eligible);
        const nextCandidates = anyEligible
          ? []
          : members.flatMap((member) => {
              if (member.eligible) return [];
              const times: Array<number> = [];
              if (member.cooldown !== undefined) times.push(member.cooldown.untilMs);
              for (const window of member.windows) {
                if (window.resetAtMs !== undefined) times.push(window.resetAtMs);
              }
              return times.length === 0 ? [] : [Math.min(...times)];
            });
        return {
          poolId: ProviderPoolId.make(snapshot.pool.id),
          members,
          ...(nextCandidates.length > 0 ? { nextAvailableAtMs: Math.min(...nextCandidates) } : {}),
        };
      }),
    };
  });

  const reportUsageLimit = Effect.fn("pool.PoolService.reportUsageLimit")(function* (input: {
    readonly instanceId: ProviderInstanceId;
    readonly resetAtMs?: number;
  }) {
    yield* reportRateLimited({
      instanceId: input.instanceId,
      kind: "quota",
      ...(input.resetAtMs !== undefined ? { untilMs: input.resetAtMs } : {}),
    });
  });

  const reportRpmLimit = Effect.fn("pool.PoolService.reportRpmLimit")(function* (input: {
    readonly instanceId: ProviderInstanceId;
    readonly untilMs?: number;
  }) {
    yield* reportRateLimited({
      instanceId: input.instanceId,
      kind: "rpm",
      ...(input.untilMs !== undefined ? { untilMs: input.untilMs } : {}),
    });
  });

  const reportSuccess = Effect.fn("pool.PoolService.reportSuccess")(function* (input: {
    readonly instanceId: ProviderInstanceId;
  }) {
    if (!(yield* isPoolMember(input.instanceId))) return;
    yield* client.reportSuccess(input.instanceId).pipe(
      Effect.andThen(requestSave),
      Effect.catch((error) => logWarning("pool success report failed", { detail: error.message })),
    );
  });

  const releaseAffinity = Effect.fn("pool.PoolService.releaseAffinity")(function* (input: {
    readonly threadId: string;
  }) {
    yield* client.releaseAffinity(input.threadId).pipe(
      Effect.andThen(requestSave),
      Effect.catch((error) =>
        logWarning("pool affinity release failed", { detail: error.message }),
      ),
    );
  });

  return PoolService.of({
    resolveInstance,
    reportUsageLimit,
    reportRpmLimit,
    reportSuccess,
    releaseAffinity,
    listPoolStates,
  });
});

export const layer = (options: PoolServiceOptions = {}) => Layer.effect(PoolService, make(options));

/** Inert pools for harnesses that mount the websocket layer without a daemon. */
export const layerTest = Layer.succeed(
  PoolService,
  PoolService.of({
    resolveInstance: (input) =>
      new ProviderPoolError({ detail: `pool '${input.poolId}' is unknown or disabled` }),
    reportUsageLimit: Effect.fn("pool.PoolService.test.reportUsageLimit")(() => Effect.void),
    reportRpmLimit: Effect.fn("pool.PoolService.test.reportRpmLimit")(() => Effect.void),
    reportSuccess: Effect.fn("pool.PoolService.test.reportSuccess")(() => Effect.void),
    releaseAffinity: Effect.fn("pool.PoolService.test.releaseAffinity")(() => Effect.void),
    listPoolStates: Effect.succeed({ pools: [] }),
  }),
);
