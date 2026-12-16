// @effect-diagnostics-next-line nodeBuiltinImport:off -- A synchronous digest inside the pure usage summary builder.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- bigint stat for the dev:ino file identity effect FileSystem does not expose.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- broken symlink fallback must preserve junction targets even when their destination is missing.
import * as NodePath from "node:path";
import {
  defaultInstanceIdForDriver,
  providerInstanceConfigEnabledFlag,
  type ProviderInstanceConfig,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type UsageAccessRequest,
  USAGE_CONTRACT_VERSION,
  type ServerSettings as ServerSettingsValue,
  type UsageProviderKind,
  type UsageSource,
  type UsagePricing,
  UsageSummary,
  type UsageSummaryInput,
  UsageReadError,
} from "@stego-dev/contracts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import { writeFileStringAtomically } from "@stego-dev/shared/atomicWrite";
import { formatMalformedUsageWarning } from "@stego-dev/shared/usageFormat";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as PooldClient from "../pool/PooldClient.ts";
import { BUILT_IN_USAGE_DRIVERS, type BuiltInUsageReadersEnv } from "../provider/builtInDrivers.ts";
import type { ProviderDriver } from "@stego-dev/provider-core/server/driver";
import { mergeProviderInstanceEnvironment } from "@stego-dev/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@stego-dev/provider-core/server/pathExpansion";
import type {
  ProviderUsageInstance,
  TranscriptUsageFormat,
  UsageRecord,
} from "@stego-dev/provider-core/server/usage";
import { grokUsageFormat } from "./grokTranscriptUsage.ts";
import {
  canonicalModelFilter,
  makeUsageDayFormatter,
  preAggregateFileRecords,
  resolveModelAliases,
  usageTimestampFilter,
  UsageAggregator,
  type PreAggregatedFileRollup,
} from "./usageAggregation.ts";
import {
  createOverrideRateTable,
  isUnlistedModel,
  parseRateTable,
  type RateTable,
} from "./usagePricing.ts";
import { piLaunchSessionDir } from "@stego-dev/provider-pi/server/usage";
import {
  DESKTOP_HOST_SCOPE_ENV,
  hashCacheDiscriminator,
  listTranscriptFiles,
  readDirectoryVolumeId,
  readPhysicalSourceId,
  readTranscriptRecords,
  type TranscriptFile,
  type TranscriptParsePosition,
} from "./usageTranscriptReader.ts";
import {
  decodeScanCache,
  dedupeWithinFile,
  LEGACY_SCAN_CACHE_FILE_NAMES,
  makeScanCacheWriter,
  SCAN_CACHE_FILE_NAME,
  type CachedFile,
  type ScanCache,
} from "./usageScanCache.ts";
import { readUsageSqliteCache, USAGE_SQLITE_CACHE_FILE_NAME } from "./usageSqliteCache.ts";

const LITELLM_RATES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const LITELLM_RATES_API_URL =
  "https://api.github.com/repos/BerriAI/litellm/contents/model_prices_and_context_window.json?ref=main";

const RATES_TTL_MS = 24 * 60 * 60 * 1000;

const RATES_REFRESH_FLOOR_MS = 60 * 1000;

// mtime slack includes writes just before local midnight on the window's first day.
const MTIME_SLACK_MS = 36 * 60 * 60 * 1000;
const MAX_HOURLY_WINDOW_MS = 24 * 60 * 60 * 1000;

const STALE_TEMP_DIRECTORY_MS = 60 * 60 * 1000;

const TRANSCRIPT_READ_CONCURRENCY = 4;
const TRANSCRIPT_DIR_CONCURRENCY = 4;
// Daemon scan chunking bounds the single-line NDJSON responses a batch produces
// (full records run at roughly a fifth of input bytes on the wire) and the heap
// spike of JSON.parse materializing them. Two batches in flight overlap the
// daemon's scan of one chunk with Node's parse of the previous chunk's response.
const DAEMON_SCAN_CHUNK_BYTES = 64 * 1024 * 1024;
const DAEMON_SCAN_CHUNK_FILES = 512;
const DAEMON_SCAN_BATCH_CONCURRENCY = 2;
const DAEMON_SCAN_PROVIDERS: ReadonlySet<UsageProviderKind> = new Set(["claude", "codex"]);
const PERSIST_DEBOUNCE_MS = 2_000;
const SUMMARY_CACHE_CAPACITY = 16;
const PERSISTED_SUMMARY_LIMIT = 6;
const SUMMARY_DISK_CACHE_FILE_NAME = "usage-summary-cache-v1.json";
const SUMMARY_DISK_CACHE_FILE_NAME_V2 = "usage-summary-cache-v2.json";
const FILE_ROLLUP_CONTEXT_LIMIT = 2;

const stringifyJson = (value: unknown) => JSON.stringify(value);

const transcriptReaders = BUILT_IN_USAGE_DRIVERS.flatMap((driver) =>
  driver.usage?.kind === "transcripts" ? [{ driver, reader: driver.usage }] : [],
);

const scanReaders = BUILT_IN_USAGE_DRIVERS.flatMap((driver) =>
  driver.usage?.kind === "scan" ? [{ driver, reader: driver.usage }] : [],
);

const providerRateModels = new Map(
  BUILT_IN_USAGE_DRIVERS.flatMap(({ usage }) =>
    usage?.rateModel === undefined ? [] : [[usage.provider, usage.rateModel] as const],
  ),
);

const transcriptFormats = new Map(
  transcriptReaders.map(({ reader }) => [reader.provider, reader.format] as const),
);
transcriptFormats.set("grok", grokUsageFormat);

interface TranscriptSource {
  readonly provider: UsageProviderKind;
  readonly format: TranscriptUsageFormat<unknown>;
  readonly dir: string;
  readonly volumeId: string;
  readonly physicalSourceId?: string;
  readonly fileName?: string;
}

const RatesCacheFile = Schema.Struct({
  fetchedAtMs: Schema.Number,
  document: Schema.Unknown,
});
const decodeRatesCache = Schema.decodeUnknownEffect(Schema.fromJsonString(RatesCacheFile));
const encodeRatesCache = Schema.encodeEffect(Schema.fromJsonString(RatesCacheFile));

const PersistedSummaryCacheFile = Schema.Struct({
  version: Schema.Literal(1),
  contractVersion: Schema.Number,
  scanCacheSize: Schema.Number,
  scanCacheMtimeMs: Schema.Number,
  ratesCacheSize: Schema.Number,
  ratesCacheMtimeMs: Schema.Number,
  entries: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      summary: UsageSummary,
    }),
  ),
});
const decodePersistedSummaryCache = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PersistedSummaryCacheFile),
);
const encodePersistedSummaryCache = Schema.encodeEffect(
  Schema.fromJsonString(PersistedSummaryCacheFile),
);

const DaemonPersistedSummaryCacheFile = Schema.Struct({
  version: Schema.Literal(2),
  contractVersion: Schema.Number,
  entries: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      scanGeneration: Schema.Number,
      persistedScanGeneration: Schema.Number,
      ratesFingerprint: Schema.String,
      scannedAtMs: Schema.Number,
      summary: UsageSummary,
    }),
  ),
});
const decodeDaemonPersistedSummaryCache = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DaemonPersistedSummaryCacheFile),
);
const encodeDaemonPersistedSummaryCache = Schema.encodeEffect(
  Schema.fromJsonString(DaemonPersistedSummaryCacheFile),
);

const ScanCacheJson = Schema.fromJsonString(Schema.Unknown);
const decodeScanCacheFile = Schema.decodeUnknownEffect(ScanCacheJson);
const encodeUsageRecordKey = Schema.encodeSync(ScanCacheJson);
const CachedSource = Schema.Struct({ dir: Schema.String, volumeId: Schema.String });

// The retired Grok driver always resolves as disabled, so its usage follows the saved flags instead.
function grokInstanceEnabled(
  instance: Pick<ProviderInstanceConfig, "enabled" | "config">,
): boolean {
  const configEnabled = providerInstanceConfigEnabledFlag(instance.config);
  return (
    instance.enabled !== false &&
    configEnabled !== false &&
    (instance.enabled === true || configEnabled === true)
  );
}

function isLaterRead(a: CachedFile, b: CachedFile): boolean {
  return a.mtimeMs > b.mtimeMs || (a.mtimeMs === b.mtimeMs && a.size > b.size);
}

const sharedSessionProviders: ReadonlySet<UsageProviderKind> = new Set(
  transcriptReaders.flatMap(({ reader }) =>
    reader.format.sharedSessionsAcrossFiles ? [reader.provider] : [],
  ),
);

interface FileMeta {
  readonly minTimestampMs: number;
  readonly maxTimestampMs: number;
  readonly uniqueDedupeKeys: readonly string[];
  readonly hasDedupeKey: boolean;
  readonly allHaveDedupeKey: boolean;
  readonly hasInternalDuplicateKey: boolean;
  readonly hasUnresolvedTier: boolean;
  readonly models: readonly { readonly model: string; readonly rateModel?: string }[];
  readonly sessionIds: readonly string[];
  isolatedAtCollisionVersion: number;
  isolated: boolean;
}

const fileMetaCache = new WeakMap<CachedFile, FileMeta>();

function getFileMeta(entry: CachedFile): FileMeta {
  let meta = fileMetaCache.get(entry);
  if (meta !== undefined) return meta;
  let minTimestampMs = Number.POSITIVE_INFINITY;
  let maxTimestampMs = Number.NEGATIVE_INFINITY;
  let hasUnresolvedTier = false;
  let allHaveDedupeKey = true;
  let hasInternalDuplicateKey = false;
  const dedupeKeys = new Set<string>();
  const sessionIds = new Set<string>();
  const modelSeen = new Set<string>();
  const models: Array<{ readonly model: string; readonly rateModel?: string }> = [];
  const visit = (records: readonly UsageRecord[]) => {
    for (const record of records) {
      if (record.timestampMs < minTimestampMs) minTimestampMs = record.timestampMs;
      if (record.timestampMs > maxTimestampMs) maxTimestampMs = record.timestampMs;
      if (record.dedupeKey !== null) {
        if (dedupeKeys.has(record.dedupeKey)) hasInternalDuplicateKey = true;
        else dedupeKeys.add(record.dedupeKey);
      } else {
        allHaveDedupeKey = false;
      }
      if (record.unresolvedServiceTierTurnId !== undefined) hasUnresolvedTier = true;
      if (record.sessionId.length > 0) sessionIds.add(record.sessionId);
      const modelKey =
        record.rateModel === undefined ? record.model : `${record.model}\0${record.rateModel}`;
      if (!modelSeen.has(modelKey)) {
        modelSeen.add(modelKey);
        models.push(
          record.rateModel === undefined
            ? { model: record.model }
            : { model: record.model, rateModel: record.rateModel },
        );
      }
    }
  };
  visit(entry.records);
  visit(entry.tailRecords);
  const uniqueDedupeKeys = [...dedupeKeys];
  meta = {
    minTimestampMs,
    maxTimestampMs,
    uniqueDedupeKeys,
    hasDedupeKey: uniqueDedupeKeys.length > 0,
    allHaveDedupeKey,
    hasInternalDuplicateKey,
    hasUnresolvedTier,
    models,
    sessionIds: [...sessionIds],
    isolatedAtCollisionVersion: -1,
    isolated: false,
  };
  fileMetaCache.set(entry, meta);
  return meta;
}

// Only shared sessions need cross-file dedupe; per-file occurrence counts make other keys unique.
function sharedSessions(
  files: readonly {
    readonly records: readonly UsageRecord[];
    readonly cached?: CachedFile;
  }[],
): ReadonlySet<string> {
  const firstFile = new Map<string, number>();
  const shared = new Set<string>();
  for (const [index, file] of files.entries()) {
    if (file.cached !== undefined) {
      if (!sharedSessionProviders.has(file.cached.provider)) continue;
      for (const sessionId of getFileMeta(file.cached).sessionIds) {
        const first = firstFile.get(sessionId);
        if (first === undefined) firstFile.set(sessionId, index);
        else if (first !== index) shared.add(sessionId);
      }
      continue;
    }
    let previous = "";
    for (const { provider, sessionId } of file.records) {
      if (!sharedSessionProviders.has(provider) || sessionId === previous || sessionId.length === 0)
        continue;
      previous = sessionId;
      const first = firstFile.get(sessionId);
      if (first === undefined) firstFile.set(sessionId, index);
      else if (first !== index) shared.add(sessionId);
    }
  }
  return shared;
}
const decodeCachedSources = Schema.decodeUnknownOption(
  Schema.Struct({
    sources: Schema.Record(Schema.String, CachedSource),
    coveredSince: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  }),
);

export class UsageService extends Context.Service<
  UsageService,
  {
    readonly readSummary: (input: UsageSummaryInput) => Effect.Effect<UsageSummary, UsageReadError>;
    readonly refreshRates: Effect.Effect<UsagePricing>;
    /**
     * The currently loaded rate table plus the owner's overrides, for callers pricing their own
     * records (bot task attribution). Never blocks on a network fetch: it prices with whatever
     * the cache holds and reports the status so callers can treat unavailable rates honestly.
     */
    readonly ratesSnapshot: Effect.Effect<{
      readonly table: RateTable;
      readonly overrides: RateTable;
      readonly status: UsagePricing["status"];
    }>;
  }
>()("stego/usage/UsageService") {}

export const make = Effect.gen(function* () {
  const serviceScope = yield* Effect.scope;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const httpClient = yield* HttpClient.HttpClient;
  const hostEnvironment = yield* HostProcess.Environment;
  const hostPlatform = yield* HostProcess.Platform;
  const hostScope = hostEnvironment[DESKTOP_HOST_SCOPE_ENV]?.trim();
  // A mount or a directory's on-disk name does not change under a running server.
  // A miss is not cached: the directory may not exist yet.
  const physicalSourceIds = new Map<string, Promise<string | undefined>>();
  const physicalSourceId = (dir: string) =>
    Effect.promise(() => {
      const cached = physicalSourceIds.get(dir);
      if (cached !== undefined) return cached;
      const id = readPhysicalSourceId(dir, hostScope, hostPlatform);
      physicalSourceIds.set(dir, id);
      void id.then((resolved) => {
        if (resolved === undefined && physicalSourceIds.get(dir) === id) {
          physicalSourceIds.delete(dir);
        }
      });
      return id;
    });
  const hostname = yield* HostProcess.Hostname;
  const readerContext = yield* Effect.context<BuiltInUsageReadersEnv>();

  const usageDaemonControl: {
    manifestRevision: string | null;
    sources: readonly PooldClient.UsageSourceManifestEntry[];
    ratesVersion: string | null;
    ratesFetchedAtMs: number;
    documentJson: string | null;
  } = {
    manifestRevision: null,
    sources: [],
    ratesVersion: null,
    ratesFetchedAtMs: 0,
    documentJson: null,
  };
  let usageDaemonOpenSerial = 0;
  let usageDaemonOpened: PooldClient.UsageOpenResult | null = null;
  const rehydrateUsageDaemon = Effect.fn("UsageService.rehydrateUsageDaemon")(function* (
    client: PooldClient.PooldCommandSurface,
    capabilities: ReadonlyArray<string>,
  ) {
    if ((hostEnvironment.STEGO_USAGE_ENGINE?.trim().toLowerCase() ?? "daemon") === "legacy") {
      return;
    }
    if (
      !capabilities.includes("usage") ||
      !capabilities.includes("usage-incremental") ||
      !capabilities.includes("usage-summary")
    ) {
      return;
    }
    const opened = yield* client.usageOpen({
      stateDir: config.stateDir,
      legacyCacheDir: config.stateDir,
    });
    usageDaemonOpened = opened;
    usageDaemonOpenSerial += 1;
    if (usageDaemonControl.manifestRevision !== null) {
      yield* client.usageConfigureSources({
        manifestRevision: usageDaemonControl.manifestRevision,
        sources: usageDaemonControl.sources,
      });
    }
    if (usageDaemonControl.documentJson !== null && usageDaemonControl.ratesVersion !== null) {
      yield* client.usageSetRates({
        ratesVersion: usageDaemonControl.ratesVersion,
        fetchedAtMs: usageDaemonControl.ratesFetchedAtMs,
        documentJson: usageDaemonControl.documentJson,
      });
    }
    yield* client.usageSubscribe(["ingestion"]).pipe(Effect.ignore);
  });

  // Scanning/usage ingestion gets its own stego-poold process: pool ordering must never wait
  // behind a usage scan, and the usage actor owns the SQLite scan cache inside that process.
  const scanDaemon: PooldClient.PooldClientService | undefined = yield* Effect.gen(function* () {
    const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
    if (Option.isNone(spawner)) return undefined;
    return yield* PooldClient.make({
      rehydrate: rehydrateUsageDaemon,
      environment: hostEnvironment,
      onUsageEvent: () => {
        // Watcher-driven daemon mutations make every scanGeneration-keyed memory summary stale.
        // The map is declared later in service initialization; events only arrive after spawn.
        summaryCache.clear();
      },
    }).pipe(
      Effect.provide(PooldBinary.layer),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner.value),
    );
  });

  let scanUnavailableLogged = false;
  const fileCache: ScanCache = new Map();
  let fileCacheVersion = 0;
  let persistedFileCacheVersion = -1;
  let dedupeCollisionVersion = 0;
  const dedupeKeyCounts = new Map<string, number>();
  const fileRollupCache = new WeakMap<CachedFile, Map<string, PreAggregatedFileRollup>>();

  const removeDedupeCounts = (entry: CachedFile) => {
    for (const key of getFileMeta(entry).uniqueDedupeKeys) {
      const count = dedupeKeyCounts.get(key);
      if (count === undefined) continue;
      if (count <= 1) dedupeKeyCounts.delete(key);
      else {
        dedupeKeyCounts.set(key, count - 1);
        if (count === 2) dedupeCollisionVersion += 1;
      }
    }
  };
  const addDedupeCounts = (entry: CachedFile) => {
    for (const key of getFileMeta(entry).uniqueDedupeKeys) {
      const next = (dedupeKeyCounts.get(key) ?? 0) + 1;
      dedupeKeyCounts.set(key, next);
      if (next === 2) dedupeCollisionVersion += 1;
    }
  };
  const setFileCache = (filePath: string, entry: CachedFile) => {
    const previous = fileCache.get(filePath);
    if (previous !== undefined) {
      removeDedupeCounts(previous);
      if (previous.provider !== entry.provider) {
        // Another provider took over this path in fileCache; invalidate the old provider's
        // freshness markers for enclosing directories so maxStaleMs cannot reuse empty cache.
        const prevPrefix = `${previous.provider}\0`;
        for (const key of lastFullScans.keys()) {
          if (
            key.startsWith(prevPrefix) &&
            isWithinDirectory(filePath, key.slice(prevPrefix.length))
          ) {
            lastFullScans.delete(key);
          }
        }
      }
    }
    addDedupeCounts(entry);
    fileCache.set(filePath, entry);
    fileCacheVersion += 1;
    if (scanCacheLoaded) scanCacheChangedSinceBoot = true;
  };
  const deleteFileCache = (filePath: string): boolean => {
    const previous = fileCache.get(filePath);
    if (previous === undefined) return false;
    removeDedupeCounts(previous);
    fileCache.delete(filePath);
    fileCacheVersion += 1;
    if (scanCacheLoaded) scanCacheChangedSinceBoot = true;
    return true;
  };
  const isIsolatedCachedFile = (entry: CachedFile): boolean => {
    if (entry.tailRecords.length > 0) return false;
    const meta = getFileMeta(entry);
    if (meta.hasUnresolvedTier || meta.hasInternalDuplicateKey) return false;
    if (meta.isolatedAtCollisionVersion === dedupeCollisionVersion) return meta.isolated;
    let isolated = true;
    for (const key of meta.uniqueDedupeKeys) {
      if (dedupeKeyCounts.get(key) !== 1) {
        isolated = false;
        break;
      }
    }
    meta.isolated = isolated;
    meta.isolatedAtCollisionVersion = dedupeCollisionVersion;
    return isolated;
  };

  // Reads from concurrent windows can still hold the original record after it is corrected.
  const resolvedRecords = new WeakMap<UsageRecord, UsageRecord>();
  const correctedRecord = (record: UsageRecord) => resolvedRecords.get(record) ?? record;
  const correctedBatch = (records: readonly UsageRecord[]) =>
    records.some((record) => resolvedRecords.has(record)) ? records.map(correctedRecord) : records;
  const sourceCache = new Map<string, typeof CachedSource.Type>();
  // Earliest window start a complete scan read each transcript directory from.
  const coveredSince = new Map<string, number>();
  // Recent completed disk scans per transcript directory (widest + latest) for `maxStaleMs` reuse.
  const lastFullScans = new Map<
    string,
    Array<{ readonly scannedAtMs: number; readonly windowStartMs: number }>
  >();
  let lastScanReaderFreshAtMs = 0;
  const coverageKey = (source: TranscriptSource) => `${source.provider}\0${source.dir}`;
  let cacheDirty = false;
  const cover = (source: TranscriptSource, windowStartMs: number) => {
    if ((coveredSince.get(coverageKey(source)) ?? Infinity) <= windowStartMs) return;
    coveredSince.set(coverageKey(source), windowStartMs);
    cacheDirty = true;
  };
  const recordFullScan = (source: TranscriptSource, windowStartMs: number, scannedAtMs: number) => {
    const key = coverageKey(source);
    const current = lastFullScans.get(key) ?? [];
    // Drop entries superseded by this scan (narrower or equal window, older timestamp) and cap history.
    const kept = current.filter((entry) => entry.windowStartMs < windowStartMs).slice(-31);
    kept.push({ scannedAtMs, windowStartMs });
    lastFullScans.set(key, kept);
  };
  const freshFullScanAtMs = (
    source: TranscriptSource,
    windowStartMs: number,
    nowMs: number,
    maxStaleMs: number,
  ): number | undefined => {
    const entries = lastFullScans.get(coverageKey(source));
    if (entries === undefined) return undefined;
    let newest: number | undefined;
    for (const entry of entries) {
      if (entry.windowStartMs <= windowStartMs && nowMs - entry.scannedAtMs <= maxStaleMs) {
        if (newest === undefined || entry.scannedAtMs > newest) newest = entry.scannedAtMs;
      }
    }
    return newest;
  };
  const isWithinDirectory = (filePath: string, dir: string) => {
    const relative = path.relative(dir, filePath);
    return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
  };

  const ratesCachePath = path.join(config.stateDir, "usage-model-rates.json");
  const scanCachePath = path.join(config.stateDir, SCAN_CACHE_FILE_NAME);
  const summaryCachePath = path.join(config.stateDir, SUMMARY_DISK_CACHE_FILE_NAME);
  const statFingerprint = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.map((info) => ({
        size: Number(info.size),
        mtimeMs: Option.getOrUndefined(info.mtime)?.getTime() ?? 0,
      })),
      Effect.catchCause(() => Effect.succeed({ size: 0, mtimeMs: 0 })),
    );
  const writeCacheFile = (filePath: string, contents: string | Iterable<string>) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  const hostIdPath = path.join(config.baseDir, "usage-host-id");
  const explicitHostId = hostEnvironment["STEGO_HOST_ID"]?.trim();
  const hostId =
    explicitHostId ||
    (yield* fileSystem.readFileString(hostIdPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* fileSystem.makeDirectory(config.baseDir, { recursive: true });
              const tempDirectory = yield* fileSystem.makeTempDirectoryScoped({
                directory: config.baseDir,
                prefix: "usage-host-id.",
              });
              const tempFile = path.join(tempDirectory, "identity");
              yield* fileSystem.writeFileString(tempFile, `${hostname}\n`);
              // Publish complete contents without replacing another initializer's identity.
              yield* fileSystem.link(tempFile, hostIdPath).pipe(
                Effect.catchIf(
                  (error) => error.reason._tag === "AlreadyExists",
                  () => Effect.void,
                ),
              );
              return yield* fileSystem.readFileString(hostIdPath);
            }),
          ),
      ),
      Effect.map((value) => value.trim() || hostname),
      Effect.orElseSucceed(() => hostname),
    ));
  let rates: RateTable = new Map();
  let ratesDocumentJson: string | null = null;
  let ratesVersion = 0;
  let persistedRatesVersion = 0;
  let ratesFileUpdatedSinceBoot = false;
  let ratesFetchedAtMs: number | null = null;
  const daemonRatesFingerprint = () =>
    NodeCrypto.createHash("sha256")
      .update(stringifyJson([ratesDocumentJson, ratesFetchedAtMs ?? 0]))
      .digest("base64url");
  let ratesLastFailedAtMs: number | null = null;
  let ratesStatus: UsagePricing["status"] = "unavailable";
  let backgroundRatesRefreshRunning = false;
  const ratesLock = yield* Semaphore.make(1);

  const pricing = (): UsagePricing => ({
    status: ratesStatus,
    source: LITELLM_RATES_URL,
    fetchedAt:
      ratesFetchedAtMs === null ? null : DateTime.formatIso(DateTime.makeUnsafe(ratesFetchedAtMs)),
    knownModels: rates.size,
  });

  const fetchRates = (url: string, accept = "application/json") =>
    httpClient.get(url, { headers: { accept } }).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.map((document) => {
        const parsed = parseRateTable(document);
        return parsed.size > 0 ? { document, parsed } : null;
      }),
      Effect.timeout(10_000),
      Effect.catchCause(() => Effect.succeed(null)),
    );

  // Outside ratesLock, which a slow fetch holds: a provisional answer prices with these.
  const loadSavedRates = yield* Effect.cached(
    fileSystem.readFileString(ratesCachePath).pipe(
      Effect.flatMap((raw) => decodeRatesCache(raw)),
      Effect.map((saved) => {
        const parsed = parseRateTable(saved.document);
        if (parsed.size === 0) return;
        rates = parsed;
        ratesDocumentJson = stringifyJson(saved.document);
        ratesVersion += 1;
        persistedRatesVersion = ratesVersion;
        ratesFetchedAtMs = saved.fetchedAtMs;
        ratesStatus = "cached";
      }),
      Effect.ignoreCause,
    ),
  );

  const fetchAndSaveRates = Effect.fn("UsageService.fetchAndSaveRates")(function* () {
    const now = yield* Clock.currentTimeMillis;
    let fetched = yield* fetchRates(LITELLM_RATES_URL);
    if (fetched === null) {
      fetched = yield* fetchRates(LITELLM_RATES_API_URL, "application/vnd.github.raw+json");
    }
    if (fetched === null) {
      ratesLastFailedAtMs = yield* Clock.currentTimeMillis;
      if (rates.size > 0) ratesStatus = "cached";
      return;
    }

    rates = fetched.parsed;
    ratesDocumentJson = stringifyJson(fetched.document);
    ratesVersion += 1;
    ratesFileUpdatedSinceBoot = true;
    ratesFetchedAtMs = now;
    ratesLastFailedAtMs = null;
    ratesStatus = "fresh";

    const savedRatesVersion = ratesVersion;
    yield* encodeRatesCache({ fetchedAtMs: now, document: fetched.document }).pipe(
      Effect.flatMap((contents) => writeCacheFile(ratesCachePath, contents)),
      Effect.tap(() =>
        Effect.sync(() => {
          persistedRatesVersion = savedRatesVersion;
        }),
      ),
      Effect.ignoreCause,
    );
  });

  const ensureRates = Effect.fn("UsageService.ensureRates")(function* (force: boolean) {
    yield* loadSavedRates;
    const now = yield* Clock.currentTimeMillis;
    const maxAgeMs = force ? RATES_REFRESH_FLOOR_MS : RATES_TTL_MS;
    if (ratesFetchedAtMs !== null && now - ratesFetchedAtMs < maxAgeMs) return;
    if (ratesLastFailedAtMs !== null && now - ratesLastFailedAtMs < RATES_REFRESH_FLOOR_MS) return;

    // When cached rates are already available, refresh stale tables in the background so a slow
    // GitHub fetch never stalls Usage tab loads; forced refreshes and cold starts still await.
    if (!force && rates.size > 0) {
      ratesStatus = "cached";
      yield* Effect.uninterruptible(
        Effect.suspend(() => {
          if (backgroundRatesRefreshRunning) return Effect.void;
          backgroundRatesRefreshRunning = true;
          return ratesLock
            .withPermit(
              Effect.gen(function* () {
                const insideNow = yield* Clock.currentTimeMillis;
                if (ratesFetchedAtMs !== null && insideNow - ratesFetchedAtMs < RATES_TTL_MS) {
                  return;
                }
                if (
                  ratesLastFailedAtMs !== null &&
                  insideNow - ratesLastFailedAtMs < RATES_REFRESH_FLOOR_MS
                ) {
                  return;
                }
                yield* fetchAndSaveRates();
              }),
            )
            .pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  backgroundRatesRefreshRunning = false;
                }),
              ),
              Effect.forkDetach,
              Effect.asVoid,
            );
        }),
      );
      return;
    }

    yield* ratesLock.withPermit(
      Effect.gen(function* () {
        const insideNow = yield* Clock.currentTimeMillis;
        if (ratesFetchedAtMs !== null && insideNow - ratesFetchedAtMs < maxAgeMs) return;
        if (
          ratesLastFailedAtMs !== null &&
          insideNow - ratesLastFailedAtMs < RATES_REFRESH_FLOOR_MS
        ) {
          return;
        }
        yield* fetchAndSaveRates();
      }),
    );
  });

  // Rates are kept for RATES_TTL_MS, so a model released after the table was fetched would stay unpriced
  // that long. A scan that meets a model the table does not list refetches early: once per model against
  // a fresh table, with loadRates keeping RATES_REFRESH_FLOOR_MS between attempts.
  const checkedUnlistedModels = new Set<string>();
  const refreshForUnlistedModels = Effect.fn("UsageService.refreshForUnlistedModels")(function* (
    models: ReadonlySet<string>,
  ) {
    const unlisted = [...models].filter(
      (model) => !checkedUnlistedModels.has(model) && isUnlistedModel(rates, model),
    );
    if (unlisted.length === 0) return;
    yield* ensureRates(true);
    const now = yield* Clock.currentTimeMillis;
    // A failed fetch leaves the models unchecked, so a later scan tries again.
    if (ratesFetchedAtMs === null || now - ratesFetchedAtMs >= RATES_REFRESH_FLOOR_MS) return;
    for (const model of unlisted) checkedUnlistedModels.add(model);
  });

  const refreshRates = ensureRates(true).pipe(
    Effect.map(pricing),
    Effect.withSpan("UsageService.refreshRates"),
  );

  const readSettings = settingsService.getSettings.pipe(
    Effect.catchCause(
      (cause) =>
        new UsageReadError({
          reason: "scanFailed",
          detail: "Server settings could not be read.",
          cause: Cause.squash(cause),
        }),
    ),
  );

  // Only enabled instances, and only those the user allowed; the rest are never read.
  const usageInstances = Effect.fn("UsageService.usageInstances")(function* <Config>(
    driver: ProviderDriver<Config, unknown, unknown>,
    settings: ServerSettingsValue,
    access: "allowed" | "unasked" = "allowed",
  ) {
    const entries = Object.entries(settings.providerInstances).filter(
      ([, instance]) => instance.driver === driver.driverKind,
    );
    const defaultId = defaultInstanceIdForDriver(driver.driverKind);
    if (
      driver.metadata.hasDefaultInstance !== false &&
      !Object.hasOwn(settings.providerInstances, defaultId)
    ) {
      entries.push([defaultId, { driver: driver.driverKind }]);
    }
    const decodeConfig = Schema.decodeUnknownOption(driver.configSchema);
    return yield* Effect.forEach(
      entries.filter(
        ([, instance]) =>
          resolveProviderInstanceEnabled(instance) &&
          (access === "allowed"
            ? instance.usageAccess === "allowed"
            : instance.usageAccess === undefined),
      ),
      Effect.fnUntraced(function* ([id, instance]) {
        const instanceConfig: ProviderUsageInstance<Config> = {
          instanceId: ProviderInstanceId.make(id),
          config: Option.getOrUndefined(decodeConfig(instance.config ?? {})),
          environment: yield* mergeProviderInstanceEnvironment(
            instance.environment,
            hostEnvironment,
          ),
          configured: Object.hasOwn(settings.providerInstances, id),
        };
        return instanceConfig;
      }),
    );
  });

  // Enabled instances nobody has answered for yet. Finding a transcript folder only resolves paths.
  const accessRequests = Effect.fn("UsageService.accessRequests")(function* (
    settings: ServerSettingsValue,
  ) {
    const requests: Array<UsageAccessRequest> = [];
    for (const driver of BUILT_IN_USAGE_DRIVERS) {
      const reader = driver.usage;
      if (reader === undefined) continue;
      for (const instance of yield* usageInstances(driver, settings, "unasked")) {
        const paths =
          reader.kind === "transcripts"
            ? (yield* reader.directories(instance, { awaitRefresh: false })).flatMap((entry) =>
                entry.refreshing ? [] : [entry.dir],
              )
            : [];
        requests.push({
          instanceId: instance.instanceId,
          driver: driver.driverKind,
          provider: reader.provider,
          paths,
        });
      }
    }
    return requests;
  });

  const realPathPreservingLinks = async (input: string): Promise<string> => {
    try {
      return await NodeFSP.realpath(input);
    } catch {
      const missing: string[] = [];
      let current = input;
      for (;;) {
        try {
          const target = await NodeFSP.readlink(current);
          const resolved = NodePath.isAbsolute(target)
            ? target
            : NodePath.resolve(NodePath.dirname(current), target);
          return await realPathPreservingLinks(NodePath.join(resolved, ...missing.reverse()));
        } catch {
          // Keep walking to a symlinkable ancestor.
        }
        const parent = NodePath.dirname(current);
        if (parent === current) return input;
        missing.unshift(NodePath.basename(current));
        current = parent;
      }
    }
  };

  const resolveTranscriptDirs = Effect.fn("UsageService.resolveTranscriptDirs")(function* (
    settings: ServerSettingsValue,
    retentionCutoffMs: number,
    awaitRefresh: boolean,
  ) {
    const dirs: Array<TranscriptSource> = [];
    const pending: Array<ScannedDir> = [];
    const seen = new Set<string>();
    const sources = yield* Effect.forEach(transcriptReaders, ({ driver, reader }) =>
      Effect.gen(function* () {
        const directories = yield* Effect.forEach(
          yield* usageInstances(driver, settings),
          (instance) => reader.directories(instance, { awaitRefresh }),
        );
        return {
          provider: reader.provider,
          format: reader.format,
          directories: directories.flat(),
        };
      }),
    );
    // The retired ACP driver still has transcripts on disk. Honor existing usage grants.
    const grokDirectories = yield* Effect.forEach(
      Object.values(settings.providerInstances).filter(
        (instance) =>
          instance.driver === "grok" &&
          instance.usageAccess === "allowed" &&
          grokInstanceEnabled(instance),
      ),
      (instance) =>
        Effect.gen(function* () {
          const environment = yield* mergeProviderInstanceEnvironment(
            instance.environment?.filter(({ name }) => name.toUpperCase() === "GROK_HOME"),
            hostEnvironment,
          );
          const home = yield* HostProcess.HomeDirectory;
          return {
            dir: path.resolve(
              expandHomePath(environment.GROK_HOME?.trim() || path.join(home, ".grok"), home),
              "sessions",
            ),
            fileName: "updates.jsonl",
          };
        }),
    );
    sources.push({ provider: "grok", format: grokUsageFormat, directories: grokDirectories });
    for (const { provider, format, directories } of sources) {
      for (const { dir: directory, fileName, refreshing } of directories) {
        if (refreshing) {
          const key = `${provider}\0${directory}`;
          if (seen.has(key)) continue;
          seen.add(key);
          pending.push({ provider, dir: directory, volumeId: "", files: [], refreshing });
          continue;
        }
        const sourceKey = provider + "\0" + directory;
        const unresolvedPrevious = sourceCache.get(sourceKey);
        const dir = yield* Effect.promise(() => realPathPreservingLinks(directory)).pipe(
          Effect.orElseSucceed(() => unresolvedPrevious?.dir ?? directory),
        );
        // Aliased/junctioned input directories are not daemon manifest sources after canonical
        // dedupe, but their canonical source metadata is. Reuse it for volume continuity.
        const previous =
          unresolvedPrevious ?? sourceCache.get(provider + "\0" + dir) ?? unresolvedPrevious;
        const currentVolumeId = yield* Effect.promise(() => readDirectoryVolumeId(dir));
        const needsHistoryCheck =
          previous?.dir === dir &&
          previous.volumeId !== "" &&
          currentVolumeId !== "" &&
          previous.volumeId !== currentVolumeId;
        const hasRetainedHistory =
          needsHistoryCheck &&
          fileCache
            .entries()
            .some(
              ([filePath, entry]) =>
                entry.provider === provider &&
                entry.mtimeMs >= retentionCutoffMs &&
                (entry.records.length + entry.tailRecords.length > 0 ||
                  entry.malformedRecords.length > 0) &&
                isWithinDirectory(filePath, dir),
            );
        const volumeId =
          previous?.dir === dir && (hasRetainedHistory || !currentVolumeId)
            ? previous.volumeId || currentVolumeId
            : currentVolumeId;
        if (previous?.dir !== dir || previous.volumeId !== volumeId) {
          sourceCache.set(sourceKey, { dir, volumeId });
          cacheDirty = true;
        }
        const key = `${provider}\0${dir}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const sourceId = yield* physicalSourceId(dir);
        dirs.push({
          provider,
          format,
          dir,
          volumeId,
          ...(sourceId === undefined ? {} : { physicalSourceId: sourceId }),
          ...(fileName === undefined ? {} : { fileName }),
        });
      }
    }
    return { dirs, pending };
  });

  let scanCacheLoaded = false;
  let usageSqliteCacheHydrated = false;
  // Share first loads so concurrent readers cannot scan against a still-empty cache.
  const ensureScanCacheLoaded = yield* Effect.cached(
    Effect.gen(function* () {
      const readDocument = (filePath: string) =>
        fileSystem.readFileString(filePath).pipe(
          Effect.flatMap((raw) => decodeScanCacheFile(raw)),
          Effect.catchCause(() => Effect.succeed(null)),
        );
      const sqliteCachePath = path.join(config.stateDir, USAGE_SQLITE_CACHE_FILE_NAME);
      const sqliteSnapshot = (yield* fileSystem.exists(sqliteCachePath).pipe(
        Effect.orElseSucceed(() => false),
        Effect.flatMap((exists) =>
          exists ? Effect.sync(() => readUsageSqliteCache(sqliteCachePath)) : Effect.succeed(null),
        ),
      )) as ReturnType<typeof readUsageSqliteCache>;
      if (sqliteSnapshot !== null) {
        for (const [filePath, entry] of sqliteSnapshot.files) setFileCache(filePath, entry);
        for (const [sourceKey, source] of sqliteSnapshot.sources)
          sourceCache.set(sourceKey, source);
        for (const [sourceKey, since] of sqliteSnapshot.coveredSince)
          coveredSince.set(sourceKey, since);
        usageSqliteCacheHydrated = true;
        scanCacheLoaded = true;
        return;
      }
      if (yield* fileSystem.exists(sqliteCachePath).pipe(Effect.orElseSucceed(() => false))) {
        yield* Effect.logWarning("usage daemon SQLite cache could not be decoded; scanning cold", {
          path: sqliteCachePath,
        });
      }
      let document = yield* readDocument(scanCachePath);
      const current = document !== null;
      for (const fileName of LEGACY_SCAN_CACHE_FILE_NAMES) {
        if (document !== null) break;
        document = yield* readDocument(path.join(config.stateDir, fileName));
        cacheDirty = document !== null;
      }
      if (document === null) {
        scanCacheLoaded = true;
        return;
      }
      const decoded = decodeScanCache(document, transcriptFormats);
      for (const [path, entry] of decoded) setFileCache(path, entry);
      if (current && !cacheDirty) persistedFileCacheVersion = fileCacheVersion;
      scanCacheLoaded = true;
      const saved = (document as { readonly files?: unknown }).files;
      const complete =
        typeof saved === "object" && saved !== null && Object.keys(saved).length === decoded.size;
      const sources = decodeCachedSources(document);
      if (Option.isSome(sources)) {
        for (const [key, source] of Object.entries(sources.value.sources))
          sourceCache.set(key, source);
        // Coverage describes the saved files, so it needs every one, in this version's format.
        if (current && complete && fileCache.size > 0) {
          for (const [key, since] of Object.entries(sources.value.coveredSince ?? {}))
            coveredSince.set(key, since);
        }
      }
    }),
  );

  interface PersistedSummaryEntry {
    readonly summary: UsageSummary;
    readonly ratesVersion: number;
    readonly fileCacheVersion: number;
    readonly fromDisk?: boolean;
  }

  const persistedSummaries = new Map<string, PersistedSummaryEntry>();
  interface DaemonPersistedSummaryEntry {
    readonly summary: UsageSummary;
    readonly scanGeneration: number;
    readonly persistedScanGeneration: number;
    readonly ratesFingerprint: string;
    readonly scannedAtMs: number;
  }
  const daemonPersistedSummaries = new Map<string, DaemonPersistedSummaryEntry>();
  const daemonSummaryCachePath = path.join(config.stateDir, SUMMARY_DISK_CACHE_FILE_NAME_V2);
  let usageDaemonPersistenceNeeded = false;
  let usageDaemonDirtyScanGeneration = 0;
  let summaryCacheDirty = false;
  let scanCacheChangedSinceBoot = false;
  let persistedSummaryMeta: {
    readonly scanCacheSize: number;
    readonly scanCacheMtimeMs: number;
    readonly ratesCacheSize: number;
    readonly ratesCacheMtimeMs: number;
  } | null = null;

  const SAFE_USAGE_ENV_KEYS = new Set([
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "HOME",
    "USERPROFILE",
    "PI_CODING_AGENT_DIR",
    "PI_CODING_AGENT_SESSION_DIR",
    "GROK_HOME",
    "OPENCODE_DATA_DIR",
    "XDG_DATA_HOME",
    "ANTIGRAVITY_DATA_DIR",
    "MUSE_HOME",
  ]);

  const persistedSummarySettings = (settings: ServerSettingsValue) => ({
    usageHistoryRetentionDays: settings.usageHistoryRetentionDays,
    usagePriceOverrides: settings.usagePriceOverrides,
    usageModelAliases: settings.usageModelAliases,
    providerInstances: Object.entries(settings.providerInstances)
      .map(([id, instance]) => {
        const instanceConfig =
          typeof instance.config === "object" && instance.config !== null
            ? (instance.config as Record<string, unknown>)
            : undefined;
        const normalizeEnvName = (name: string) =>
          hostPlatform === "win32" ? name.toUpperCase() : name;
        const safeEnvMap = new Map<string, string | null>();
        for (const variable of instance.environment ?? []) {
          const normalizedName = normalizeEnvName(variable.name);
          if (!SAFE_USAGE_ENV_KEYS.has(normalizedName)) continue;
          // Like mergeProviderInstanceEnvironment, an unresolved secret reference unsets the name.
          if (typeof variable.value !== "string") {
            safeEnvMap.set(normalizedName, null);
            continue;
          }
          const encodedValue = variable.sensitive
            ? `sha256:${hashCacheDiscriminator(variable.value)}`
            : variable.value;
          safeEnvMap.set(normalizedName, encodedValue);
        }
        const safeEnv = [...safeEnvMap.entries()].sort(([a], [b]) => a.localeCompare(b));
        const piSessionDir =
          instance.driver === "pi" && typeof instanceConfig?.["launchArgs"] === "string"
            ? (piLaunchSessionDir(instanceConfig["launchArgs"]) ?? null)
            : null;
        const cursorKeyVar =
          instance.driver === "cursor"
            ? instance.environment?.findLast(
                (variable) => normalizeEnvName(variable.name) === "CURSOR_API_KEY",
              )
            : undefined;
        const cursorKey = typeof cursorKeyVar?.value === "string" ? cursorKeyVar.value.trim() : "";
        // An unresolved secret unsets the name instead of inheriting it, so it needs its own key.
        const cursorAccountDiscriminator =
          cursorKeyVar !== undefined && typeof cursorKeyVar.value !== "string"
            ? "unresolved"
            : cursorKey.length > 0
              ? `sha256:${hashCacheDiscriminator(cursorKey)}`
              : null;
        return [
          id,
          instance.driver,
          instance.driver === "grok"
            ? grokInstanceEnabled(instance)
            : resolveProviderInstanceEnabled(instance),
          instance.usageAccess ?? null,
          typeof instanceConfig?.["setupMode"] === "string" ? instanceConfig["setupMode"] : null,
          typeof instanceConfig?.["homePath"] === "string" ? instanceConfig["homePath"] : null,
          typeof instanceConfig?.["binaryPath"] === "string" ? instanceConfig["binaryPath"] : null,
          piSessionDir,
          cursorAccountDiscriminator,
          safeEnv,
        ] as const;
      })
      .sort(([a], [b]) => a.localeCompare(b)),
  });

  const persistedSummaryKey = (input: UsageSummaryInput, settings: ServerSettingsValue) =>
    JSON.stringify([
      input.timeZone,
      input.sinceDay,
      input.untilDay,
      input.resolution ?? "day",
      input.modelFilter ?? null,
      persistedSummarySettings(settings),
    ]);

  const rememberPersistedSummary = (
    key: string,
    summary: UsageSummary,
    entryRatesVersion: number,
    entryFileCacheVersion: number,
  ) => {
    if (persistedSummaries.has(key)) persistedSummaries.delete(key);
    persistedSummaries.set(key, {
      summary,
      ratesVersion: entryRatesVersion,
      fileCacheVersion: entryFileCacheVersion,
    });
    if (persistedSummaries.size > PERSISTED_SUMMARY_LIMIT) {
      const oldest = persistedSummaries.keys().next().value;
      if (oldest !== undefined) persistedSummaries.delete(oldest);
    }
    summaryCacheDirty = true;
  };

  const rememberDaemonPersistedSummary = (
    key: string,
    summary: UsageSummary,
    scanGeneration: number,
    scannedAtMs: number,
  ) => {
    if (daemonPersistedSummaries.has(key)) daemonPersistedSummaries.delete(key);
    daemonPersistedSummaries.set(key, {
      summary,
      scanGeneration,
      persistedScanGeneration: scanGeneration,
      ratesFingerprint: daemonRatesFingerprint(),
      scannedAtMs,
    });
    if (daemonPersistedSummaries.size > PERSISTED_SUMMARY_LIMIT) {
      const oldest = daemonPersistedSummaries.keys().next().value;
      if (oldest !== undefined) daemonPersistedSummaries.delete(oldest);
    }
  };

  const ensurePersistedSummariesLoaded = yield* Effect.cached(
    Effect.gen(function* () {
      const raw = yield* fileSystem.readFileString(summaryCachePath);
      const saved = yield* decodePersistedSummaryCache(raw);
      if (saved.contractVersion !== USAGE_CONTRACT_VERSION) return;
      const [scanStat, ratesStat] = yield* Effect.all([
        statFingerprint(scanCachePath),
        statFingerprint(ratesCachePath),
      ]);
      // Drop stale disk snapshots on load so a later flush can never re-stamp them as valid.
      if (
        scanStat.size === 0 ||
        scanStat.size !== saved.scanCacheSize ||
        scanStat.mtimeMs !== saved.scanCacheMtimeMs ||
        ratesStat.size !== saved.ratesCacheSize ||
        ratesStat.mtimeMs !== saved.ratesCacheMtimeMs
      ) {
        return;
      }
      persistedSummaryMeta = {
        scanCacheSize: saved.scanCacheSize,
        scanCacheMtimeMs: saved.scanCacheMtimeMs,
        ratesCacheSize: saved.ratesCacheSize,
        ratesCacheMtimeMs: saved.ratesCacheMtimeMs,
      };
      for (const entry of saved.entries) {
        if (!persistedSummaries.has(entry.key)) {
          persistedSummaries.set(entry.key, {
            summary: entry.summary,
            ratesVersion: -1,
            fileCacheVersion: -1,
            fromDisk: true,
          });
        }
      }
    }).pipe(Effect.ignoreCause),
  );

  const ensureDaemonPersistedSummariesLoaded = yield* Effect.cached(
    Effect.gen(function* () {
      const raw = yield* fileSystem.readFileString(daemonSummaryCachePath);
      const saved = yield* decodeDaemonPersistedSummaryCache(raw);
      if (saved.contractVersion !== USAGE_CONTRACT_VERSION) return;
      for (const entry of saved.entries) {
        if (!daemonPersistedSummaries.has(entry.key)) {
          daemonPersistedSummaries.set(entry.key, {
            summary: entry.summary,
            scanGeneration: entry.scanGeneration,
            persistedScanGeneration: entry.persistedScanGeneration,
            ratesFingerprint: entry.ratesFingerprint,
            scannedAtMs: entry.scannedAtMs,
          });
        }
      }
    }).pipe(Effect.ignoreCause),
  );

  const writeScanCache = makeScanCacheWriter();
  // Serialize writes so concurrently finished window scans cannot overwrite newer snapshots.
  const persistLock = yield* Semaphore.make(1);

  // The saved cache supersedes older versions. Temp folders an aborted write left behind are
  // removed once idle for an hour, so a write in progress from another server survives.
  let supersededFilesRemoved = false;
  const removeSupersededCacheFiles = Effect.gen(function* () {
    for (const fileName of LEGACY_SCAN_CACHE_FILE_NAMES) {
      yield* fileSystem.remove(path.join(config.stateDir, fileName)).pipe(Effect.ignore);
    }
    const tempPrefixes = [SCAN_CACHE_FILE_NAME, ...LEGACY_SCAN_CACHE_FILE_NAMES].map(
      (fileName) => `${fileName}.`,
    );
    const staleBeforeMs = (yield* Clock.currentTimeMillis) - STALE_TEMP_DIRECTORY_MS;
    for (const name of yield* fileSystem.readDirectory(config.stateDir)) {
      if (!tempPrefixes.some((prefix) => name.startsWith(prefix))) continue;
      const tempPath = path.join(config.stateDir, name);
      yield* fileSystem.stat(tempPath).pipe(
        Effect.flatMap((info) => {
          const mtimeMs = Option.getOrUndefined(info.mtime)?.getTime();
          return info.type === "Directory" && mtimeMs !== undefined && mtimeMs <= staleBeforeMs
            ? fileSystem.remove(tempPath, { recursive: true })
            : Effect.void;
        }),
        Effect.ignore,
      );
    }
  }).pipe(Effect.ignore);

  // Clear dirty before encoding to retain concurrent changes; restore it on failure for retry.
  const persistCaches = Effect.gen(function* () {
    const daemonOwnsScanCache = usageDaemonOpened !== null || usageSqliteCacheHydrated;
    if (cacheDirty && !daemonOwnsScanCache) {
      cacheDirty = false;
      const snapshotFileCacheVersion = fileCacheVersion;
      yield* Effect.sync(() =>
        writeScanCache(fileCache, {
          sources: Object.fromEntries(sourceCache),
          coveredSince: Object.fromEntries(coveredSince),
        }),
      ).pipe(
        Effect.flatMap((contents) => writeCacheFile(scanCachePath, contents)),
        Effect.tap(() =>
          Effect.sync(() => {
            persistedFileCacheVersion = snapshotFileCacheVersion;
          }),
        ),
        Effect.andThen(
          Effect.suspend(() => {
            if (supersededFilesRemoved) return Effect.void;
            supersededFilesRemoved = true;
            return removeSupersededCacheFiles;
          }),
        ),
        Effect.catchCause(() =>
          Effect.sync(() => {
            cacheDirty = true;
          }),
        ),
      );
    }
    if (
      summaryCacheDirty &&
      persistedSummaries.size > 0 &&
      !daemonOwnsScanCache &&
      !cacheDirty &&
      persistedFileCacheVersion === fileCacheVersion &&
      persistedRatesVersion === ratesVersion
    ) {
      const [scanStat, ratesStat] = yield* Effect.all([
        statFingerprint(scanCachePath),
        statFingerprint(ratesCachePath),
      ]);
      // Keep summaryCacheDirty set if the scan cache snapshot is not on disk yet or drifted from
      // in-memory state, so the next flush writes both together.
      if (
        !cacheDirty &&
        persistedFileCacheVersion === fileCacheVersion &&
        persistedRatesVersion === ratesVersion &&
        scanStat.size > 0
      ) {
        summaryCacheDirty = false;
        const matchingEntries: Array<{ readonly key: string; readonly summary: UsageSummary }> = [];
        for (const [key, entry] of persistedSummaries) {
          const matches = entry.fromDisk
            ? !ratesFileUpdatedSinceBoot && !scanCacheChangedSinceBoot
            : entry.ratesVersion === ratesVersion && entry.fileCacheVersion === fileCacheVersion;
          if (matches) {
            matchingEntries.push({ key, summary: entry.summary });
          } else {
            persistedSummaries.delete(key);
          }
        }
        if (matchingEntries.length > 0) {
          const payload = {
            version: 1 as const,
            contractVersion: USAGE_CONTRACT_VERSION,
            scanCacheSize: scanStat.size,
            scanCacheMtimeMs: scanStat.mtimeMs,
            ratesCacheSize: ratesStat.size,
            ratesCacheMtimeMs: ratesStat.mtimeMs,
            entries: matchingEntries,
          };
          yield* encodePersistedSummaryCache(payload).pipe(
            Effect.flatMap((contents) => writeCacheFile(summaryCachePath, contents)),
            Effect.catchCause(() =>
              Effect.sync(() => {
                summaryCacheDirty = true;
              }),
            ),
          );
        }
      }
    }
  }).pipe(persistLock.withPermit, Effect.withSpan("UsageService.persistCaches"));

  let persistDebounceFiber: Fiber.Fiber<void> | undefined;
  const pendingPersists = new Set<Fiber.Fiber<void>>();
  const trackPersist = (effect: Effect.Effect<void>) =>
    Effect.forkDetach(effect).pipe(
      Effect.map((fiber) => {
        pendingPersists.add(fiber);
        fiber.addObserver(() => pendingPersists.delete(fiber));
        return fiber;
      }),
    );
  const writeDaemonPersistedSummaries = Effect.fn("UsageService.writeDaemonPersistedSummaries")(
    function* (persistedScanGeneration: number) {
      const entries: Array<{
        readonly key: string;
        readonly scanGeneration: number;
        readonly persistedScanGeneration: number;
        readonly ratesFingerprint: string;
        readonly scannedAtMs: number;
        readonly summary: UsageSummary;
      }> = [];
      for (const [key, entry] of daemonPersistedSummaries) {
        // A summary is durable only when the exact scan generation it was computed from has
        // reached SQLite. Older generations can never become valid after the store advances.
        if (entry.scanGeneration !== persistedScanGeneration) {
          daemonPersistedSummaries.delete(key);
          continue;
        }
        entries.push({ key, ...entry, persistedScanGeneration });
      }
      const payload = {
        version: 2 as const,
        contractVersion: USAGE_CONTRACT_VERSION,
        entries,
      };
      yield* encodeDaemonPersistedSummaryCache(payload).pipe(
        Effect.flatMap((contents) => writeCacheFile(daemonSummaryCachePath, contents)),
      );
    },
  );

  const flushUsageDaemonPersistence = Effect.suspend(() => {
    if (scanDaemon === undefined || usageDaemonOpened === null) return Effect.void;
    return scanDaemon.usageFlush().pipe(
      Effect.tap((flushed) =>
        Effect.gen(function* () {
          usageDaemonLastScanGeneration = Math.max(
            usageDaemonLastScanGeneration,
            flushed.scanGeneration,
          );
          usageDaemonOpened = {
            ...usageDaemonOpened!,
            scanGeneration: flushed.scanGeneration,
            persistedScanGeneration: flushed.persistedScanGeneration,
          };
          if (flushed.persistedScanGeneration >= usageDaemonDirtyScanGeneration) {
            usageDaemonPersistenceNeeded = false;
          }
          yield* writeDaemonPersistedSummaries(flushed.persistedScanGeneration).pipe(
            Effect.catchCause(() =>
              Effect.logWarning("usage daemon summary snapshot write failed", {
                path: daemonSummaryCachePath,
              }),
            ),
          );
        }),
      ),
      Effect.catchIf(isPooldError, (error) =>
        Effect.logError("usage daemon flush failed", { detail: error.message }),
      ),
      Effect.asVoid,
    );
  });

  const schedulePersist = Effect.suspend(() => {
    const daemonOwned = scanDaemon !== undefined && usageDaemonOpened !== null;
    const dirty = daemonOwned ? usageDaemonPersistenceNeeded : cacheDirty || summaryCacheDirty;
    if (!dirty || persistDebounceFiber !== undefined) return Effect.void;
    return Effect.forkDetach(
      Effect.sleep(Duration.millis(PERSIST_DEBOUNCE_MS)).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            persistDebounceFiber = undefined;
          }),
        ),
        Effect.andThen(trackPersist(daemonOwned ? flushUsageDaemonPersistence : persistCaches)),
        Effect.asVoid,
      ),
    ).pipe(
      Effect.map((fiber) => {
        persistDebounceFiber = fiber;
      }),
    );
  });
  const awaitProviderPersistence = Effect.forEach(
    scanReaders,
    ({ reader }) =>
      reader.awaitPersisted === undefined
        ? Effect.void
        : reader.awaitPersisted(config.stateDir).pipe(Effect.provideContext(readerContext)),
    { concurrency: "unbounded", discard: true },
  );

  const awaitPersisted = Effect.suspend(() => {
    if (scanDaemon !== undefined && usageDaemonOpened !== null) {
      return flushUsageDaemonPersistence.pipe(
        Effect.andThen(awaitProviderPersistence),
        Effect.asVoid,
      );
    }
    const waiting = persistDebounceFiber;
    persistDebounceFiber = undefined;
    return (waiting !== undefined ? Fiber.interrupt(waiting) : Effect.void).pipe(
      Effect.andThen(Fiber.awaitAll([...pendingPersists])),
      Effect.andThen(
        Effect.suspend(() =>
          cacheDirty || summaryCacheDirty
            ? trackPersist(persistCaches).pipe(Effect.flatMap(Fiber.await))
            : Effect.void,
        ),
      ),
      Effect.andThen(awaitProviderPersistence),
      Effect.asVoid,
    );
  });
  yield* Effect.addFinalizer(() => awaitPersisted);

  interface ReadFileOutcome {
    readonly records: readonly UsageRecord[];
    readonly malformedRecords: readonly number[];
    readonly cached?: CachedFile;
    readonly failed?: true;
    readonly update?: { readonly entry: CachedFile; readonly replaces: CachedFile | undefined };
  }

  /** Result shape shared by the TypeScript reader and the Rust daemon scan documents. */
  interface TranscriptParseLike {
    readonly records: readonly UsageRecord[];
    readonly tailRecords: readonly UsageRecord[];
    readonly malformedRecords: readonly number[];
    readonly position: TranscriptParsePosition;
    readonly resumed: boolean;
    /** Records were already canonicalized by in-file dedupe before crossing the wire. */
    readonly committedRecordsDeduped?: true;
  }

  /**
   * Applies one file's parse output to the scan cache, whichever engine produced it.
   * A daemon scan is always a whole-file parse (`resumed: false`), so it flows through
   * the same correction-preservation and dedupe path as a cold TypeScript parse.
   */
  const applyParsedFile = (
    size: number,
    mtimeMs: number,
    provider: UsageProviderKind,
    cached: CachedFile | undefined,
    parsed: TranscriptParseLike | null,
  ): ReadFileOutcome => {
    // A read failure is not an empty transcript: caching it under this
    // (size, mtime) would silently drop the file's usage until it changes.
    if (parsed === null)
      return {
        records: cached?.provider === provider ? [...cached.records, ...cached.tailRecords] : [],
        malformedRecords: cached?.provider === provider ? cached.malformedRecords : [],
        failed: true,
      };

    const identity = (record: UsageRecord) =>
      encodeUsageRecordKey([
        record.provider,
        record.sessionId,
        record.timestampMs,
        record.model,
        record.rateModel,
        record.totals,
        record.reportedCostUsd,
        record.dedupeKey,
      ]);
    if (!parsed.resumed && cached !== undefined && cached.provider === provider) {
      // A whole-file re-parse re-emits saved requests unresolved. Keep their saved tier
      // corrections, since the history that resolved them may no longer be available.
      // Equal requests keep their own corrections by matching occurrences in order.
      const saved = new Map<string, UsageRecord[]>();
      for (const previous of [...cached.records, ...cached.tailRecords]) {
        const corrected = correctedRecord(previous);
        const key = identity(corrected);
        const occurrences = saved.get(key);
        if (occurrences === undefined) saved.set(key, [corrected]);
        else occurrences.push(corrected);
      }
      for (const record of [...parsed.records, ...parsed.tailRecords]) {
        const corrected = saved.get(identity(record))?.shift();
        if (
          record.unresolvedServiceTierTurnId !== undefined &&
          corrected !== undefined &&
          corrected.unresolvedServiceTierTurnId === undefined
        ) {
          resolvedRecords.set(record, corrected);
        }
      }
    }
    if (parsed.resumed && cached !== undefined && cached.tailRecords.length > 0) {
      // Completing a tentative line reparses it. Reuse its saved correction only when the
      // same usage is emitted again, without putting inferred tiers in the parser state.
      const reparsed = [...parsed.records, ...parsed.tailRecords];
      for (const [index, previous] of cached.tailRecords.entries()) {
        const record = reparsed[index];
        const corrected = correctedRecord(previous);
        if (
          record?.unresolvedServiceTierTurnId !== undefined &&
          corrected.unresolvedServiceTierTurnId === undefined &&
          identity(record) === identity(corrected)
        ) {
          resolvedRecords.set(record, corrected);
        }
      }
    }
    const base = parsed.resumed && cached !== undefined ? cached.records : [];
    const records =
      parsed.committedRecordsDeduped === true && base.length === 0
        ? parsed.records
        : dedupeWithinFile([...base, ...parsed.records]);
    const tailRecords = parsed.tailRecords;

    return {
      records: tailRecords.length === 0 ? records : [...records, ...tailRecords],
      malformedRecords: parsed.malformedRecords,
      update: {
        entry: {
          size,
          mtimeMs,
          provider,
          records,
          tailRecords,
          malformedRecords: parsed.malformedRecords,
          position: parsed.position,
        },
        replaces: cached,
      },
    };
  };

  /**
   * Reads run concurrently, and the caller stores updates in walk order rather
   * than completion order: saved records of deleted transcripts aggregate in
   * cache order, where the first copy of a duplicate decides its bucket. Untraced: a scan
   * reads thousands of files, so scanTranscriptDir records the counts instead.
   */
  const readFileRecords = Effect.fnUntraced(function* (
    filePath: string,
    size: number,
    mtimeMs: number,
    provider: UsageProviderKind,
    format: TranscriptUsageFormat<unknown>,
  ): Effect.fn.Return<ReadFileOutcome> {
    const cached = fileCache.get(filePath);
    // Provider is part of the identity: if both providers were ever pointed
    // at one directory, a hit parsed by the other parser must not be reused.
    if (
      cached &&
      cached.size === size &&
      cached.mtimeMs === mtimeMs &&
      cached.provider === provider
    ) {
      return {
        records:
          cached.tailRecords.length === 0
            ? cached.records
            : [...cached.records, ...cached.tailRecords],
        malformedRecords: cached.malformedRecords,
        cached,
      };
    }

    // Only a strictly grown file may resume. Same size with a new mtime, or
    // a shrunken file, means rewritten content; re-parse it whole.
    const resumeFrom =
      cached !== undefined && cached.provider === provider && size > cached.size
        ? cached.position
        : undefined;

    const parsed = yield* Effect.promise(() => readTranscriptRecords(filePath, format, resumeFrom));
    return applyParsedFile(size, mtimeMs, provider, cached, parsed);
  });

  interface ScannedFile {
    readonly path: string;
    readonly records: readonly UsageRecord[];
    readonly malformedRecords: readonly number[];
    readonly cached?: CachedFile;
  }

  interface ScannedDir {
    readonly provider: UsageProviderKind;
    readonly dir: string;
    readonly volumeId: string;
    readonly physicalSourceId?: string;
    readonly hostId?: string;
    readonly status?: UsageSource["status"];
    readonly message?: string;
    readonly files: readonly ScannedFile[] | null;
    /** Every transcript path the walk listed, in walk order, whatever its mtime. */
    readonly walked?: readonly string[];
    readonly refreshing?: true;
  }

  type ReadTranscriptOutcome = ReadFileOutcome & { readonly path: string };

  const statFileId = (filePath: string): Promise<string | undefined> =>
    NodeFSP.stat(filePath, { bigint: true })
      .then((stats) => `${stats.dev}:${stats.ino}`)
      .catch(() => undefined);

  // A daemon scan document becomes the TypeScript reader's whole-file parse shape;
  // the scanner's position encoding is byte-compatible with the TypeScript codecs
  // (the golden corpus pins it), so injecting the host's `fileId` — which the portable
  // daemon schema deliberately omits — lets a grown file resume in either engine.
  const scanDocumentToParseLike = (
    scan: PooldClient.TranscriptScanDocument,
    fileId: string | undefined,
  ): TranscriptParseLike | null => {
    const position = scan.position;
    if (
      typeof position !== "object" ||
      position === null ||
      typeof position.resumeOffset !== "number" ||
      typeof position.guardLength !== "number" ||
      typeof position.guardHash !== "number"
    ) {
      return null;
    }
    const parsePosition = {
      ...(fileId === undefined ? {} : { fileId }),
      resumeOffset: position.resumeOffset,
      guardLength: position.guardLength,
      guardHash: position.guardHash,
      state: position.state ?? null,
    };
    const malformedRecords = scan.malformedRecords ?? [];
    const projection = scan.scanCacheProjection;
    if (projection !== undefined) {
      const committed = PooldClient.decodeScanCacheRecordRows(
        projection.committedRecords,
        projection.models,
        projection.sessions,
        scan.provider,
      );
      const tail = PooldClient.decodeScanCacheRecordRows(
        projection.tailRecords,
        projection.models,
        projection.sessions,
        scan.provider,
      );
      if (committed === null || tail === null) return null;
      return {
        records: committed as readonly UsageRecord[],
        tailRecords: tail as readonly UsageRecord[],
        malformedRecords,
        position: parsePosition,
        resumed: false,
        committedRecordsDeduped: true,
      };
    }
    if (scan.records === undefined || scan.tailRecords === undefined) return null;
    return {
      records: scan.records as readonly UsageRecord[],
      tailRecords: scan.tailRecords as readonly UsageRecord[],
      malformedRecords,
      position: parsePosition,
      resumed: false,
    };
  };

  interface DaemonScanCandidate {
    readonly index: number;
    readonly path: string;
    readonly sizeBytes: number;
  }

  const chunkDaemonScanCandidates = (candidates: readonly DaemonScanCandidate[]) => {
    const chunks: Array<readonly DaemonScanCandidate[]> = [];
    let current: DaemonScanCandidate[] = [];
    let currentBytes = 0;
    for (const candidate of candidates) {
      if (
        current.length > 0 &&
        (currentBytes + candidate.sizeBytes > DAEMON_SCAN_CHUNK_BYTES ||
          current.length >= DAEMON_SCAN_CHUNK_FILES)
      ) {
        chunks.push(current);
        current = [];
        currentBytes = 0;
      }
      current.push(candidate);
      currentBytes += candidate.sizeBytes;
    }
    if (current.length > 0) chunks.push(current);
    return chunks;
  };

  // Whole-file parses run through the scan-dedicated daemon in input order, one
  // scanBatch per chunk; any batch-level failure degrades that chunk and every
  // later chunk in the same scan to the TypeScript reader, so usage display never
  // depends on the daemon being present.
  const readTranscriptFiles = Effect.fnUntraced(function* (
    files: readonly TranscriptFile[],
    provider: UsageProviderKind,
    format: TranscriptUsageFormat<unknown>,
  ): Effect.fn.Return<readonly ReadTranscriptOutcome[]> {
    const outcomes: Array<ReadTranscriptOutcome | undefined> = Array.from({
      length: files.length,
    });

    const applyOutcome = (index: number, parsed: TranscriptParseLike | null) => {
      const file = files[index]!;
      outcomes[index] = {
        path: file.path,
        ...applyParsedFile(file.size, file.mtimeMs, provider, fileCache.get(file.path), parsed),
      };
    };

    const readWithTypescript = (
      entries: ReadonlyArray<{ readonly index: number; readonly file: TranscriptFile }>,
    ) =>
      Effect.forEach(
        entries,
        ({ index, file }) =>
          readFileRecords(file.path, file.size, file.mtimeMs, provider, format).pipe(
            Effect.map((result) => {
              outcomes[index] = { path: file.path, ...result };
            }),
          ),
        { concurrency: TRANSCRIPT_READ_CONCURRENCY, discard: true },
      );

    const tsFiles: Array<{ readonly index: number; readonly file: TranscriptFile }> = [];
    const daemonCandidates: DaemonScanCandidate[] = [];
    const daemonSupported = scanDaemon !== undefined && DAEMON_SCAN_PROVIDERS.has(provider);
    for (const [index, file] of files.entries()) {
      const cached = fileCache.get(file.path);
      const hit =
        cached !== undefined &&
        cached.size === file.size &&
        cached.mtimeMs === file.mtimeMs &&
        cached.provider === provider;
      // Compressed archives never resume in either engine, and a file that only grew
      // keeps the cheap incremental TypeScript resume; everything else needing a
      // whole-file parse is what the daemon parallelizes.
      const resumable =
        !hit &&
        cached !== undefined &&
        cached.provider === provider &&
        file.size > cached.size &&
        !file.path.endsWith(".jsonl.zst");
      if (!hit && !resumable && daemonSupported) {
        daemonCandidates.push({ index, path: file.path, sizeBytes: file.size });
      } else {
        tsFiles.push({ index, file });
      }
    }

    const scanWithDaemon = Effect.fnUntraced(function* () {
      if (daemonCandidates.length === 0 || scanDaemon === undefined) return;
      const daemon = scanDaemon;
      // Provider membership in DAEMON_SCAN_PROVIDERS is exactly the scan wire union.
      const scanProvider = provider as PooldClient.ScanProvider;
      const scanCapabilities = yield* daemon.capabilities.pipe(
        Effect.orElseSucceed(() => [] as readonly string[]),
      );
      const scanAvailable = scanCapabilities.includes("scan");
      const scanResponseMode: PooldClient.ScanResponseMode = scanCapabilities.includes("scan-cache")
        ? "scanCache"
        : "full";
      if (!scanAvailable) {
        // Scanning degrades to the correct TypeScript baseline either way, so this
        // must not spam per cycle — but a daemon that never offers scanning silently
        // negates the feature, so say it once per service instance.
        if (!scanUnavailableLogged) {
          scanUnavailableLogged = true;
          yield* Effect.logWarning(
            "Transcript scan daemon does not offer scanning; using the TypeScript reader",
          );
        }
        yield* readWithTypescript(
          daemonCandidates.map((candidate) => ({
            index: candidate.index,
            file: files[candidate.index]!,
          })),
        );
        return;
      }

      let daemonBroken = false;
      yield* Effect.forEach(
        chunkDaemonScanCandidates(daemonCandidates),
        Effect.fnUntraced(function* (chunk) {
          const fallbackEntries = chunk.map((candidate) => ({
            index: candidate.index,
            file: files[candidate.index]!,
          }));
          if (daemonBroken) {
            yield* readWithTypescript(fallbackEntries);
            return;
          }
          const batch = yield* daemon
            .scanBatch({
              paths: chunk.map((candidate) => candidate.path),
              provider: scanProvider,
              responseMode: scanResponseMode,
            })
            .pipe(
              Effect.catch((error) => {
                daemonBroken = true;
                return Effect.logWarning(
                  "Transcript scan daemon unavailable; falling back to the TypeScript reader",
                  { detail: error.message },
                ).pipe(Effect.as(null));
              }),
            );
          // Results are exactly in input order; a length or path mismatch means the
          // daemon cannot be reasoned about, so the whole chunk degrades.
          const ordered =
            batch !== null &&
            batch.results.length === chunk.length &&
            batch.results.every((result, at) => result.path === chunk[at]?.path);
          if (!ordered) {
            if (batch !== null) {
              daemonBroken = true;
              yield* Effect.logWarning(
                "Transcript scan daemon returned results out of order; falling back to the TypeScript reader",
              );
            }
            yield* readWithTypescript(fallbackEntries);
            return;
          }
          const fileIds = yield* Effect.promise(() =>
            Promise.all(
              batch.results.map((result) =>
                result.status === "ok" ? statFileId(result.path) : Promise.resolve(undefined),
              ),
            ),
          );
          for (const [at, result] of batch.results.entries()) {
            const candidate = chunk[at]!;
            applyOutcome(
              candidate.index,
              result.status === "ok"
                ? scanDocumentToParseLike(result.scan, fileIds[at])
                : // A per-file error is a failed read, not an empty transcript; the
                  // cached copy, when any, keeps covering this file until it changes.
                  null,
            );
          }
        }),
        { concurrency: DAEMON_SCAN_BATCH_CONCURRENCY, discard: true },
      );
    });

    yield* Effect.all([readWithTypescript(tsFiles), scanWithDaemon()], {
      concurrency: "unbounded",
      discard: true,
    });
    return outcomes as readonly ReadTranscriptOutcome[];
  });

  const scanTranscriptDir = Effect.fn("UsageService.scanTranscriptDir")(function* (
    source: TranscriptSource,
    windowStartMs: number,
    fromMemory: boolean,
  ) {
    const { provider, format, dir, volumeId, physicalSourceId, fileName } = source;
    const identity = {
      provider,
      dir,
      volumeId,
      ...(physicalSourceId === undefined ? {} : { physicalSourceId }),
    };
    const exists = yield* fileSystem
      .exists(dir)
      .pipe(Effect.catchCause(() => Effect.succeed(false)));
    if (!exists) {
      cover(source, windowStartMs);
      recordFullScan(source, windowStartMs, yield* Clock.currentTimeMillis);
      return { ...identity, files: null } satisfies ScannedDir;
    }
    // scanSummary aggregates the saved files, as it does for a deleted directory.
    if (fromMemory) return { ...identity, files: [] } satisfies ScannedDir;
    const { files, walked, failedPaths } = yield* Effect.promise(() =>
      listTranscriptFiles(dir, windowStartMs, fileName === undefined ? undefined : { fileName }),
    );
    const read = yield* readTranscriptFiles(files, provider, format);
    const parsedFiles: ScannedFile[] = read.map(
      ({ path, records, malformedRecords, cached, update }) => {
        if (update === undefined) {
          return cached === undefined
            ? { path, records, malformedRecords }
            : { path, records, malformedRecords, cached };
        }
        // A scan of another window may have cached its own read of this file
        // meanwhile. Then keep whichever read saw the later file, so a slower
        // scan never replaces newer usage with older.
        const current = fileCache.get(path);
        if (
          current === update.replaces ||
          current === undefined ||
          isLaterRead(update.entry, current)
        ) {
          const stored: CachedFile = {
            ...update.entry,
            records: correctedBatch(update.entry.records),
            tailRecords: correctedBatch(update.entry.tailRecords),
          };
          setFileCache(path, stored);
          cacheDirty = true;
          return { path, records, malformedRecords, cached: stored };
        }
        return { path, records, malformedRecords };
      },
    );
    const livePaths = new Set(files.map((file) => file.path));
    for (const file of read) {
      if (file.failed || !file.path.endsWith(".jsonl.zst")) continue;
      const originalPath = file.path.slice(0, -4);
      // A successfully read archive replaces the original's saved records and diagnostics.
      if (!livePaths.has(originalPath) && deleteFileCache(originalPath)) cacheDirty = true;
    }
    const unread = failedPaths + read.filter((file) => file.failed).length;
    if (unread === 0) {
      cover(source, windowStartMs);
      recordFullScan(source, windowStartMs, yield* Clock.currentTimeMillis);
    }
    yield* Effect.annotateCurrentSpan({
      "usage.files": files.length,
      "usage.files_parsed": read.filter((file) => file.update !== undefined).length,
    });
    return {
      ...identity,
      files: parsedFiles,
      walked,
      ...(unread > 0
        ? {
            status: "partial",
            message: `${unread} transcript path(s) could not be read; usage may be incomplete.`,
          }
        : {}),
    } satisfies ScannedDir;
  });

  const collectDirs = Effect.fn("UsageService.collectDirs")(function* (
    { dirs, pending }: Effect.Success<ReturnType<typeof resolveTranscriptDirs>>,
    windowStartMs: number,
    settings: ServerSettingsValue,
    retentionCutoffMs: number,
    awaitRefresh: boolean,
    transcriptsFromMemory: boolean,
    scansFromMemory: boolean,
    startedAtMs: number,
    maxStaleMs: number | undefined,
  ) {
    let oldestReusedScanAtMs = startedAtMs;
    const scanReadersCouldReuse =
      !scansFromMemory &&
      maxStaleMs !== undefined &&
      maxStaleMs > 0 &&
      lastScanReaderFreshAtMs > 0 &&
      startedAtMs - lastScanReaderFreshAtMs <= maxStaleMs;
    if (scanReadersCouldReuse && lastScanReaderFreshAtMs < oldestReusedScanAtMs) {
      oldestReusedScanAtMs = lastScanReaderFreshAtMs;
    }

    const scans = Effect.forEach(
      scanReaders,
      ({ driver, reader }) =>
        usageInstances(driver, settings).pipe(
          Effect.flatMap((instances) =>
            reader.scan({
              instances,
              settings,
              windowStartMs,
              retentionCutoffMs,
              awaitRefresh,
              fromMemory: scansFromMemory,
              ...(scanReadersCouldReuse && maxStaleMs !== undefined ? { maxStaleMs } : {}),
              stateDir: config.stateDir,
            }),
          ),
          Effect.flatMap((sources) =>
            Effect.forEach(sources, ({ volumeId, ...source }) =>
              Effect.map(
                // A reader's own volumeId names a remote account, not a local directory.
                volumeId === undefined
                  ? Effect.all([
                      Effect.promise(() => readDirectoryVolumeId(source.dir)),
                      physicalSourceId(source.dir),
                    ])
                  : Effect.succeed<[string, string | undefined]>([volumeId, undefined]),
                ([resolved, sourceId]): ScannedDir => ({
                  ...source,
                  files: source.files?.map((file) => ({ ...file, malformedRecords: [] })) ?? null,
                  provider: reader.provider,
                  volumeId: resolved,
                  ...(sourceId === undefined ? {} : { physicalSourceId: sourceId }),
                }),
              ),
            ),
          ),
          Effect.provideContext(readerContext),
        ),
      { concurrency: "unbounded" },
    );

    // Scan independent transcript directories concurrently with bounded concurrency; Effect.forEach preserves order.
    const [transcripts, scanDirs] = yield* Effect.all(
      [
        Effect.forEach(
          dirs,
          (dir) => {
            const freshAt =
              !transcriptsFromMemory &&
              maxStaleMs !== undefined &&
              maxStaleMs > 0 &&
              !dirs.some(
                (other) =>
                  other.provider !== dir.provider &&
                  (isWithinDirectory(other.dir, dir.dir) || isWithinDirectory(dir.dir, other.dir)),
              )
                ? freshFullScanAtMs(dir, windowStartMs, startedAtMs, maxStaleMs)
                : undefined;
            if (freshAt !== undefined && freshAt < oldestReusedScanAtMs) {
              oldestReusedScanAtMs = freshAt;
            }
            return scanTranscriptDir(
              dir,
              windowStartMs,
              transcriptsFromMemory || freshAt !== undefined,
            );
          },
          { concurrency: TRANSCRIPT_DIR_CONCURRENCY },
        ),
        scans,
      ],
      { concurrency: "unbounded" },
    );
    const flattenedScanDirs = scanDirs.flat();
    if (
      !scansFromMemory &&
      !scanReadersCouldReuse &&
      !flattenedScanDirs.some(
        (source) =>
          source.refreshing === true || source.status === "partial" || source.status === "failed",
      )
    ) {
      lastScanReaderFreshAtMs = Math.max(lastScanReaderFreshAtMs, startedAtMs);
    }
    const scanned: readonly ScannedDir[] = [...transcripts, ...pending, ...flattenedScanDirs];
    return { scanned, effectiveScannedAtMs: oldestReusedScanAtMs };
  });

  const summaryCache = new Map<
    string,
    { readonly summary: UsageSummary; readonly scannedAtMs: number }
  >();

  const summaryCacheKey = (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    ratesVer: number,
    cacheVer: number,
  ) =>
    JSON.stringify([
      input.timeZone,
      input.sinceDay,
      input.untilDay,
      input.resolution ?? "day",
      input.sinceTime ?? null,
      input.untilTime ?? null,
      input.modelFilter ?? null,
      settings,
      ratesVer,
      cacheVer,
    ]);

  const rememberSummary = (key: string, summary: UsageSummary, scannedAtMs: number) => {
    if (summaryCache.has(key)) summaryCache.delete(key);
    summaryCache.set(key, { summary, scannedAtMs });
    if (summaryCache.size > SUMMARY_CACHE_CAPACITY) {
      const oldest = summaryCache.keys().next().value;
      if (oldest !== undefined) summaryCache.delete(oldest);
    }
  };

  let usageDaemonConfiguredKey: string | null = null;
  let usageDaemonRatesSentKey: string | null = null;
  let usageDaemonLastScanGeneration = 0;
  const daemonCorrectionSpeeds = new Map<string, "standard" | "fast" | "ultrafast">();
  const usageEnginePreference =
    hostEnvironment.STEGO_USAGE_ENGINE?.trim().toLowerCase() ?? "daemon";

  interface DaemonRecordRef {
    readonly sourceKey: string;
    readonly path: string;
    readonly stream: "committed" | "tail";
    readonly ordinal: number;
    readonly occurrence: number;
    readonly identityJson: string;
    readonly sessionId: string;
    readonly nativeTurnId: string;
    readonly model: string;
  }

  const pooldErrorTags = new Set([
    "PooldBinaryUnsupported",
    "PooldBinaryNotFound",
    "PooldBinaryNotExecutable",
    "PooldSpawnFailed",
    "PooldHandshakeTimedOut",
    "PooldRequestTimedOut",
    "PooldProtocolMismatch",
    "PooldUnexpectedResponse",
    "PooldDecodeFailed",
    "PooldCommandFailed",
    "PooldDaemonError",
    "PooldExited",
    "PooldStreamClosed",
  ]);
  const isPooldError = (error: unknown): error is PooldClient.PooldClientError =>
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    pooldErrorTags.has(String((error as { readonly _tag: unknown })._tag));

  const encodeExternalRecords = (records: readonly UsageRecord[]) => {
    const models: string[] = [];
    const sessions: string[] = [];
    const modelIndexes = new Map<string, number>();
    const sessionIndexes = new Map<string, number>();
    const intern = (value: string, values: string[], indexes: Map<string, number>) => {
      const existing = indexes.get(value);
      if (existing !== undefined) return existing;
      const index = values.length;
      values.push(value);
      indexes.set(value, index);
      return index;
    };
    const speedIndexes = { standard: 0, fast: 1, ultrafast: 2 } as const;
    const rows = records.map((record) => {
      const row: Array<number | string | null> = [
        record.timestampMs,
        intern(record.model, models, modelIndexes),
        intern(record.sessionId, sessions, sessionIndexes),
        record.totals.uncachedInputTokens,
        record.totals.cachedInputTokens,
        record.totals.cacheCreationTokens,
        record.totals.outputTokens,
        record.totals.reasoningTokens,
        record.dedupeKey,
        record.reportedCostUsd,
        speedIndexes[record.speed],
        0,
      ];
      let flags = 0;
      if (record.rateModel !== undefined) {
        flags |= 1;
        row.push(intern(record.rateModel, models, modelIndexes));
      }
      if (record.cacheCreation1hTokens !== undefined) {
        flags |= 2;
        row.push(record.cacheCreation1hTokens);
      }
      if (record.modelCalls !== undefined) {
        flags |= 4;
        row.push(record.modelCalls);
      }
      if (record.unresolvedServiceTierTurnId !== undefined) {
        flags |= 8;
        row.push(record.unresolvedServiceTierTurnId);
      }
      row[11] = flags;
      return row;
    });
    return { models, sessions, rows };
  };

  const externalSourceWire = (source: ScannedDir, ordinal: number): Record<string, unknown> => ({
    ordinal,
    provider: source.provider,
    dir: source.dir,
    volumeId: source.volumeId,
    ...(source.physicalSourceId === undefined ? {} : { physicalSourceId: source.physicalSourceId }),
    ...(source.hostId === undefined ? {} : { hostId: source.hostId }),
    ...(source.status === undefined ? {} : { status: source.status }),
    ...(source.message === undefined || source.message === null ? {} : { message: source.message }),
    ...(source.refreshing === true ? { refreshing: true } : {}),
    files:
      source.files === null
        ? null
        : source.files.map((file) => {
            const encoded = encodeExternalRecords(file.records);
            return {
              path: file.path,
              models: encoded.models,
              sessions: encoded.sessions,
              records: encoded.rows,
            };
          }),
  });

  const collectScanKindDirs = Effect.fn("UsageService.collectScanKindDirs")(function* (
    windowStartMs: number,
    settings: ServerSettingsValue,
    retentionCutoffMs: number,
    awaitRefresh: boolean,
    scansFromMemory: boolean,
    startedAtMs: number,
    maxStaleMs: number | undefined,
  ) {
    let oldestReusedScanAtMs = startedAtMs;
    const scanReadersCouldReuse =
      !scansFromMemory &&
      maxStaleMs !== undefined &&
      maxStaleMs > 0 &&
      lastScanReaderFreshAtMs > 0 &&
      startedAtMs - lastScanReaderFreshAtMs <= maxStaleMs;
    if (scanReadersCouldReuse && lastScanReaderFreshAtMs < oldestReusedScanAtMs) {
      oldestReusedScanAtMs = lastScanReaderFreshAtMs;
    }
    const scanDirs = yield* Effect.forEach(
      scanReaders,
      ({ driver, reader }) =>
        usageInstances(driver, settings).pipe(
          Effect.flatMap((instances) =>
            reader.scan({
              instances,
              settings,
              windowStartMs,
              retentionCutoffMs,
              awaitRefresh,
              fromMemory: scansFromMemory,
              ...(scanReadersCouldReuse && maxStaleMs !== undefined ? { maxStaleMs } : {}),
              stateDir: config.stateDir,
            }),
          ),
          Effect.flatMap((sources) =>
            Effect.forEach(sources, ({ volumeId, ...source }) =>
              Effect.map(
                volumeId === undefined
                  ? Effect.all([
                      Effect.promise(() => readDirectoryVolumeId(source.dir)),
                      physicalSourceId(source.dir),
                    ])
                  : Effect.succeed<[string, string | undefined]>([volumeId, undefined]),
                ([resolved, sourceId]): ScannedDir => ({
                  ...source,
                  files: source.files?.map((file) => ({ ...file, malformedRecords: [] })) ?? null,
                  provider: reader.provider,
                  volumeId: resolved,
                  ...(sourceId === undefined ? {} : { physicalSourceId: sourceId }),
                }),
              ),
            ),
          ),
          Effect.provideContext(readerContext),
        ),
      { concurrency: "unbounded" },
    );
    const flattened = scanDirs.flat();
    if (
      !scansFromMemory &&
      !scanReadersCouldReuse &&
      !flattened.some(
        (source) =>
          source.refreshing === true || source.status === "partial" || source.status === "failed",
      )
    ) {
      lastScanReaderFreshAtMs = Math.max(lastScanReaderFreshAtMs, startedAtMs);
    }
    return { scanDirs: flattened, effectiveScannedAtMs: oldestReusedScanAtMs };
  });

  const correctionMemoryKey = (recordRef: DaemonRecordRef) =>
    `${recordRef.stream}\0${recordRef.occurrence}\0${recordRef.identityJson}`;

  const syntheticRecordForRef = (recordRef: DaemonRecordRef): UsageRecord | null => {
    try {
      const identity = JSON.parse(recordRef.identityJson) as readonly [
        UsageProviderKind,
        string,
        number,
        string,
        string | undefined,
        UsageRecord["totals"],
        number | null,
        string | null,
      ];
      return {
        provider: identity[0],
        sessionId: identity[1],
        timestampMs: identity[2],
        model: identity[3],
        ...(identity[4] === undefined ? {} : { rateModel: identity[4] }),
        totals: identity[5],
        reportedCostUsd: identity[6],
        dedupeKey: identity[7],
        speed: "standard",
        unresolvedServiceTierTurnId: recordRef.nativeTurnId,
      };
    } catch {
      return null;
    }
  };

  const resolveDaemonServiceTierCorrections = Effect.fn(
    "UsageService.resolveDaemonServiceTierCorrections",
  )(function* (references: readonly DaemonRecordRef[], fromMemory: boolean) {
    if (references.length === 0 || fromMemory) return [];
    const corrections: Array<{
      readonly recordRef: DaemonRecordRef;
      readonly speed: "standard" | "fast" | "ultrafast";
    }> = [];
    const unresolved: Array<{ readonly recordRef: DaemonRecordRef; readonly record: UsageRecord }> =
      [];
    for (const recordRef of references) {
      const remembered = daemonCorrectionSpeeds.get(correctionMemoryKey(recordRef));
      if (remembered !== undefined) {
        corrections.push({ recordRef, speed: remembered });
        continue;
      }
      const record = syntheticRecordForRef(recordRef);
      if (record !== null) unresolved.push({ recordRef, record });
    }
    if (unresolved.length > 0) {
      const codexReader = transcriptReaders.find(
        ({ reader }) => reader.provider === "codex",
      )?.reader;
      if (codexReader?.resolveServiceTiers !== undefined) {
        const records = unresolved.map(({ record }) => record);
        const resolved = yield* codexReader
          .resolveServiceTiers(records)
          .pipe(Effect.provideContext(readerContext));
        for (const [index, item] of unresolved.entries()) {
          const speed = resolved.get(records[index]!);
          if (speed === undefined) continue;
          daemonCorrectionSpeeds.set(correctionMemoryKey(item.recordRef), speed);
          corrections.push({ recordRef: item.recordRef, speed });
        }
      }
    }
    return corrections;
  });

  const orderedDaemonBucket = (bucket: UsageSummary["buckets"][number]) => ({
    day: bucket.day,
    ...(bucket.hourStart === undefined ? {} : { hourStart: bucket.hourStart }),
    provider: bucket.provider,
    model: bucket.model,
    ...(bucket.sourcePath === undefined ? {} : { sourcePath: bucket.sourcePath }),
    totals: {
      uncachedInputTokens: bucket.totals.uncachedInputTokens,
      cachedInputTokens: bucket.totals.cachedInputTokens,
      cacheCreationTokens: bucket.totals.cacheCreationTokens,
      outputTokens: bucket.totals.outputTokens,
      reasoningTokens: bucket.totals.reasoningTokens,
    },
    costUsd: bucket.costUsd,
    cacheSavingsUsd: bucket.cacheSavingsUsd,
    ...(bucket.categoryCostUsd === undefined
      ? {}
      : {
          categoryCostUsd: {
            input: bucket.categoryCostUsd.input,
            cacheRead: bucket.categoryCostUsd.cacheRead,
            cacheWrite: bucket.categoryCostUsd.cacheWrite,
            output: bucket.categoryCostUsd.output,
          },
        }),
    ...(bucket.fastCostUsd === undefined ? {} : { fastCostUsd: bucket.fastCostUsd }),
    ...(bucket.ultrafastCostUsd === undefined ? {} : { ultrafastCostUsd: bucket.ultrafastCostUsd }),
    ...(bucket.speedPremiumUsd === undefined ? {} : { speedPremiumUsd: bucket.speedPremiumUsd }),
    costSource: bucket.costSource,
    records: bucket.records,
    unpricedRecords: bucket.unpricedRecords,
    unpricedTokens: bucket.unpricedTokens,
    sessions: bucket.sessions,
  });

  const scanSummaryLegacy = Effect.fn("UsageService.scanSummaryLegacy")(function* (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    provisional: boolean,
  ) {
    if (input.sinceDay > input.untilDay) {
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: `sinceDay '${input.sinceDay}' is after untilDay '${input.untilDay}'`,
      });
    }

    let hourlyWindow: { readonly sinceTimeMs: number; readonly untilTimeMs: number } | null = null;
    if (input.resolution === "hour") {
      const sinceTime =
        input.sinceTime === undefined ? Option.none() : DateTime.make(input.sinceTime);
      const untilTime =
        input.untilTime === undefined ? Option.none() : DateTime.make(input.untilTime);
      if (Option.isNone(sinceTime) || Option.isNone(untilTime)) {
        return yield* new UsageReadError({
          reason: "invalidWindow",
          detail: "Hourly usage requires valid sinceTime and untilTime instants",
        });
      }
      const sinceTimeMs = DateTime.toEpochMillis(sinceTime.value);
      const untilTimeMs = DateTime.toEpochMillis(untilTime.value);
      const durationMs = untilTimeMs - sinceTimeMs;
      if (durationMs <= 0 || durationMs > MAX_HOURLY_WINDOW_MS) {
        return yield* new UsageReadError({
          reason: "invalidWindow",
          detail: "Hourly usage window must be greater than zero and at most 24 hours",
        });
      }
      hourlyWindow = { sinceTimeMs, untilTimeMs };
    }

    const startedAtMs = yield* Clock.currentTimeMillis;

    const windowStart = DateTime.make(`${input.sinceDay}T00:00:00Z`);
    if (Option.isNone(windowStart)) {
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: `sinceDay '${input.sinceDay}' is not a valid date`,
      });
    }

    // On a restarted server before the large scan cache is parsed, answer a provisional daily
    // read straight from the persisted summary snapshot (validated against scan/rates cache stat)
    // and warm the raw caches in the background for the follow-up exact scan.
    if (provisional && input.resolution !== "hour" && !scanCacheLoaded) {
      yield* ensurePersistedSummariesLoaded;
      const saved = persistedSummaries.get(persistedSummaryKey(input, settings))?.summary;
      if (saved !== undefined && persistedSummaryMeta !== null) {
        const [scanStat, ratesStat] = yield* Effect.all([
          statFingerprint(scanCachePath),
          statFingerprint(ratesCachePath),
        ]);
        if (
          scanStat.size > 0 &&
          scanStat.size === persistedSummaryMeta.scanCacheSize &&
          scanStat.mtimeMs === persistedSummaryMeta.scanCacheMtimeMs &&
          ratesStat.size === persistedSummaryMeta.ratesCacheSize &&
          ratesStat.mtimeMs === persistedSummaryMeta.ratesCacheMtimeMs
        ) {
          const countedSources = new Set<string>();
          for (const bucket of saved.buckets) {
            countedSources.add(`${bucket.provider}\0${bucket.sourcePath ?? ""}`);
          }
          let markedRefreshing = false;
          const markedSources = saved.sources.map((source) => {
            const hasBuckets =
              countedSources.has(
                `${source.fingerprint.provider}\0${source.fingerprint.resolvedHomePath}`,
              ) || countedSources.has(`${source.fingerprint.provider}\0`);
            if (hasBuckets) {
              markedRefreshing = true;
              return { ...source, refreshing: true as const };
            }
            return source;
          });
          if (markedRefreshing) {
            yield* Effect.all([ensureScanCacheLoaded, loadSavedRates], { concurrency: 2 }).pipe(
              Effect.forkIn(serviceScope),
            );
            const finishedAtMs = yield* Clock.currentTimeMillis;
            // readAt stays the scan time: clients let the newest read win when two servers share a directory.
            return {
              summary: {
                ...saved,
                sources: markedSources,
                scanDurationMs: Math.max(0, finishedAtMs - startedAtMs),
                revision: saved.revision ?? computeUsageSummaryRevision(input, saved.buckets),
              },
              fromMemory: true,
            };
          }
        }
      }
    }

    yield* ensureScanCacheLoaded;
    const maxStaleMs = provisional ? undefined : input.maxStaleMs;
    if (maxStaleMs !== undefined && maxStaleMs > 0) {
      yield* loadSavedRates;
      const cachedSummary = summaryCache.get(
        summaryCacheKey(input, settings, ratesVersion, fileCacheVersion),
      );
      if (cachedSummary !== undefined && startedAtMs - cachedSummary.scannedAtMs <= maxStaleMs) {
        return {
          summary: { ...cachedSummary.summary, scanDurationMs: 0 },
          fromMemory: false,
        };
      }
    }

    const windowStartMs =
      (hourlyWindow?.sinceTimeMs ?? DateTime.toEpochMillis(windowStart.value)) - MTIME_SLACK_MS;

    const retentionCutoffMs =
      settings.usageHistoryRetentionDays === "unlimited"
        ? 0
        : Math.max(0, startedAtMs - settings.usageHistoryRetentionDays * 24 * 60 * 60 * 1000);

    const inWindow = usageTimestampFilter({ ...input, ...hourlyWindow });
    const windowEndMs =
      hourlyWindow?.untilTimeMs ??
      Date.parse(`${input.untilDay}T00:00:00Z`) + 86400000 + MTIME_SLACK_MS;
    const strictTzMarginMs = 15 * 60 * 60 * 1000;
    const strictWindowMinMs =
      hourlyWindow?.sinceTimeMs ?? Date.parse(`${input.sinceDay}T00:00:00Z`) + strictTzMarginMs;
    const strictWindowMaxMs =
      hourlyWindow !== null
        ? hourlyWindow.untilTimeMs - 1
        : Date.parse(`${input.untilDay}T00:00:00Z`) + 86400000 - strictTzMarginMs;

    const awaitRefresh = input.awaitRefresh === true;
    const collect = Effect.gen(function* () {
      const resolved = yield* resolveTranscriptDirs(settings, retentionCutoffMs, awaitRefresh).pipe(
        Effect.provideContext(readerContext),
      );
      // A window no complete scan has read would show partial totals, so every directory must cover it.
      // Saved files are keyed by path, so two providers reading one directory keep only one parse.
      const fromMemory =
        provisional &&
        resolved.dirs.length > 0 &&
        new Set(resolved.dirs.map((source) => source.dir)).size === resolved.dirs.length &&
        resolved.dirs.every(
          (source) => (coveredSince.get(coverageKey(source)) ?? Infinity) <= windowStartMs,
        );
      const [, collected] = yield* Effect.all(
        [
          fromMemory ? loadSavedRates : provisional ? ensureRates(false) : Effect.void,
          collectDirs(
            resolved,
            windowStartMs,
            settings,
            retentionCutoffMs,
            awaitRefresh,
            fromMemory,
            provisional,
            startedAtMs,
            maxStaleMs,
          ),
        ],
        { concurrency: 2 },
      );
      return {
        scannedDirs: collected.scanned,
        effectiveScannedAtMs: collected.effectiveScannedAtMs,
        fromMemory,
      };
    });
    const [{ scannedDirs, effectiveScannedAtMs, fromMemory }] = yield* Effect.all(
      [collect, provisional ? Effect.void : ensureRates(false)],
      { concurrency: 2 },
    );

    const priceOverrides = createOverrideRateTable(settings.usagePriceOverrides);
    const modelAliases = resolveModelAliases(settings.usageModelAliases);
    const sources: UsageSource[] = [];
    const isDaily = input.resolution !== "hour";

    // Deleted transcripts' saved usage still aggregates and deduplicates normally.
    const retainedSinceMs = Math.max(windowStartMs, retentionCutoffMs);
    // Saved paths are files below a scanned root, so their folder decides; folders repeat thousands of times.
    const withinDir = (dir: string) => {
      const foldersWithin = new Map<string, boolean>();
      return (filePath: string) => {
        const folder = path.dirname(filePath);
        let within = foldersWithin.get(folder);
        if (within === undefined) {
          within = isWithinDirectory(folder, dir);
          foldersWithin.set(folder, within);
        }
        return within;
      };
    };

    interface DirFileEntry extends ScannedFile {
      readonly preFiltered: boolean;
    }

    const filesByDir: DirFileEntry[][] = scannedDirs.map(({ provider, dir, files }) => {
      const retainedFiles: ScannedFile[] = [...(files ?? [])];
      if (transcriptFormats.has(provider)) {
        const livePaths = new Set(retainedFiles.map((file) => file.path));
        const isRetained = withinDir(dir);
        for (const [filePath, entry] of fileCache) {
          if (
            entry.provider !== provider ||
            entry.mtimeMs < retainedSinceMs ||
            livePaths.has(filePath) ||
            !isRetained(filePath)
          )
            continue;
          retainedFiles.push({
            path: filePath,
            records:
              entry.tailRecords.length === 0
                ? entry.records
                : [...entry.records, ...entry.tailRecords],
            malformedRecords: entry.malformedRecords,
            cached: entry,
          });
        }
      }
      const kept: DirFileEntry[] = [];
      for (const file of retainedFiles) {
        if (isDaily && file.cached !== undefined) {
          const meta = getFileMeta(file.cached);
          if (
            !meta.hasDedupeKey &&
            (meta.maxTimestampMs < windowStartMs || meta.minTimestampMs > windowEndMs)
          ) {
            const malformed =
              file.malformedRecords.length === 0 ? [] : file.malformedRecords.filter(inWindow);
            if (malformed.length > 0) {
              kept.push({
                path: file.path,
                records: [],
                malformedRecords: malformed,
                preFiltered: true,
              });
            }
            continue;
          }
          if (isIsolatedCachedFile(file.cached)) {
            kept.push({ ...file, preFiltered: false });
            continue;
          }
        }
        // A keyed copy outside the window still claims its key, so a later copy is not counted.
        const records = file.records.filter(
          (record) => record.dedupeKey !== null || inWindow(record.timestampMs),
        );
        const malformedRecords =
          file.malformedRecords.length === 0 ? [] : file.malformedRecords.filter(inWindow);
        if (records.length > 0 || malformedRecords.length > 0) {
          kept.push({ ...file, records, malformedRecords, preFiltered: true });
        }
      }
      return kept;
    });
    // Usage two transcripts share counts in the first one, so saved files take the order an exact
    // scan reads them in: walked files in walk order, then the directory's deleted files.
    for (const { provider, dir, walked } of fromMemory ? [] : scannedDirs) {
      if (walked === undefined) continue;
      const within = withinDir(dir);
      const saved = [...fileCache.keys()];
      const members = new Set(
        saved.filter(
          (filePath) => fileCache.get(filePath)!.provider === provider && within(filePath),
        ),
      );
      if (members.size < 2) continue;
      const listed = new Set(walked);
      const target = [
        ...walked.filter((filePath) => members.has(filePath)),
        ...saved.filter((filePath) => members.has(filePath) && !listed.has(filePath)),
      ];
      let next = 0;
      const ordered = saved.map((filePath) => (members.has(filePath) ? target[next++]! : filePath));
      if (ordered.every((filePath, index) => filePath === saved[index])) continue;
      const entries = new Map(fileCache);
      fileCache.clear();
      for (const filePath of ordered) fileCache.set(filePath, entries.get(filePath)!);
      fileCacheVersion += 1;
      if (scanCacheLoaded) scanCacheChangedSinceBoot = true;
      cacheDirty = true;
    }

    // The models priced below, as UsageAggregator resolves them: an alias replaces rateModel.
    const rateModels = new Set<string>();
    const addRateModel = (rawModel: string, rateModel: string | undefined) => {
      const alias = modelAliases.get(rawModel);
      const model = alias ?? rawModel;
      if (priceOverrides.has(model.trim())) return;
      rateModels.add(alias === undefined ? (rateModel ?? model) : model);
    };
    for (const files of filesByDir) {
      for (const file of files) {
        if (
          file.cached !== undefined &&
          !file.preFiltered &&
          !getFileMeta(file.cached).hasUnresolvedTier
        ) {
          const meta = getFileMeta(file.cached);
          if (
            meta.allHaveDedupeKey ||
            (meta.minTimestampMs >= strictWindowMinMs && meta.maxTimestampMs <= strictWindowMaxMs)
          ) {
            for (const item of meta.models) addRateModel(item.model, item.rateModel);
            continue;
          }
          for (const record of file.records) {
            if (record.dedupeKey !== null || inWindow(record.timestampMs)) {
              addRateModel(record.model, record.rateModel);
            }
          }
          continue;
        }
        for (const record of file.records) addRateModel(record.model, record.rateModel);
      }
    }
    // Capture fileCacheVersion before refreshForUnlistedModels or resolveServiceTiers can yield
    // to concurrent scans that replace collected file snapshots.
    let scanFileCacheVersion = fileCacheVersion;
    // A saved answer prices with saved rates and the full scan after it refetches.
    if (!fromMemory) yield* refreshForUnlistedModels(rateModels);

    // Snapshot rates and pricing metadata together before resolveServiceTiers can yield to a concurrent refresh.
    const scanRates = rates;
    const scanRatesVersion = ratesVersion;
    const summaryPricing = pricing();
    const rateModelResolver = (provider: UsageProviderKind, model: string) =>
      providerRateModels.get(provider)?.(model);

    const aggregator = new UsageAggregator({
      timeZone: input.timeZone,
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      resolution: input.resolution ?? "day",
      ...hourlyWindow,
      rates: scanRates,
      priceOverrides,
      modelAliases,
      rateModel: rateModelResolver,
      ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
    });

    let resolvedAny = false;
    for (const { reader } of transcriptReaders) {
      if (reader.resolveServiceTiers === undefined || fromMemory) continue;
      const pending = new Set<UsageRecord>();
      for (const [index, files] of filesByDir.entries()) {
        if (scannedDirs[index]?.provider !== reader.provider) continue;
        for (const file of files) {
          if (file.cached !== undefined && !getFileMeta(file.cached).hasUnresolvedTier) continue;
          for (const raw of file.records) {
            const record = correctedRecord(raw);
            if (
              record.provider === reader.provider &&
              record.unresolvedServiceTierTurnId !== undefined &&
              record.timestampMs >= windowStartMs &&
              record.timestampMs < windowEndMs
            ) {
              pending.add(record);
            }
          }
        }
      }
      if (pending.size === 0) continue;
      const resolved = yield* reader
        .resolveServiceTiers([...pending])
        .pipe(Effect.provideContext(readerContext));
      for (const [record, speed] of resolved) {
        const { unresolvedServiceTierTurnId: _turnId, ...rest } = record;
        resolvedRecords.set(record, { ...rest, speed });
        resolvedAny = true;
      }
    }
    const replacedCachedEntries = new Map<CachedFile, CachedFile>();
    if (resolvedAny) {
      for (const [filePath, entry] of fileCache) {
        const records = correctedBatch(entry.records);
        const tailRecords = correctedBatch(entry.tailRecords);
        if (records === entry.records && tailRecords === entry.tailRecords) continue;
        // Update the current entry by identity; a slow resolver cannot restore an older file.
        const updated: CachedFile = { ...entry, records, tailRecords };
        setFileCache(filePath, updated);
        scanFileCacheVersion += 1;
        replacedCachedEntries.set(entry, updated);
        cacheDirty = true;
      }
    }

    const allFiles: DirFileEntry[] = [];
    const activeCachedFiles = new Map<DirFileEntry, CachedFile>();
    const seenCachedFiles = new Set<CachedFile>();
    const duplicateCachedFiles = new Set<CachedFile>();
    const externalCollisions = new Set<string>();
    let staleFileSnapshot = false;
    for (const [dirIndex, files] of filesByDir.entries()) {
      const dirProvider = scannedDirs[dirIndex]!.provider;
      const isTranscriptProvider = transcriptFormats.has(dirProvider);
      for (const file of files) {
        allFiles.push(file);
        const resolvedCached =
          file.cached === undefined
            ? undefined
            : (replacedCachedEntries.get(file.cached) ?? file.cached);
        const currentCached = fileCache.get(file.path);
        // If a concurrent scan replaced or removed this file in fileCache while yields ran,
        // treat this snapshot as uncached so dedupe keys collide safely and skip summary caching.
        const activeCached =
          resolvedCached !== undefined && currentCached === resolvedCached
            ? resolvedCached
            : undefined;
        if (activeCached !== undefined) {
          activeCachedFiles.set(file, activeCached);
          if (seenCachedFiles.has(activeCached)) duplicateCachedFiles.add(activeCached);
          else seenCachedFiles.add(activeCached);
        } else {
          const overwrittenBySameProvider =
            currentCached === undefined || currentCached.provider === dirProvider;
          if (
            (resolvedCached !== undefined && overwrittenBySameProvider) ||
            (isTranscriptProvider && file.records.length > 0 && overwrittenBySameProvider)
          ) {
            staleFileSnapshot = true;
          }
          for (const record of file.records) {
            if (record.dedupeKey !== null && dedupeKeyCounts.has(record.dedupeKey)) {
              externalCollisions.add(record.dedupeKey);
            }
          }
        }
      }
    }
    const crossFileSessions = sharedSessions(allFiles);

    const rollupContextKey = isDaily
      ? encodeUsageRecordKey([
          input.timeZone,
          scanRatesVersion,
          settings.usagePriceOverrides,
          settings.usageModelAliases,
          input.modelFilter ?? null,
        ])
      : "";
    const rollupDayFormatter = isDaily ? makeUsageDayFormatter(input.timeZone) : undefined;
    const getOrBuildRollup = (entry: CachedFile): PreAggregatedFileRollup => {
      let byContext = fileRollupCache.get(entry);
      const existing = byContext?.get(rollupContextKey);
      if (existing !== undefined) return existing;
      const rollup = preAggregateFileRecords(
        entry.records,
        {
          timeZone: input.timeZone,
          rates: scanRates,
          priceOverrides,
          modelAliases,
          rateModel: rateModelResolver,
          ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
        },
        rollupDayFormatter,
      );
      if (byContext === undefined) {
        byContext = new Map();
        fileRollupCache.set(entry, byContext);
      } else if (byContext.size >= FILE_ROLLUP_CONTEXT_LIMIT) {
        const oldestKey = byContext.keys().next().value;
        if (oldestKey !== undefined) byContext.delete(oldestKey);
      }
      byContext.set(rollupContextKey, rollup);
      return rollup;
    };

    for (const [
      index,
      {
        provider,
        dir,
        volumeId,
        physicalSourceId,
        files,
        status,
        message,
        refreshing,
        hostId: sourceHostId,
      },
    ] of scannedDirs.entries()) {
      let scannedFiles = 0;
      let skippedFiles = 0;
      let malformedRecords = 0;
      // Distinct per directory. Buckets carry per-cell session counts, but a
      // session spans days and models, so clients total this figure instead.
      const sessionIds = new Set<string>();
      let counted = false;

      for (const file of filesByDir[index] ?? []) {
        const cached = activeCachedFiles.get(file);
        const canUseRollup =
          isDaily &&
          cached !== undefined &&
          isIsolatedCachedFile(cached) &&
          !duplicateCachedFiles.has(cached) &&
          (externalCollisions.size === 0 ||
            !getFileMeta(cached).uniqueDedupeKeys.some((key) => externalCollisions.has(key))) &&
          !(
            sharedSessionProviders.has(provider) &&
            getFileMeta(cached).sessionIds.some((id) => crossFileSessions.has(id))
          );

        if (canUseRollup) {
          const rollup = getOrBuildRollup(cached);
          const malformedInWindow = file.preFiltered
            ? file.malformedRecords.length
            : file.malformedRecords.length === 0
              ? 0
              : file.malformedRecords.filter(inWindow).length;
          const hasRelevant =
            getFileMeta(cached).hasDedupeKey ||
            rollup.rawDays.some((day) => day >= input.sinceDay && day <= input.untilDay);
          if (!hasRelevant && malformedInWindow === 0) continue;
          malformedRecords += malformedInWindow;
          if (!hasRelevant) {
            skippedFiles += 1;
            continue;
          }
          scannedFiles += 1;
          for (const bucket of rollup.buckets) {
            if (aggregator.addPreAggregated(bucket, dir)) {
              counted = true;
              for (const sessionId of bucket.sessionIds) sessionIds.add(sessionId);
            }
          }
          continue;
        }

        const records = file.preFiltered
          ? file.records
          : file.records.filter(
              (record) => record.dedupeKey !== null || inWindow(record.timestampMs),
            );
        const fileMalformed = file.preFiltered
          ? file.malformedRecords
          : file.malformedRecords.length === 0
            ? []
            : file.malformedRecords.filter(inWindow);
        if (records.length === 0 && fileMalformed.length === 0) continue;

        malformedRecords += fileMalformed.length;
        if (records.length === 0) {
          skippedFiles += 1;
          continue;
        }
        scannedFiles += 1;
        const eventOccurrences = new Map<string, number>();
        for (const rawRecord of records) {
          const record = correctedRecord(rawRecord);
          let usageRecord = record;
          if (
            sharedSessionProviders.has(record.provider) &&
            crossFileSessions.has(record.sessionId)
          ) {
            // Dedupe moved copies but retain repeated equal events within a file, including second-precision timestamps.
            const key = encodeUsageRecordKey([
              record.provider,
              record.sessionId,
              record.timestampMs,
              record.model,
              record.totals,
            ]);
            const occurrence = (eventOccurrences.get(key) ?? 0) + 1;
            eventOccurrences.set(key, occurrence);
            usageRecord = { ...record, dedupeKey: key + ":" + occurrence };
          }
          if (aggregator.add(usageRecord, dir)) {
            counted = true;
            if (record.sessionId.length > 0) sessionIds.add(record.sessionId);
          }
        }
      }

      const sourceMessage =
        message ?? (files === null ? "No transcript directory on this environment." : null);
      sources.push({
        fingerprint: {
          hostId: sourceHostId ?? hostId,
          provider,
          resolvedHomePath: dir,
          volumeId,
          ...(physicalSourceId === undefined ? {} : { physicalSourceId }),
        },
        status:
          files === null && scannedFiles === 0
            ? "missing"
            : malformedRecords > 0
              ? status === undefined || status === "ok"
                ? "partial"
                : status
              : (status ?? "ok"),
        scannedFiles,
        skippedFiles,
        malformedRecords,
        distinctSessions: sessionIds.size,
        message:
          malformedRecords > 0
            ? [sourceMessage, formatMalformedUsageWarning(malformedRecords)]
                .filter(Boolean)
                .join(" ")
            : sourceMessage,
        // A saved answer misses what changed since its scan, so the client must ask again. An
        // empty source stays unmarked: it would only flash a loading row.
        ...(refreshing || (fromMemory && counted && transcriptFormats.has(provider))
          ? { refreshing: true }
          : {}),
      });
    }

    yield* settingsService
      .withSettingsSnapshot((currentSettings) =>
        Effect.sync(() => {
          if (settings.usageHistoryRetentionDays === currentSettings.usageHistoryRetentionDays) {
            let pruned = 0;
            for (const [filePath, entry] of fileCache) {
              if (entry.mtimeMs < retentionCutoffMs && deleteFileCache(filePath)) {
                pruned += 1;
                scanFileCacheVersion += 1;
              }
            }
            if (pruned > 0) {
              cacheDirty = true;
              // Pruned files are no longer saved, so nothing before the cutoff stays covered.
              for (const [key, since] of coveredSince) {
                if (since < retentionCutoffMs) coveredSince.set(key, retentionCutoffMs);
              }
              for (const [key, entries] of lastFullScans) {
                lastFullScans.set(
                  key,
                  entries.map((entry) =>
                    entry.windowStartMs < retentionCutoffMs
                      ? { ...entry, windowStartMs: retentionCutoffMs }
                      : entry,
                  ),
                );
              }
            }
          }
        }),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("failed to read settings before pruning the usage cache", { cause }),
        ),
      );

    const aggregated = aggregator.finish();
    // Reused scans keep their scan time: clients let the newest read win when two servers share a directory.
    const readAt =
      effectiveScannedAtMs < startedAtMs
        ? DateTime.makeUnsafe(effectiveScannedAtMs)
        : yield* DateTime.now;
    const finishedAtMs = yield* Clock.currentTimeMillis;
    const pendingAccessRequests = yield* accessRequests(settings).pipe(
      Effect.provideContext(readerContext),
    );
    const revision = computeUsageSummaryRevision(input, aggregated.buckets);

    const summary = {
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt: DateTime.formatIso(readAt),
      timeZone: input.timeZone,
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      buckets: aggregated.buckets,
      sources,
      pricing: summaryPricing,
      scanDurationMs: Math.max(0, finishedAtMs - startedAtMs),
      ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
      accessRequests: pendingAccessRequests,
      revision,
    } satisfies UsageSummary;

    const isSettledSummary =
      !fromMemory &&
      !staleFileSnapshot &&
      scanFileCacheVersion === fileCacheVersion &&
      pendingAccessRequests.length === 0 &&
      !sources.some(
        (source) =>
          source.refreshing === true || source.status === "partial" || source.status === "failed",
      );
    if (isSettledSummary) {
      rememberSummary(
        summaryCacheKey(input, settings, scanRatesVersion, scanFileCacheVersion),
        summary,
        effectiveScannedAtMs,
      );
      if (isDaily) {
        rememberPersistedSummary(
          persistedSummaryKey(input, settings),
          summary,
          scanRatesVersion,
          scanFileCacheVersion,
        );
      }
    }

    return { summary, fromMemory };
  });

  const scanSummaryDaemonOnce = Effect.fn("UsageService.scanSummaryDaemon")(function* (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    provisional: boolean,
  ) {
    if (scanDaemon === undefined) {
      return yield* new PooldClient.PooldDaemonError({
        operation: "usageOpen",
        daemonMessage: "usage daemon is unavailable",
      });
    }
    if (input.sinceDay > input.untilDay) {
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: `sinceDay '${input.sinceDay}' is after untilDay '${input.untilDay}'`,
      });
    }
    let hourlyWindow: { readonly sinceTimeMs: number; readonly untilTimeMs: number } | null = null;
    if (input.resolution === "hour") {
      const sinceTime =
        input.sinceTime === undefined ? Option.none() : DateTime.make(input.sinceTime);
      const untilTime =
        input.untilTime === undefined ? Option.none() : DateTime.make(input.untilTime);
      if (Option.isNone(sinceTime) || Option.isNone(untilTime)) {
        return yield* new UsageReadError({
          reason: "invalidWindow",
          detail: "Hourly usage requires valid sinceTime and untilTime instants",
        });
      }
      const sinceTimeMs = DateTime.toEpochMillis(sinceTime.value);
      const untilTimeMs = DateTime.toEpochMillis(untilTime.value);
      const durationMs = untilTimeMs - sinceTimeMs;
      if (durationMs <= 0 || durationMs > MAX_HOURLY_WINDOW_MS) {
        return yield* new UsageReadError({
          reason: "invalidWindow",
          detail: "Hourly usage window must be greater than zero and at most 24 hours",
        });
      }
      hourlyWindow = { sinceTimeMs, untilTimeMs };
    }
    const windowStart = DateTime.make(`${input.sinceDay}T00:00:00Z`);
    if (Option.isNone(windowStart)) {
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: `sinceDay '${input.sinceDay}' is not a valid date`,
      });
    }

    const startedAtMs = yield* Clock.currentTimeMillis;
    const maxStaleMs = provisional ? undefined : input.maxStaleMs;
    if (maxStaleMs !== undefined && maxStaleMs > 0) {
      yield* loadSavedRates;
      const cachedSummary = summaryCache.get(
        summaryCacheKey(input, settings, ratesVersion, usageDaemonLastScanGeneration),
      );
      if (cachedSummary !== undefined && startedAtMs - cachedSummary.scannedAtMs <= maxStaleMs) {
        return { summary: { ...cachedSummary.summary, scanDurationMs: 0 }, fromMemory: false };
      }
    }

    const windowStartMs =
      (hourlyWindow?.sinceTimeMs ?? DateTime.toEpochMillis(windowStart.value)) - MTIME_SLACK_MS;
    const retentionCutoffMs =
      settings.usageHistoryRetentionDays === "unlimited"
        ? 0
        : Math.max(0, startedAtMs - settings.usageHistoryRetentionDays * 24 * 60 * 60 * 1000);
    const windowEndMs =
      hourlyWindow?.untilTimeMs ??
      Date.parse(`${input.untilDay}T00:00:00Z`) + 86400000 + MTIME_SLACK_MS;
    const strictTzMarginMs = 15 * 60 * 60 * 1000;
    const strictWindowMinMs =
      hourlyWindow?.sinceTimeMs ?? Date.parse(`${input.sinceDay}T00:00:00Z`) + strictTzMarginMs;
    const strictWindowMaxMs =
      hourlyWindow !== null
        ? hourlyWindow.untilTimeMs - 1
        : Date.parse(`${input.untilDay}T00:00:00Z`) + 86400000 - strictTzMarginMs;
    const awaitRefresh = input.awaitRefresh === true;

    // Source/volume continuity is control-plane state. Hydrate it from the daemon's SQLite image
    // (read-only) even though transcript rows themselves are owned by the daemon data plane.
    yield* ensureScanCacheLoaded;
    const resolved = yield* resolveTranscriptDirs(settings, retentionCutoffMs, awaitRefresh).pipe(
      Effect.provideContext(readerContext),
    );
    const manifestSources = resolved.dirs.map((source, ordinal) => ({
      sourceKey: `${source.provider}\0${source.dir}`,
      provider: source.provider as PooldClient.UsageTranscriptProvider,
      dir: source.dir,
      ordinal,
      ...(source.fileName === undefined ? {} : { fileName: source.fileName }),
      ...(source.physicalSourceId === undefined
        ? {}
        : { physicalSourceId: source.physicalSourceId }),
      volumeIdHint: source.volumeId,
    }));
    const manifestRevision = NodeCrypto.createHash("sha256")
      .update(
        stringifyJson([
          persistedSummarySettings(settings),
          manifestSources,
          resolved.pending.map((source) => [
            source.provider,
            source.dir,
            source.refreshing === true,
          ]),
        ]),
      )
      .digest("base64url");

    const capabilities = yield* scanDaemon.capabilities;
    if (
      !capabilities.includes("usage") ||
      !capabilities.includes("usage-incremental") ||
      !capabilities.includes("usage-summary")
    ) {
      return yield* new PooldClient.PooldDaemonError({
        operation: "usageOpen",
        daemonMessage: "usage summary capability is missing",
      });
    }
    if (usageDaemonOpened === null) {
      usageDaemonOpened = yield* scanDaemon.usageOpen({
        stateDir: config.stateDir,
        legacyCacheDir: config.stateDir,
      });
      usageDaemonOpenSerial += 1;
    }
    usageDaemonLastScanGeneration = Math.max(
      usageDaemonLastScanGeneration,
      usageDaemonOpened.scanGeneration,
    );

    usageDaemonControl.manifestRevision = manifestRevision;
    usageDaemonControl.sources = manifestSources;
    const configureKey = `${usageDaemonOpenSerial}:${manifestRevision}`;
    if (usageDaemonConfiguredKey !== configureKey) {
      const configured = yield* scanDaemon.usageConfigureSources({
        manifestRevision,
        sources: manifestSources,
      });
      usageDaemonConfiguredKey = configureKey;
      usageDaemonLastScanGeneration = Math.max(
        usageDaemonLastScanGeneration,
        configured.scanGeneration,
      );
    }

    if (!provisional) {
      yield* ensureRates(false);
    } else {
      yield* loadSavedRates;
    }

    // Daemon cold-start fast path: v2 summaries are self-validating. They are usable only when
    // the generation they were computed from is exactly the generation committed in SQLite and
    // the effective rates input is byte-for-byte unchanged.
    if (provisional && input.resolution !== "hour") {
      yield* ensureDaemonPersistedSummariesLoaded;
      const key = persistedSummaryKey(input, settings);
      const saved = daemonPersistedSummaries.get(key);
      const persistedScanGeneration = usageDaemonOpened?.persistedScanGeneration;
      if (
        saved !== undefined &&
        persistedScanGeneration !== undefined &&
        saved.scanGeneration === persistedScanGeneration &&
        saved.persistedScanGeneration === persistedScanGeneration &&
        saved.ratesFingerprint === daemonRatesFingerprint()
      ) {
        const countedSources = new Set<string>();
        for (const bucket of saved.summary.buckets) {
          countedSources.add(`${bucket.provider}\0${bucket.sourcePath ?? ""}`);
        }
        let markedRefreshing = false;
        const markedSources = saved.summary.sources.map((source) => {
          const hasBuckets =
            countedSources.has(
              `${source.fingerprint.provider}\0${source.fingerprint.resolvedHomePath}`,
            ) || countedSources.has(`${source.fingerprint.provider}\0`);
          if (hasBuckets) {
            markedRefreshing = true;
            return { ...source, refreshing: true as const };
          }
          return source;
        });
        if (markedRefreshing) {
          const finishedAtMs = yield* Clock.currentTimeMillis;
          return {
            summary: {
              ...saved.summary,
              sources: markedSources,
              scanDurationMs: Math.max(0, finishedAtMs - startedAtMs),
              revision:
                saved.summary.revision ?? computeUsageSummaryRevision(input, saved.summary.buckets),
            },
            fromMemory: true,
          };
        }
      }
    }

    const wireRatesVersion = `ts-${ratesVersion}-${ratesFetchedAtMs ?? 0}`;
    if (ratesDocumentJson !== null) {
      usageDaemonControl.ratesVersion = wireRatesVersion;
      usageDaemonControl.ratesFetchedAtMs = ratesFetchedAtMs ?? 0;
      usageDaemonControl.documentJson = ratesDocumentJson;
      const ratesKey = `${usageDaemonOpenSerial}:${wireRatesVersion}`;
      if (usageDaemonRatesSentKey !== ratesKey) {
        yield* scanDaemon.usageSetRates({
          ratesVersion: wireRatesVersion,
          fetchedAtMs: ratesFetchedAtMs ?? 0,
          documentJson: ratesDocumentJson,
        });
        usageDaemonRatesSentKey = ratesKey;
      }
    }

    const pricingContext = {
      ratesVersion: wireRatesVersion,
      priceOverrides: settings.usagePriceOverrides,
      modelAliases: settings.usageModelAliases,
      ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
    };
    const prepare = yield* scanDaemon.usagePrepare({
      manifestRevision,
      windowStartMs,
      windowEndMs,
      strictWindowMinMs,
      strictWindowMaxMs,
      retentionCutoffMs,
      ...(maxStaleMs === undefined ? {} : { maxStaleMs }),
      reconcile: provisional ? "memoryOnly" : maxStaleMs !== undefined ? "allowStale" : "required",
      pricing: pricingContext,
    });
    usageDaemonLastScanGeneration = Math.max(usageDaemonLastScanGeneration, prepare.scanGeneration);

    if (!provisional || !prepare.fromMemory) {
      if (provisional) yield* ensureRates(false);
      const unlisted = new Set(prepare.unlistedRateModels);
      if (!prepare.fromMemory && unlisted.size > 0) {
        yield* refreshForUnlistedModels(unlisted);
        if (ratesDocumentJson !== null) {
          const refreshedVersion = `ts-${ratesVersion}-${ratesFetchedAtMs ?? 0}`;
          usageDaemonControl.ratesVersion = refreshedVersion;
          usageDaemonControl.ratesFetchedAtMs = ratesFetchedAtMs ?? 0;
          usageDaemonControl.documentJson = ratesDocumentJson;
          const ratesKey = `${usageDaemonOpenSerial}:${refreshedVersion}`;
          if (usageDaemonRatesSentKey !== ratesKey) {
            yield* scanDaemon.usageSetRates({
              ratesVersion: refreshedVersion,
              fetchedAtMs: ratesFetchedAtMs ?? 0,
              documentJson: ratesDocumentJson,
            });
            usageDaemonRatesSentKey = ratesKey;
          }
          pricingContext.ratesVersion = refreshedVersion;
        }
      }
    }

    const scanKind = yield* collectScanKindDirs(
      windowStartMs,
      settings,
      retentionCutoffMs,
      awaitRefresh,
      provisional,
      startedAtMs,
      maxStaleMs,
    );
    const externalSources: Array<Record<string, unknown>> = [];
    let ordinal = resolved.dirs.length;
    for (const pending of resolved.pending) {
      externalSources.push(externalSourceWire(pending, ordinal++));
    }
    for (const source of scanKind.scanDirs) {
      externalSources.push(externalSourceWire(source, ordinal++));
    }

    const corrections = yield* resolveDaemonServiceTierCorrections(
      prepare.unresolvedServiceTierRecords as readonly DaemonRecordRef[],
      prepare.fromMemory,
    );
    const result = yield* scanDaemon.usageSummarize({
      scanGeneration: prepare.scanGeneration,
      input: {
        sinceDay: input.sinceDay,
        untilDay: input.untilDay,
        timeZone: input.timeZone,
        resolution: input.resolution ?? "day",
        ...(hourlyWindow === null
          ? {}
          : { sinceTimeMs: hourlyWindow.sinceTimeMs, untilTimeMs: hourlyWindow.untilTimeMs }),
        ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
        provisional,
      },
      pricing: pricingContext,
      externalSources,
      serviceTierCorrections: corrections,
    });
    usageDaemonLastScanGeneration = Math.max(usageDaemonLastScanGeneration, result.scanGeneration);

    const finishedAtMs = yield* Clock.currentTimeMillis;
    const pendingAccessRequests = yield* accessRequests(settings).pipe(
      Effect.provideContext(readerContext),
    );
    const buckets = (result.buckets as UsageSummary["buckets"]).map(orderedDaemonBucket);
    const revision = computeUsageSummaryRevision(input, buckets);
    const daemonSources = result.sources as readonly UsageSource[];
    const sources = daemonSources.map((source) => ({
      ...source,
      fingerprint: {
        ...source.fingerprint,
        hostId: source.fingerprint.hostId || hostId,
      },
    }));
    const effectiveScannedAtMs = Math.min(
      result.effectiveScannedAtMs,
      scanKind.effectiveScannedAtMs,
    );
    const readAt =
      effectiveScannedAtMs < startedAtMs
        ? DateTime.makeUnsafe(effectiveScannedAtMs)
        : yield* DateTime.now;
    const summaryPricing = pricing();
    const summary = {
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt: DateTime.formatIso(readAt),
      timeZone: input.timeZone,
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      buckets,
      sources,
      pricing: summaryPricing,
      scanDurationMs: Math.max(0, finishedAtMs - startedAtMs),
      ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
      accessRequests: pendingAccessRequests,
      revision,
    } satisfies UsageSummary;

    const settled =
      !result.fromMemory &&
      pendingAccessRequests.length === 0 &&
      !sources.some(
        (source) =>
          source.refreshing === true || source.status === "partial" || source.status === "failed",
      );
    if (settled) {
      rememberSummary(
        summaryCacheKey(input, settings, ratesVersion, result.scanGeneration),
        summary,
        effectiveScannedAtMs,
      );
      rememberDaemonPersistedSummary(
        persistedSummaryKey(input, settings),
        summary,
        result.scanGeneration,
        effectiveScannedAtMs,
      );
    }
    usageDaemonDirtyScanGeneration = Math.max(
      usageDaemonDirtyScanGeneration,
      result.scanGeneration,
    );
    usageDaemonPersistenceNeeded = true;
    return { summary, fromMemory: result.fromMemory };
  });

  const resetUsageDaemonControlState = Effect.sync(() => {
    usageDaemonOpened = null;
    usageDaemonConfiguredKey = null;
    usageDaemonRatesSentKey = null;
    usageDaemonControl.manifestRevision = null;
    usageDaemonControl.sources = [];
    usageDaemonControl.ratesVersion = null;
    usageDaemonControl.ratesFetchedAtMs = 0;
    usageDaemonControl.documentJson = null;
  });

  const scanSummaryDaemon = Effect.fn("UsageService.scanSummaryDaemonWithRetry")(function* (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    provisional: boolean,
  ) {
    return yield* scanSummaryDaemonOnce(input, settings, provisional).pipe(
      Effect.catchIf(isPooldError, (error) =>
        Effect.logWarning("usage daemon failed; retrying once after respawn", {
          detail: error.message,
        }).pipe(
          Effect.andThen(resetUsageDaemonControlState),
          Effect.andThen(scanSummaryDaemonOnce(input, settings, provisional)),
        ),
      ),
    );
  });

  const scanSummary = Effect.fn("UsageService.scanSummary")(function* (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    provisional: boolean,
  ) {
    if (usageEnginePreference === "legacy") {
      return yield* scanSummaryLegacy(input, settings, provisional);
    }
    return yield* scanSummaryDaemon(input, settings, provisional).pipe(
      Effect.catchIf(isPooldError, (error) =>
        Effect.logWarning("usage daemon unavailable; using the TypeScript usage pipeline", {
          detail: error.message,
        }).pipe(Effect.andThen(scanSummaryLegacy(input, settings, provisional))),
      ),
    );
  });

  const readWindow = Effect.fn("UsageService.readWindow")(function* (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    provisional: boolean,
  ) {
    const { summary, fromMemory } = yield* scanSummary(input, settings, provisional);
    // With nothing marked refreshing the client would keep a saved answer as final.
    return fromMemory && !summary.sources.some((source) => source.refreshing === true)
      ? (yield* scanSummary(input, settings, false)).summary
      : summary;
  });

  const inflightScans = new Map<string, Deferred.Deferred<UsageSummary, UsageReadError>>();

  const scanKey = (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    provisional: boolean,
  ): string =>
    JSON.stringify([
      input.timeZone,
      input.sinceDay,
      input.untilDay,
      input.resolution ?? "day",
      input.sinceTime ?? null,
      input.untilTime ?? null,
      settings,
      input.awaitRefresh === true,
      provisional,
      input.modelFilter ?? null,
      !provisional ? (input.maxStaleMs ?? 0) : 0,
    ]);

  const readSummary = Effect.fn("UsageService.readSummary")(function* (
    requested: UsageSummaryInput,
  ) {
    const { modelFilter: requestedFilter, ifRevision, ...unfiltered } = requested;
    const modelFilter = canonicalModelFilter(requestedFilter);
    const input = modelFilter === undefined ? unfiltered : { ...unfiltered, modelFilter };
    const settings = yield* readSettings;
    const provisional = input.provisional === true && input.awaitRefresh !== true;
    const key = scanKey(input, settings, provisional);
    const deferred = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const existing = inflightScans.get(key);
        if (existing !== undefined) return existing;

        // Register and fork atomically so cancellation cannot leave a Deferred without a scan.
        const created = Deferred.makeUnsafe<UsageSummary, UsageReadError>();
        inflightScans.set(key, created);
        // Detach so caller departure cannot cancel shared scans; finished scans warm the cache.
        // Register writes before releasing waiters, but start writing after delivering their summary.
        yield* readWindow(input, settings, provisional).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => inflightScans.delete(key)).pipe(
              Effect.andThen(Exit.isSuccess(exit) ? schedulePersist : Effect.void),
              Effect.andThen(Deferred.done(created, exit)),
            ),
          ),
          Effect.forkDetach,
        );
        return created;
      }),
    );
    const summary = yield* Deferred.await(deferred);
    if (
      ifRevision !== undefined &&
      summary.revision !== undefined &&
      ifRevision === summary.revision
    ) {
      return { ...summary, buckets: [], notModified: true } satisfies UsageSummary;
    }
    return summary;
  });

  // A settings read failure must not take burn visibility with it: overrides simply drop out
  // and the table prices at list rates, which stays honest because overrides are the exception.
  const ratesSnapshot = Effect.gen(function* () {
    yield* loadSavedRates;
    const settings = yield* settingsService.getSettings.pipe(
      Effect.catchCause(() => Effect.succeed(null)),
    );
    return {
      table: rates,
      overrides: createOverrideRateTable(settings?.usagePriceOverrides ?? {}),
      status: ratesStatus,
    };
  }).pipe(Effect.withSpan("UsageService.ratesSnapshot"));

  return { readSummary, refreshRates, awaitPersisted, ratesSnapshot } as const;
});

const encodeRevisionPayload = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function computeUsageSummaryRevision(input: UsageSummaryInput, buckets: unknown): string {
  return NodeCrypto.createHash("sha256")
    .update(
      encodeRevisionPayload([
        USAGE_CONTRACT_VERSION,
        input.timeZone,
        input.sinceDay,
        input.untilDay,
        input.resolution ?? "day",
        input.sinceTime ?? null,
        input.untilTime ?? null,
        input.modelFilter ?? null,
        buckets,
      ]),
    )
    .digest("base64url");
}

export const layer = Layer.effect(UsageService, make);
