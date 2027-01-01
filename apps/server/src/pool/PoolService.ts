import {
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceConfig,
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
import {
  accountUsageWindows,
  availableAccountSelection,
  exhaustedUsageWindow,
} from "@stego-dev/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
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
const DEFAULT_PROBE_INTERVAL = Duration.minutes(5);
const FAST_PROBE_INTERVAL_MS = Duration.toMillis(Duration.minutes(1));
const MAX_PROBE_BACKOFF_MS = Duration.toMillis(Duration.minutes(30));
const PROBE_TIMEOUT = Duration.seconds(10);
const HIGH_USAGE_FRACTION_THRESHOLD = 0.8;
// A refusal that names no reset can outlast any window the account shows, as when a whole
// organization is out. An hour keeps each message from asking again and still notices the end.
const UNKNOWN_RESET_REST_MS = Duration.toMillis(Duration.hours(1));

// Model-scoped windows mirror packages/shared/src/usageLimits.ts so pool-core can evaluate them per model.
const MODEL_WINDOW_ID = /^(seven_day_|gemini-|3p-|go_)|PercentUsed$/;
const CREDIT_CAP_IDS: ReadonlySet<string> = new Set(["individual", "monthly_spend"]);
const HOME_CONFIG_KEYS = ["codexHome", "claudeConfigDir", "homeDir", "configDir"] as const;
const HOME_ENV_KEYS = ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "CURSOR_CONFIG_DIR", "HOME"] as const;

const isPoolExhausted = Schema.is(PooldClient.PoolExhausted);

/** Windows WSL UNC paths (`\\wsl$` / `\\wsl.localhost\`) can auto-boot stopped distros on probe. */
export function isWslUncPath(rawPath: string): boolean {
  return /^(?:\\\\|\/\/)wsl(?:\$|\.localhost)(?:\\|\/)/i.test(rawPath.trim());
}

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

function extractInstanceHomePath(instance: ProviderInstanceConfig | undefined): string | undefined {
  if (instance === undefined) return undefined;
  const config = instance.config;
  if (typeof config === "object" && config !== null) {
    const record = config as Record<string, unknown>;
    for (const key of HOME_CONFIG_KEYS) {
      const value = nonEmptyString(record[key]);
      if (value !== undefined) return value;
    }
    const env = record.env;
    if (typeof env === "object" && env !== null) {
      const envRecord = env as Record<string, unknown>;
      for (const key of HOME_ENV_KEYS) {
        const value = nonEmptyString(envRecord[key]);
        if (value !== undefined) return value;
      }
    }
  }
  if (instance.environment !== undefined) {
    for (const key of HOME_ENV_KEYS) {
      const match = instance.environment.find((entry) => entry.name === key);
      const value = match !== undefined ? nonEmptyString(match.value) : undefined;
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function normalizeHomeKey(driver: string, homePath: string | undefined): string {
  if (homePath === undefined) return `${driver}:default`;
  const normalized = homePath.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  const canonical =
    /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith("//")
      ? normalized.toLowerCase()
      : normalized;
  return `${driver}:${canonical}`;
}

/**
 * Plan one background probe sweep across enabled pool members:
 * - deduplicate instances sharing the same normalized home directory (`readsByHome`),
 * - skip Windows WSL UNC homes so stopped distros are never booted implicitly.
 */
export function planBackgroundProbeTargets(
  settings: Pick<ServerSettings, "providerInstances" | "providerPools">,
): ReadonlyArray<ProviderInstanceId> {
  const config = deriveDaemonConfig(settings);
  if (config.pools.length === 0) return [];
  const seenHomes = new Set<string>();
  const targets: Array<ProviderInstanceId> = [];
  for (const account of config.accounts) {
    if (!account.enabled) continue;
    const instanceId = ProviderInstanceId.make(account.id);
    const configured = Object.hasOwn(settings.providerInstances, instanceId)
      ? settings.providerInstances[instanceId]
      : undefined;
    const homePath = extractInstanceHomePath(configured);
    if (homePath !== undefined && isWslUncPath(homePath)) {
      continue;
    }
    const homeKey = normalizeHomeKey(account.provider, homePath);
    if (seenHomes.has(homeKey)) continue;
    seenHomes.add(homeKey);
    targets.push(instanceId);
  }
  return targets;
}

export function computeNextProbeDelayMs(input: {
  readonly baseIntervalMs: number;
  readonly highPressure: boolean;
  readonly cooldownSoon: boolean;
  readonly consecutiveFailures: number;
}): number {
  const base = Math.max(1, input.baseIntervalMs);
  if (input.consecutiveFailures > 0) {
    const shift = Math.min(input.consecutiveFailures, 6);
    const backedOff = base * 2 ** shift;
    return Math.min(backedOff, Math.max(base, MAX_PROBE_BACKOFF_MS));
  }
  if (input.highPressure || input.cooldownSoon) {
    return Math.min(base, FAST_PROBE_INTERVAL_MS);
  }
  return base;
}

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
      stickyThread: pool.stickyThread,
      ...(pool.exhaustionThreshold !== undefined
        ? { exhaustionThreshold: pool.exhaustionThreshold }
        : {}),
    });
  }
  return { pools, accounts: [...accountsById.values()], dropped };
};

const stableConfigKey = (config: DerivedDaemonConfig): string =>
  JSON.stringify({ pools: config.pools, accounts: config.accounts });

/** Milliseconds since epoch of an ISO timestamp, or undefined when absent or unparsable. */
const isoToMs = (iso: string | undefined): number | undefined => {
  if (iso === undefined) return undefined;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
};

/**
 * Normalize a provider's active usage windows for pool-core:
 * - account-wide windows keep `window.kind` (preserving credit-cap and reset exclusions),
 * - model-scoped windows carry `window.id` so pool-core can match them per requested model.
 */
const poolReportUsageWindows = (
  provider: ServerProvider,
  observedAtMs: number,
): ReadonlyArray<PooldClient.WindowUsageInput> => {
  const general = accountUsageWindows(provider, observedAtMs).map((window) => {
    const resetAtMs = isoToMs(window.resetsAt);
    return {
      kind: window.kind,
      usedFraction: window.usedPercent / 100,
      ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    };
  });
  const modelScoped = (provider.usageLimits?.windows ?? [])
    .filter(
      (window) =>
        MODEL_WINDOW_ID.test(window.id) &&
        !CREDIT_CAP_IDS.has(window.id) &&
        !(Date.parse(window.resetsAt ?? "") <= observedAtMs),
    )
    .map((window) => {
      const resetAtMs = isoToMs(window.resetsAt);
      return {
        kind: window.id,
        usedFraction: window.usedPercent / 100,
        ...(resetAtMs !== undefined ? { resetAtMs } : {}),
      };
    });
  return [...general, ...modelScoped];
};

/** Accounts that rest after a refusal while their usage still shows room. */
const hiddenRests = (
  snapshots: ReadonlyArray<PooldClient.PoolStateSnapshot>,
  providers: ReadonlyArray<ServerProvider>,
  nowMs: number,
): ReadonlyArray<ProviderInstanceId> =>
  providers
    .filter(({ instanceId }) =>
      snapshots.some(({ accounts }) => (accounts[instanceId]?.cooldown?.untilMs ?? 0) > nowMs),
    )
    .filter((provider) => exhaustedUsageWindow(provider, nowMs) === undefined)
    .map(({ instanceId }) => instanceId);

export interface PoolServiceOptions {
  /** Test hook: shorten the state-file debounce. Defaults to two seconds. */
  readonly persistDebounce?: Duration.Duration;
  /** Override base interval for background pool member usage probes. Defaults to 5 minutes. */
  readonly probeInterval?: Duration.Duration;
  /** Enable background usage probing for pool members. Defaults to true. */
  readonly enableBackgroundProber?: boolean;
}

export class PoolService extends Context.Service<
  PoolService,
  {
    /**
     * Pick the account a pooled thread runs on. Fails with PoolExhausted (carrying
     * nextAvailableAtMs) when every member is cooling down, or ProviderPoolError when
     * the pool is unknown, disabled, or the daemon cannot answer.
     */
    readonly resolveInstance: (input: {
      readonly poolId: ProviderPoolId;
      readonly threadId: string;
      readonly model?: string;
    }) => Effect.Effect<
      {
        readonly instanceId: ProviderInstanceId;
        readonly reason: PooldClient.SelectionReason;
      },
      PooldClient.PoolExhausted | ProviderPoolError
    >;

    /**
     * What a message can still do once `resolveInstance` found every account of its pool resting:
     * ask the one that is back first, or start on another account with room. That one is null when
     * none has room or the user keeps threads in the pool.
     */
    readonly resolveWhileResting?: (input: {
      readonly selection: ModelSelection;
      readonly projectId: ProjectId | null;
      /** What the thread ran on last. It stays there while that account has room. */
      readonly current: ModelSelection;
    }) => Effect.Effect<
      {
        readonly firstBack: ProviderInstanceId;
        readonly otherAccount: ModelSelection | null;
      } | null,
      ProviderPoolError
    >;

    /** Accounts that rest after a refusal although their usage still shows room. */
    readonly restingWithRoom?: Effect.Effect<ReadonlyArray<ProviderInstanceId>>;

    /** Acquire an active in-flight turn lease so concurrent selections spread across peers. */
    readonly acquireTurn?: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly threadId: string;
    }) => Effect.Effect<void>;

    /** Release an active in-flight turn lease once the turn finishes or aborts. */
    readonly releaseTurn?: (input: { readonly threadId: string }) => Effect.Effect<void>;

    /**
     * How full, in percent, the account was that this thread was last moved off; 100 when its
     * provider refused it. Told once, to whoever writes the move into the thread.
     */
    readonly takeLeftUsedPercent?: (input: {
      readonly threadId: string;
    }) => Effect.Effect<number | undefined>;

    /** Quota wall hit on an instance: cool it down in every pool, for an hour if no reset is known. */
    readonly reportUsageLimit: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly resetAtMs?: number;
    }) => Effect.Effect<void>;

    /** Rate-limit (rpm) hit on an instance. It never cuts the rest after a quota exhaustion short. */
    readonly reportRpmLimit: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly untilMs?: number;
    }) => Effect.Effect<void>;

    /** A turn completed on an instance; ends its error backoff and a rest of unknown length. */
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
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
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
  const leftUsedPercentRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
  // Accounts whose rest ends at a guess, because the refusal named no reset.
  const guessedRestsRef = yield* Ref.make<ReadonlySet<string>>(new Set());
  const saveRequests = yield* Queue.unbounded<void>();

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

  // The daemon forgets usage on every respawn, so each read of it brings the current numbers along.
  const reportUsage = Effect.fn("pool.PoolService.reportUsage")(
    function* (members: ReadonlySet<string>) {
      const providers = yield* providerRegistry.getProviders;
      const observedAtMs = yield* Clock.currentTimeMillis;
      for (const provider of providers) {
        if (!members.has(provider.instanceId)) continue;
        yield* client.reportUsage({
          accountId: provider.instanceId,
          windows: poolReportUsageWindows(provider, observedAtMs),
          observedAtMs,
        });
      }
    },
    Effect.catch((error) => logWarning("pool usage report failed", { detail: error.message })),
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

  const runBackgroundProbeCycle = Effect.fn("pool.PoolService.runBackgroundProbeCycle")(function* (
    baseIntervalMs: number,
  ) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    if (settings === undefined) {
      return { attempted: 0, failed: 0, highPressure: false, cooldownSoon: false };
    }
    const config = deriveDaemonConfig(settings);
    if (config.pools.length === 0) {
      return { attempted: 0, failed: 0, highPressure: false, cooldownSoon: false };
    }
    const targets = planBackgroundProbeTargets(settings);
    let attempted = 0;
    let failed = 0;
    const refreshUsageLimits = providerRegistry.refreshUsageLimits;
    if (typeof refreshUsageLimits === "function") {
      for (const instanceId of targets) {
        attempted += 1;
        const outcome = yield* Effect.suspend(() =>
          refreshUsageLimits(instanceId, { fresh: false }),
        ).pipe(Effect.timeoutOption(PROBE_TIMEOUT), Effect.exit);
        if (Exit.isFailure(outcome)) {
          if (Cause.hasInterruptsOnly(outcome.cause)) {
            return yield* Effect.interrupt;
          }
          failed += 1;
          yield* logWarning("pool background usage probe failed", {
            instanceId,
            detail: Cause.pretty(outcome.cause),
          });
        } else if (Option.isNone(outcome.value)) {
          failed += 1;
          yield* logWarning("pool background usage probe timed out", {
            instanceId,
            timeoutMs: Duration.toMillis(PROBE_TIMEOUT),
          });
        }
      }
    }

    const enabledMemberIds = new Set(
      config.accounts.filter((account) => account.enabled).map((account) => account.id),
    );
    const configured = yield* Ref.get(configuredRef);
    if (configured && enabledMemberIds.size > 0) {
      yield* reportUsage(enabledMemberIds);
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const providers = yield* providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => []));
    const highPressure = providers.some(
      (provider) =>
        enabledMemberIds.has(provider.instanceId) &&
        poolReportUsageWindows(provider, nowMs).some(
          (window) => (window.usedFraction ?? 0) >= HIGH_USAGE_FRACTION_THRESHOLD,
        ),
    );

    let cooldownSoon = false;
    if (configured) {
      const snapshots = yield* client.snapshotAll().pipe(Effect.orElseSucceed(() => []));
      const soonHorizonMs = Math.max(baseIntervalMs, FAST_PROBE_INTERVAL_MS * 2);
      cooldownSoon = snapshots.some((snapshot) =>
        Object.values(snapshot.accounts).some(
          (view) =>
            view.cooldown !== null &&
            view.cooldown.untilMs > nowMs &&
            view.cooldown.untilMs - nowMs <= soonHorizonMs,
        ),
      );
    }

    return { attempted, failed, highPressure, cooldownSoon };
  });

  const baseProbeIntervalMs = Math.max(
    1,
    Duration.toMillis(options.probeInterval ?? DEFAULT_PROBE_INTERVAL),
  );
  const backgroundProberWorker = Effect.gen(function* () {
    let nextDelayMs = baseProbeIntervalMs;
    let consecutiveFailures = 0;
    for (;;) {
      yield* Effect.sleep(Duration.millis(nextDelayMs));
      const cycle = yield* runBackgroundProbeCycle(baseProbeIntervalMs);
      if (cycle.attempted > 0 && cycle.failed === cycle.attempted) {
        consecutiveFailures += 1;
      } else {
        consecutiveFailures = 0;
      }
      nextDelayMs = computeNextProbeDelayMs({
        baseIntervalMs: baseProbeIntervalMs,
        highPressure: cycle.highPressure,
        cooldownSoon: cycle.cooldownSoon,
        consecutiveFailures,
      });
    }
  });

  const workers: Array<Effect.Effect<void, never>> = [
    configSyncWorker.pipe(
      Effect.catchCause((cause) =>
        Effect.logError("pool config sync worker died", { detail: cause.toString() }),
      ),
    ),
    persistenceWorker.pipe(
      Effect.catchCause((cause) =>
        Effect.logError("pool persistence worker died", { detail: cause.toString() }),
      ),
    ),
  ];
  if (options.enableBackgroundProber !== false) {
    workers.push(
      backgroundProberWorker.pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
          return Effect.logError("pool background prober worker died", {
            detail: Cause.pretty(cause),
          });
        }),
      ),
    );
  }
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
    const guessed = input.kind === "quota" && input.untilMs === undefined;
    yield* Ref.update(guessedRestsRef, (rests) => {
      const next = new Set(rests);
      if (guessed) next.add(input.instanceId);
      else next.delete(input.instanceId);
      return next;
    });
    const untilMs = guessed
      ? (yield* Clock.currentTimeMillis) + UNKNOWN_RESET_REST_MS
      : input.untilMs;
    yield* client.reportRateLimited(input.instanceId, input.kind, untilMs).pipe(
      Effect.andThen(requestSave),
      Effect.catch((error) =>
        logWarning("pool rate-limit report failed", { detail: error.message }),
      ),
    );
  });

  const resolveInstance = Effect.fn("pool.PoolService.resolveInstance")(function* (input: {
    readonly poolId: ProviderPoolId;
    readonly threadId: string;
    readonly model?: string;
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
    yield* reportUsage(new Set(pool.memberInstanceIds));
    const selection = yield* client
      .select(input.poolId, input.threadId, input.model)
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
    const { leftUsedFraction } = selection;
    if (leftUsedFraction !== undefined) {
      yield* Ref.update(leftUsedPercentRef, (left) =>
        new Map(left).set(input.threadId, Math.min(100, Math.round(leftUsedFraction * 100))),
      );
    }
    return {
      instanceId: ProviderInstanceId.make(selection.accountId),
      reason: selection.reason,
    };
  });

  const resolveWhileResting = Effect.fn("pool.PoolService.resolveWhileResting")(function* (input: {
    readonly selection: ModelSelection;
    readonly projectId: ProjectId | null;
    readonly current: ModelSelection;
  }) {
    const { poolId } = input.selection;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        (error) => new ProviderPoolError({ detail: `read settings: ${String(error)}` }),
      ),
    );
    const snapshots = yield* client.snapshotAll().pipe(Effect.mapError(toPoolError("snapshotAll")));
    const members = Object.values(
      snapshots.find(({ pool }) => pool.id === poolId)?.accounts ?? {},
    ).filter(({ account }) => account.enabled);
    const first = members.toSorted(
      (a, b) => (a.cooldown?.untilMs ?? 0) - (b.cooldown?.untilMs ?? 0),
    )[0];
    if (poolId === undefined || first === undefined) return null;
    const firstBack = ProviderInstanceId.make(first.account.id);
    if (
      !settings.fallbackToAvailableAccounts ||
      settings.providerPools[poolId]?.autoFailover !== true ||
      // A failover chain is the user's own full list of where its threads go.
      Object.values(settings.providerFailoverChains).some(
        (chain) => chain.enabled && chain.hops[0]?.poolId === poolId,
      )
    ) {
      return { firstBack, otherAccount: null };
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const providers = yield* providerRegistry.getProviders;
    return {
      firstBack,
      otherAccount: availableAccountSelection({
        providers,
        now: nowMs,
        settings,
        projectId: input.projectId,
        selection: { ...input.selection, instanceId: firstBack },
        fallbackSelection: settings.fallbackModelSelection,
        triedInstances: [
          ...members.map(({ account }) => ProviderInstanceId.make(account.id)),
          ...hiddenRests(snapshots, providers, nowMs),
        ],
        stayOn: input.current.instanceId,
      }),
    };
  });

  const restingWithRoom = Effect.gen(function* () {
    if (!(yield* Ref.get(configuredRef))) return [];
    const snapshots = yield* client.snapshotAll();
    return hiddenRests(
      snapshots,
      yield* providerRegistry.getProviders,
      yield* Clock.currentTimeMillis,
    );
  }).pipe(
    Effect.catch((error) =>
      logWarning("pool rests unreadable", { detail: error.message }).pipe(Effect.as([])),
    ),
  );

  const takeLeftUsedPercent = (input: { readonly threadId: string }) =>
    Ref.modify(leftUsedPercentRef, (left) => {
      const rest = new Map(left);
      rest.delete(input.threadId);
      return [left.get(input.threadId), rest] as const;
    });

  const acquireTurn = Effect.fn("pool.PoolService.acquireTurn")(function* (input: {
    readonly instanceId: ProviderInstanceId;
    readonly threadId: string;
  }) {
    if (!(yield* isPoolMember(input.instanceId))) return;
    yield* client
      .acquireTurn(input.instanceId, input.threadId)
      .pipe(
        Effect.catch((error) => logWarning("pool acquireTurn failed", { detail: error.message })),
      );
  });

  const releaseTurn = Effect.fn("pool.PoolService.releaseTurn")(function* (input: {
    readonly threadId: string;
  }) {
    const configured = yield* Ref.get(configuredRef);
    if (!configured) return;
    yield* client
      .releaseTurn(input.threadId)
      .pipe(
        Effect.catch((error) => logWarning("pool releaseTurn failed", { detail: error.message })),
      );
  });

  const listPoolStates: PoolService["Service"]["listPoolStates"] = Effect.gen(function* () {
    const configured = yield* Ref.get(configuredRef);
    if (!configured) return { pools: [] };
    yield* reportUsage(yield* Ref.get(poolMembersRef));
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
          ...(view.inFlight !== undefined ? { inFlight: view.inFlight } : {}),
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
    if (!(yield* isPoolMember(input.instanceId))) return;
    // Whoever reports after the turn itself may know less about the limit than the turn did.
    const nowMs = yield* Clock.currentTimeMillis;
    const snapshots = yield* client.snapshotAll().pipe(Effect.orElseSucceed(() => []));
    const resting = snapshots
      .map(({ accounts }) => accounts[input.instanceId]?.cooldown)
      .find((cooldown) => cooldown?.kind === "quota" && cooldown.untilMs > nowMs);
    if (resting && resting.untilMs > (input.untilMs ?? nowMs)) return;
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
    // An answer proves the end of a rest whose length was a guess; the engine keeps it otherwise.
    const ended = yield* Ref.modify(guessedRestsRef, (rests) => [
      rests.has(input.instanceId),
      new Set([...rests].filter((id) => id !== input.instanceId)),
    ]);
    yield* (
      ended
        ? client.reportRateLimited(input.instanceId, "quota", yield* Clock.currentTimeMillis)
        : client.reportSuccess(input.instanceId)
    ).pipe(
      Effect.andThen(requestSave),
      Effect.catch((error) => logWarning("pool success report failed", { detail: error.message })),
    );
  });

  const releaseAffinity = Effect.fn("pool.PoolService.releaseAffinity")(function* (input: {
    readonly threadId: string;
  }) {
    yield* takeLeftUsedPercent(input);
    yield* client.releaseAffinity(input.threadId).pipe(
      Effect.andThen(requestSave),
      Effect.catch((error) =>
        logWarning("pool affinity release failed", { detail: error.message }),
      ),
    );
  });

  return PoolService.of({
    resolveInstance,
    resolveWhileResting,
    restingWithRoom,
    acquireTurn,
    releaseTurn,
    takeLeftUsedPercent,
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
    acquireTurn: Effect.fn("pool.PoolService.test.acquireTurn")(() => Effect.void),
    releaseTurn: Effect.fn("pool.PoolService.test.releaseTurn")(() => Effect.void),
    reportUsageLimit: Effect.fn("pool.PoolService.test.reportUsageLimit")(() => Effect.void),
    reportRpmLimit: Effect.fn("pool.PoolService.test.reportRpmLimit")(() => Effect.void),
    reportSuccess: Effect.fn("pool.PoolService.test.reportSuccess")(() => Effect.void),
    releaseAffinity: Effect.fn("pool.PoolService.test.releaseAffinity")(() => Effect.void),
    listPoolStates: Effect.succeed({ pools: [] }),
  }),
);
