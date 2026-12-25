import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Ndjson from "effect/encoding/Ndjson";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as PooldBinary from "./PooldBinary.ts";

const POOLD_PROTOCOL_VERSION = 1;

const HANDSHAKE_TIMEOUT = Duration.seconds(5);
const REQUEST_TIMEOUT = Duration.seconds(5);
// Scanning streams tens of MiB per batch through a sequential pipe; a cold corpus can
// legitimately take seconds to minutes where a pool command would already be wedged.
const SCAN_REQUEST_TIMEOUT = Duration.minutes(30);
// Usage control frames are small; scan-class prepare/summary/open/flush operations use SCAN_REQUEST_TIMEOUT.
const USAGE_CONTROL_TIMEOUT = Duration.seconds(30);

export const WindowUsage = Schema.Struct({
  kind: Schema.String,
  usedFraction: Schema.Number,
  resetAtMs: Schema.NullOr(Schema.Number),
});
export type WindowUsage = typeof WindowUsage.Type;

export interface WindowUsageInput {
  readonly kind: string;
  readonly usedFraction?: number;
  readonly resetAtMs?: number;
}

export const UsageSnapshot = Schema.Struct({
  accountId: Schema.String,
  windows: Schema.Array(WindowUsage),
  observedAtMs: Schema.Number,
});
export type UsageSnapshot = typeof UsageSnapshot.Type;

export interface UsageSnapshotInput {
  readonly accountId: string;
  readonly windows: ReadonlyArray<WindowUsageInput>;
  readonly observedAtMs: number;
}

export const CooldownKind = Schema.Literals(["rpm", "quota", "error"]);
export type CooldownKind = typeof CooldownKind.Type;

export const Cooldown = Schema.Struct({
  kind: CooldownKind,
  untilMs: Schema.Number,
  errorCount: Schema.Number,
});
export type Cooldown = typeof Cooldown.Type;

export const SelectionPolicy = Schema.Literals([
  "leastUsed",
  "earliestReset",
  "roundRobin",
  "priority",
]);
export type SelectionPolicy = typeof SelectionPolicy.Type;

export const PoolAccount = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  label: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  priority: Schema.Number,
});
export type PoolAccount = typeof PoolAccount.Type;

export interface PoolAccountInput {
  readonly id: string;
  readonly provider: string;
  readonly label?: string | null;
  readonly enabled: boolean;
  readonly priority?: number;
}

export const Pool = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  accounts: Schema.Array(Schema.String),
  policy: SelectionPolicy,
  exhaustionThreshold: Schema.Number,
  stickyThread: Schema.optionalKey(Schema.Boolean),
});
export type Pool = typeof Pool.Type;

export interface PoolInput {
  readonly id: string;
  readonly provider: string;
  readonly accounts: ReadonlyArray<string>;
  readonly policy?: SelectionPolicy;
  readonly exhaustionThreshold?: number;
  readonly stickyThread?: boolean;
}

export const SelectionReason = Schema.Literals([
  "affinity",
  "affinityReassigned",
  "policy",
  "lastResort",
]);
export type SelectionReason = typeof SelectionReason.Type;

export const Selection = Schema.Struct({
  poolId: Schema.String,
  threadId: Schema.String,
  accountId: Schema.String,
  reason: SelectionReason,
  leftUsedFraction: Schema.optional(Schema.Number),
});
export type Selection = typeof Selection.Type;

export const AccountView = Schema.Struct({
  account: PoolAccount,
  usage: Schema.NullOr(UsageSnapshot),
  cooldown: Schema.NullOr(Cooldown),
  effectiveUsedFraction: Schema.Number,
  eligible: Schema.Boolean,
  inFlight: Schema.optionalKey(Schema.Number),
});
export type AccountView = typeof AccountView.Type;

export const PoolStateSnapshot = Schema.Struct({
  pool: Pool,
  accounts: Schema.Record(Schema.String, AccountView),
});
export type PoolStateSnapshot = typeof PoolStateSnapshot.Type;

export const CooldownEntry = Schema.Struct({
  accountId: Schema.String,
  kind: CooldownKind,
  untilMs: Schema.Number,
  errorCount: Schema.Number,
});
export type CooldownEntry = typeof CooldownEntry.Type;

export const AffinityEntry = Schema.Struct({
  threadId: Schema.String,
  accountId: Schema.String,
  lastUsedAtMs: Schema.Number,
});
export type AffinityEntry = typeof AffinityEntry.Type;

export const ExportedState = Schema.Struct({
  cooldowns: Schema.Array(CooldownEntry),
  affinity: Schema.Array(AffinityEntry),
});
export type ExportedState = typeof ExportedState.Type;

export interface RestoreStateInput {
  readonly cooldowns?: ReadonlyArray<{
    readonly accountId: string;
    readonly kind: CooldownKind;
    readonly untilMs: number;
    readonly errorCount?: number;
  }>;
  readonly affinity?: ReadonlyArray<{
    readonly threadId: string;
    readonly accountId: string;
    readonly lastUsedAtMs?: number;
  }>;
}

/**
 * Scan wire shapes mirror the daemon's `stego-transcript-scan/v1` documents exactly.
 * They are typed but not deep-validated: the daemon is a versioned internal peer whose
 * output the conformance corpus pins byte-for-byte, and schema-validating hundreds of
 * thousands of records per batch would cost a large fraction of what the Rust scan saves.
 */
export type ScanProvider = "claude" | "codex";
export type ScanResponseMode = "full" | "summary" | "scanCache";

export interface ScanUsageRecord {
  readonly provider: ScanProvider;
  readonly timestampMs: number;
  readonly model: string;
  readonly rateModel?: string;
  readonly sessionId: string;
  readonly totals: {
    readonly uncachedInputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheCreationTokens: number;
    readonly outputTokens: number;
    readonly reasoningTokens: number;
  };
  readonly cacheCreation1hTokens?: number;
  readonly reportedCostUsd: number | null;
  readonly speed: "standard" | "fast" | "ultrafast";
  readonly modelCalls?: number;
  readonly unresolvedServiceTierTurnId?: string;
  readonly dedupeKey: string | null;
}

/**
 * Positional compact usage-record row used by `responseMode: "scanCache"`.
 * Indexes 0-11 are timestamp, model index, session index, five token totals, dedupe key,
 * cost, speed index, and an optional-field bitmask. Optional values follow in bit order:
 * rate-model index (1), cacheCreation1hTokens (2), modelCalls (4), unresolved turn id (8).
 */
export type ScanCacheRecordRow = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  string | null,
  number | null,
  number,
  number,
  ...(number | string)[],
];

export interface ScanCacheProjection {
  readonly models: readonly string[];
  readonly sessions: readonly string[];
  readonly committedRecords: readonly ScanCacheRecordRow[];
  readonly tailRecords: readonly ScanCacheRecordRow[];
}

const SCAN_CACHE_SPEEDS = ["standard", "fast", "ultrafast"] as const;

type MutableScanUsageRecord = {
  -readonly [Key in keyof ScanUsageRecord]: ScanUsageRecord[Key];
};

/** Decode rows emitted by the internal scan-cache wire mode. Returns null on structural mismatch. */
export function decodeScanCacheRecordRows(
  rows: readonly ScanCacheRecordRow[],
  models: readonly string[],
  sessions: readonly string[],
  provider: ScanProvider,
): readonly ScanUsageRecord[] | null {
  const decoded: ScanUsageRecord[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 12) return null;
    const flags = row[11];
    if (!Number.isInteger(flags) || flags < 0 || flags > 15) return null;
    const model = models[row[1]];
    const sessionId = sessions[row[2]];
    const speed = SCAN_CACHE_SPEEDS[row[10]];
    if (model === undefined || sessionId === undefined || speed === undefined) return null;

    let cursor = 12;
    let rateModel: string | undefined;
    let cacheCreation1hTokens: number | undefined;
    let modelCalls: number | undefined;
    let unresolvedServiceTierTurnId: string | undefined;
    if ((flags & 1) !== 0) {
      const rateModelIndex = row[cursor++] as number;
      rateModel = models[rateModelIndex];
      if (rateModel === undefined) return null;
    }
    if ((flags & 2) !== 0) cacheCreation1hTokens = row[cursor++] as number;
    if ((flags & 4) !== 0) modelCalls = row[cursor++] as number;
    if ((flags & 8) !== 0) unresolvedServiceTierTurnId = row[cursor++] as string;
    if (cursor !== row.length) return null;

    const record: MutableScanUsageRecord = {
      provider,
      timestampMs: row[0],
      model,
      sessionId,
      totals: {
        uncachedInputTokens: row[3],
        cachedInputTokens: row[4],
        cacheCreationTokens: row[5],
        outputTokens: row[6],
        reasoningTokens: row[7],
      },
      reportedCostUsd: row[9],
      speed,
      dedupeKey: row[8],
    };
    if (rateModel !== undefined) record.rateModel = rateModel;
    if (cacheCreation1hTokens !== undefined) record.cacheCreation1hTokens = cacheCreation1hTokens;
    if (modelCalls !== undefined) record.modelCalls = modelCalls;
    if (unresolvedServiceTierTurnId !== undefined) {
      record.unresolvedServiceTierTurnId = unresolvedServiceTierTurnId;
    }
    decoded.push(record);
  }
  return decoded;
}

/** No `fileId`: host-specific file identity is a client-side concern the daemon omits deliberately. */
export interface ScanParsePosition {
  readonly resumeOffset: number;
  readonly guardLength: number;
  readonly guardHash: number;
  readonly state: unknown;
}

export interface TranscriptScanDocument {
  readonly schema: string;
  readonly provider: ScanProvider;
  readonly path: string;
  readonly inputBytes: number;
  readonly responseMode: ScanResponseMode;
  readonly records?: readonly ScanUsageRecord[];
  readonly tailRecords?: readonly ScanUsageRecord[];
  readonly malformedRecords?: readonly number[];
  readonly scanCacheCommittedRecords?: readonly ScanUsageRecord[];
  readonly recordCount?: number;
  readonly tailRecordCount?: number;
  readonly malformedRecordCount?: number;
  readonly scanCacheCommittedRecordCount?: number;
  readonly scanCacheProjection?: ScanCacheProjection;
  readonly position: ScanParsePosition;
  readonly resumed: boolean;
}

export type ScanBatchEntry =
  | { readonly status: "ok"; readonly path: string; readonly scan: TranscriptScanDocument }
  | { readonly status: "error"; readonly path: string; readonly message: string };

export interface ScanBatchResult {
  readonly results: readonly ScanBatchEntry[];
  readonly totalBytes: number;
  readonly wallMs: number;
  readonly scanMs: number;
  readonly serializationMs: number;
  readonly parallelism: number;
  readonly scannedFiles: number;
  readonly failedFiles: number;
}

export interface ScanFileInput {
  readonly path: string;
  readonly provider: ScanProvider;
  readonly responseMode?: ScanResponseMode;
  readonly includeScanCache?: boolean;
}

export interface ScanBatchInput {
  readonly paths: ReadonlyArray<string>;
  readonly provider: ScanProvider;
  readonly parallelism?: number;
  readonly responseMode?: ScanResponseMode;
  readonly includeScanCache?: boolean;
}

export type UsageTranscriptProvider = "claude" | "codex" | "pi" | "grok" | "muse";

export interface UsageSourceManifestEntry {
  readonly sourceKey: string;
  readonly provider: UsageTranscriptProvider;
  readonly dir: string;
  readonly ordinal: number;
  readonly fileName?: string;
  readonly physicalSourceId?: string;
  readonly volumeIdHint?: string;
}

export interface UsageOpenInput {
  readonly stateDir: string;
  readonly legacyCacheDir?: string;
}

export interface UsageOpenResult {
  readonly storeVersion: number;
  readonly importedLegacyCache: boolean;
  readonly scanGeneration: number;
  readonly persistedScanGeneration: number;
}

export interface UsageFlushResult {
  readonly scanGeneration: number;
  readonly persistedScanGeneration: number;
  readonly cacheDirty: boolean;
}

export interface UsageSetRatesInput {
  readonly ratesVersion: string;
  readonly fetchedAtMs: number;
  readonly documentJson: string;
}

export interface UsageSetRatesResult {
  readonly accepted: boolean;
  readonly modelCount: number;
}

export interface UsageConfigureSourcesInput {
  readonly manifestRevision: string;
  readonly sources: ReadonlyArray<UsageSourceManifestEntry>;
  readonly watchDebounceMs?: number;
}

export interface UsageConfigureSourcesResult {
  readonly scanGeneration: number;
  readonly watchingSources: number;
}

export interface UsagePrepareInput {
  readonly manifestRevision: string;
  readonly windowStartMs: number;
  readonly windowEndMs?: number;
  readonly strictWindowMinMs?: number;
  readonly strictWindowMaxMs?: number;
  readonly retentionCutoffMs?: number;
  readonly maxStaleMs?: number;
  readonly reconcile?: "required" | "allowStale" | "memoryOnly";
  readonly pricing?: unknown;
}

export interface UsagePrepareResult {
  readonly scanGeneration: number;
  readonly reconciled: boolean;
  readonly fromMemory: boolean;
  readonly reusedTranscriptScanAtMs: number | null;
  readonly unlistedRateModels: ReadonlyArray<string>;
  readonly unresolvedServiceTierRecords: ReadonlyArray<unknown>;
  readonly sourceDiagnostics: ReadonlyArray<unknown>;
  readonly prepareDurationMs?: number | undefined;
}

export interface UsageSummarizeInput {
  readonly scanGeneration: number;
  readonly input: unknown;
  readonly pricing?: unknown;
  readonly externalSources?: ReadonlyArray<unknown>;
  readonly serviceTierCorrections?: ReadonlyArray<unknown>;
}

export interface UsageSummaryResult {
  readonly scanGeneration: number;
  readonly buckets: ReadonlyArray<unknown>;
  readonly sources: ReadonlyArray<unknown>;
  readonly readAtMs: number;
  readonly effectiveScannedAtMs: number;
  readonly fromMemory: boolean;
  readonly ingestDurationMs: number;
  readonly materializeDurationMs?: number | undefined;
  readonly aggregationDurationMs: number;
  readonly cacheDirty: boolean;
  readonly provisional: boolean;
  readonly duplicatesDropped: number;
  readonly outOfWindow: number;
}

export interface UsageSubscribeResult {
  readonly subscriptionId: number;
}

export type ProvcoreProvider =
  | "codex-app-server"
  | "claude-stream-json"
  | "acp-jsonrpc"
  | "cursor-stream-json"
  | "opencode-stream";

export interface ProvSpawnInput {
  readonly sessionId: string;
  /** argv[0] is the executable; the daemon applies Node-spawn-like argv, cwd, and env replacement semantics. */
  readonly argv: ReadonlyArray<string>;
  /** Provider protocol reducer. Absent is the legacy Claude reducer; explicit callers name the reducer. */
  readonly provider?: ProvcoreProvider;
  readonly mode?: "reducer" | "semantic";
  /** Node shell:true parity. In shell mode argv is exactly one already-composed command line. */
  readonly shell?: boolean;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly config?: {
    readonly flushIntervalMs?: number;
    readonly maxMessageBytes?: number;
    readonly batchByteCap?: number;
    readonly batchEventCap?: number;
  };
  /**
   * Initial decoded-wire-byte output window for credit-based backpressure.
   * Absent uses the daemon default; the client replenishes with provCredit as
   * its own consumer drains.
   */
  readonly initialOutputCreditBytes?: number;
}

export interface ProvSpawnedResult {
  readonly sessionId: string;
  readonly pid: number;
  readonly jobProtected: boolean;
}

/** Decoded-byte reducer and output-credit statistics for one daemon-side process session. */
export interface ProvProcessStats {
  readonly reducerInputBytes: number;
  readonly reducerOutputBytes: number;
  readonly creditStallCount: number;
  readonly creditStallMs: number;
  readonly creditStalled: boolean;
}

export interface ProvProcessSessionStats {
  readonly sessionId: string;
  readonly pid: number;
  readonly stats: ProvProcessStats;
}

/** Daemon-lifetime totals; byte/stall fields fold in active sessions at query time. */
export interface ProvProcessAggregateStats {
  readonly sessionsSpawned: number;
  readonly sessionsSpawnFailed: number;
  readonly sessionsCompleted: number;
  readonly sessionsTerminated: number;
  readonly sessionsKillRequested: number;
  readonly sessionsActive: number;
  readonly reducerInputBytes: number;
  readonly reducerOutputBytes: number;
  readonly creditStallCount: number;
  readonly creditStallMs: number;
}

export interface ProvStatsResult {
  readonly aggregate: ProvProcessAggregateStats;
  readonly sessions: ReadonlyArray<ProvProcessSessionStats>;
}

const ProvProcessStatsResponse = Schema.Struct({
  reducerInputBytes: Schema.Number,
  reducerOutputBytes: Schema.Number,
  creditStallCount: Schema.Number,
  creditStallMs: Schema.Number,
  creditStalled: Schema.Boolean,
});

const HelloResponse = Schema.Struct({
  type: Schema.Literal("hello"),
  id: Schema.Number,
  protocolVersion: Schema.Number,
  capabilities: Schema.optional(Schema.Array(Schema.String)),
});

const OkResponse = Schema.Struct({
  type: Schema.Literal("ok"),
  id: Schema.Number,
});

const SelectedResponse = Schema.Struct({
  type: Schema.Literal("selected"),
  id: Schema.Number,
  selection: Selection,
});

const ExhaustedResponse = Schema.Struct({
  type: Schema.Literal("exhausted"),
  id: Schema.Number,
  poolId: Schema.String,
  threadId: Schema.String,
  nextAvailableAtMs: Schema.NullOr(Schema.Number),
});

const StateResponse = Schema.Struct({
  type: Schema.Literal("state"),
  id: Schema.Number,
  snapshot: PoolStateSnapshot,
});

const StateAllResponse = Schema.Struct({
  type: Schema.Literal("stateAll"),
  id: Schema.Number,
  snapshots: Schema.Array(PoolStateSnapshot),
});

const ExportedStateResponse = Schema.Struct({
  type: Schema.Literal("exportedState"),
  id: Schema.Number,
  cooldowns: Schema.Array(CooldownEntry),
  affinity: Schema.Array(AffinityEntry),
});

const ScanFileResultResponse = Schema.Struct({
  type: Schema.Literal("scanFileResult"),
  id: Schema.Number,
  scan: Schema.Unknown,
});

const ScanBatchResultResponse = Schema.Struct({
  type: Schema.Literal("scanBatchResult"),
  id: Schema.Number,
  results: Schema.Unknown,
  totalBytes: Schema.Number,
  wallMs: Schema.Number,
  scanMs: Schema.Number,
  serializationMs: Schema.Number,
  parallelism: Schema.Number,
  scannedFiles: Schema.Number,
  failedFiles: Schema.Number,
});

const UsageOpenedResponse = Schema.Struct({
  type: Schema.Literal("usageOpened"),
  id: Schema.Number,
  storeVersion: Schema.Number,
  importedLegacyCache: Schema.Boolean,
  scanGeneration: Schema.Number,
  persistedScanGeneration: Schema.Number,
});

const UsageFlushedResponse = Schema.Struct({
  type: Schema.Literal("usageFlushed"),
  id: Schema.Number,
  scanGeneration: Schema.Number,
  persistedScanGeneration: Schema.Number,
  cacheDirty: Schema.Boolean,
});

const UsageRatesUpdatedResponse = Schema.Struct({
  type: Schema.Literal("usageRatesUpdated"),
  id: Schema.Number,
  accepted: Schema.Boolean,
  modelCount: Schema.Number,
});

const UsageSourcesConfiguredResponse = Schema.Struct({
  type: Schema.Literal("usageSourcesConfigured"),
  id: Schema.Number,
  scanGeneration: Schema.Number,
  watchingSources: Schema.Number,
});

const UsagePreparedResponse = Schema.Struct({
  type: Schema.Literal("usagePrepared"),
  id: Schema.Number,
  scanGeneration: Schema.Number,
  reconciled: Schema.Boolean,
  fromMemory: Schema.Boolean,
  reusedTranscriptScanAtMs: Schema.NullOr(Schema.Number),
  unlistedRateModels: Schema.Array(Schema.String),
  unresolvedServiceTierRecords: Schema.Array(Schema.Unknown),
  sourceDiagnostics: Schema.Array(Schema.Unknown),
  prepareDurationMs: Schema.optional(Schema.Number),
});

const UsageSummaryResultResponse = Schema.Struct({
  type: Schema.Literal("usageSummaryResult"),
  id: Schema.Number,
  scanGeneration: Schema.Number,
  buckets: Schema.Array(Schema.Unknown),
  sources: Schema.Array(Schema.Unknown),
  readAtMs: Schema.Number,
  effectiveScannedAtMs: Schema.Number,
  fromMemory: Schema.Boolean,
  ingestDurationMs: Schema.Number,
  materializeDurationMs: Schema.optional(Schema.Number),
  aggregationDurationMs: Schema.Number,
  cacheDirty: Schema.Boolean,
  provisional: Schema.Boolean,
  duplicatesDropped: Schema.Number,
  outOfWindow: Schema.Number,
});

const UsageSubscribedResponse = Schema.Struct({
  type: Schema.Literal("usageSubscribed"),
  id: Schema.Number,
  subscriptionId: Schema.Number,
});

const UsageEventResponse = Schema.Struct({
  type: Schema.Literal("usageEvent"),
  subscriptionId: Schema.Number,
  event: Schema.Unknown,
});

const ProvOpenedResponse = Schema.Struct({
  type: Schema.Literal("provOpened"),
  id: Schema.Number,
});

const ProvClosedResponse = Schema.Struct({
  type: Schema.Literal("provClosed"),
  id: Schema.Number,
});

const ProvSpawnedResponse = Schema.Struct({
  type: Schema.Literal("provSpawned"),
  id: Schema.Number,
  sessionId: Schema.String,
  pid: Schema.Number,
  jobProtected: Schema.Boolean,
});

const ProvTerminatedResponse = Schema.Struct({
  type: Schema.Literal("provTerminated"),
  id: Schema.Number,
  sessionId: Schema.String,
  stats: Schema.optional(ProvProcessStatsResponse),
});

const ProvStatsResponse = Schema.Struct({
  type: Schema.Literal("provStats"),
  id: Schema.Number,
  aggregate: Schema.Struct({
    sessionsSpawned: Schema.Number,
    sessionsSpawnFailed: Schema.Number,
    sessionsCompleted: Schema.Number,
    sessionsTerminated: Schema.Number,
    sessionsKillRequested: Schema.Number,
    sessionsActive: Schema.Number,
    reducerInputBytes: Schema.Number,
    reducerOutputBytes: Schema.Number,
    creditStallCount: Schema.Number,
    creditStallMs: Schema.Number,
  }),
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      pid: Schema.Number,
      stats: ProvProcessStatsResponse,
    }),
  ),
});

const ProvEventsResponse = Schema.Struct({
  type: Schema.Literal("provEvents"),
  sessionId: Schema.String,
  batchSeq: Schema.Number,
  events: Schema.Array(Schema.Unknown),
});

const ProvStderrResponse = Schema.Struct({
  type: Schema.Literal("provStderr"),
  sessionId: Schema.String,
  seq: Schema.Number,
  bytes: Schema.String,
});

const ProvStderrEofResponse = Schema.Struct({
  type: Schema.Literal("provStderrEof"),
  sessionId: Schema.String,
});

const ProvExitResponse = Schema.Struct({
  type: Schema.Literal("provExit"),
  sessionId: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
  signalCode: Schema.NullOr(Schema.String),
  stats: Schema.optional(ProvProcessStatsResponse),
});

const ProvFatalResponse = Schema.Struct({
  type: Schema.Literal("provFatal"),
  sessionId: Schema.String,
  reason: Schema.String,
});

const UsageIngestionFingerprintResponse = Schema.Struct({
  type: Schema.Literal("usageIngestionFingerprint"),
  id: Schema.Number,
  fingerprint: Schema.Unknown,
  hash: Schema.String,
  scanGeneration: Schema.Number,
  persistedScanGeneration: Schema.NullOr(Schema.Number),
});

const ErrorResponse = Schema.Struct({
  type: Schema.Literal("error"),
  id: Schema.Number,
  message: Schema.String,
});

const PooldWireResponse = Schema.Union([
  HelloResponse,
  OkResponse,
  SelectedResponse,
  ExhaustedResponse,
  StateResponse,
  StateAllResponse,
  ExportedStateResponse,
  ScanFileResultResponse,
  ScanBatchResultResponse,
  UsageOpenedResponse,
  UsageFlushedResponse,
  UsageRatesUpdatedResponse,
  UsageSourcesConfiguredResponse,
  UsagePreparedResponse,
  UsageSummaryResultResponse,
  UsageSubscribedResponse,
  UsageEventResponse,
  ProvOpenedResponse,
  ProvClosedResponse,
  ProvSpawnedResponse,
  ProvTerminatedResponse,
  ProvStatsResponse,
  ProvEventsResponse,
  ProvStderrResponse,
  ProvStderrEofResponse,
  ProvExitResponse,
  ProvFatalResponse,
  UsageIngestionFingerprintResponse,
  ErrorResponse,
]);
type PooldWireResponse = typeof PooldWireResponse.Type;

const decodePooldResponse = Schema.decodeUnknownEffect(PooldWireResponse);
const encodeJsonUnknown = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export class PooldSpawnFailed extends Schema.TaggedError<PooldSpawnFailed>()("PooldSpawnFailed", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to start pool daemon '${this.path}'.`;
  }
}

export class PooldHandshakeTimedOut extends Schema.TaggedError<PooldHandshakeTimedOut>()(
  "PooldHandshakeTimedOut",
  {
    timeoutMs: Schema.Number,
  },
) {
  override get message(): string {
    return `Pool daemon handshake timed out after ${this.timeoutMs}ms.`;
  }
}

export class PooldRequestTimedOut extends Schema.TaggedError<PooldRequestTimedOut>()(
  "PooldRequestTimedOut",
  {
    operation: Schema.String,
    timeoutMs: Schema.Number,
  },
) {
  override get message(): string {
    return `Pool daemon '${this.operation}' request timed out after ${this.timeoutMs}ms.`;
  }
}

export class PooldProtocolMismatch extends Schema.TaggedError<PooldProtocolMismatch>()(
  "PooldProtocolMismatch",
  {
    expectedVersion: Schema.Number,
    receivedVersion: Schema.Number,
  },
) {
  override get message(): string {
    return `Pool daemon protocol ${this.receivedVersion} is incompatible with expected protocol ${this.expectedVersion}.`;
  }
}

export class PooldUnexpectedResponse extends Schema.TaggedError<PooldUnexpectedResponse>()(
  "PooldUnexpectedResponse",
  {
    operation: Schema.String,
    expectedType: Schema.String,
    actualType: Schema.String,
  },
) {
  override get message(): string {
    return `Pool daemon '${this.operation}' returned '${this.actualType}' instead of '${this.expectedType}'.`;
  }
}

export class PooldDecodeFailed extends Schema.TaggedError<PooldDecodeFailed>()(
  "PooldDecodeFailed",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to decode pool daemon output.";
  }
}

export class PooldCommandFailed extends Schema.TaggedError<PooldCommandFailed>()(
  "PooldCommandFailed",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Pool daemon command '${this.operation}' failed.`;
  }
}

export class PooldDaemonError extends Schema.TaggedError<PooldDaemonError>()("PooldDaemonError", {
  operation: Schema.String,
  daemonMessage: Schema.String,
}) {
  override get message(): string {
    return `Pool daemon '${this.operation}' failed: ${this.daemonMessage}`;
  }
}

export class PooldExited extends Schema.TaggedError<PooldExited>()("PooldExited", {
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.NullOr(Schema.String),
}) {
  override get message(): string {
    if (this.exitCode !== null) {
      return `Pool daemon exited with code ${this.exitCode}.`;
    }
    if (this.signal !== null) {
      return `Pool daemon exited with signal ${this.signal}.`;
    }
    return "Pool daemon exited.";
  }
}

export class PooldStreamClosed extends Schema.TaggedError<PooldStreamClosed>()(
  "PooldStreamClosed",
  {},
) {
  override get message(): string {
    return "Pool daemon response stream closed unexpectedly.";
  }
}

export class PoolExhausted extends Schema.TaggedError<PoolExhausted>()("PoolExhausted", {
  poolId: Schema.String,
  threadId: Schema.String,
  nextAvailableAtMs: Schema.NullOr(Schema.Number),
}) {
  override get message(): string {
    return `Pool '${this.poolId}' is exhausted for thread '${this.threadId}'.`;
  }
}

export type PooldClientError =
  | PooldBinary.PooldBinaryError
  | PooldSpawnFailed
  | PooldHandshakeTimedOut
  | PooldRequestTimedOut
  | PooldProtocolMismatch
  | PooldUnexpectedResponse
  | PooldDecodeFailed
  | PooldCommandFailed
  | PooldDaemonError
  | PooldExited
  | PooldStreamClosed
  | PoolExhausted;

export interface PooldCommandSurface {
  readonly configure: (
    pools: ReadonlyArray<PoolInput>,
    accounts: ReadonlyArray<PoolAccountInput>,
  ) => Effect.Effect<void, PooldClientError>;
  readonly upsertAccount: (account: PoolAccountInput) => Effect.Effect<void, PooldClientError>;
  readonly removeAccount: (accountId: string) => Effect.Effect<void, PooldClientError>;
  readonly reportUsage: (snapshot: UsageSnapshotInput) => Effect.Effect<void, PooldClientError>;
  readonly reportRateLimited: (
    accountId: string,
    kind: CooldownKind,
    untilMs?: number,
  ) => Effect.Effect<void, PooldClientError>;
  readonly reportSuccess: (accountId: string) => Effect.Effect<void, PooldClientError>;
  readonly select: (
    poolId: string,
    threadId: string,
    model?: string,
  ) => Effect.Effect<Selection, PooldClientError>;
  readonly acquireTurn: (
    accountId: string,
    threadId: string,
  ) => Effect.Effect<void, PooldClientError>;
  readonly releaseTurn: (threadId: string) => Effect.Effect<void, PooldClientError>;
  readonly releaseAffinity: (threadId: string) => Effect.Effect<void, PooldClientError>;
  readonly snapshot: (poolId: string) => Effect.Effect<PoolStateSnapshot, PooldClientError>;
  readonly snapshotAll: () => Effect.Effect<ReadonlyArray<PoolStateSnapshot>, PooldClientError>;
  readonly restoreState: (state: RestoreStateInput) => Effect.Effect<void, PooldClientError>;
  readonly exportState: () => Effect.Effect<ExportedState, PooldClientError>;
  readonly scanFile: (
    input: ScanFileInput,
  ) => Effect.Effect<TranscriptScanDocument, PooldClientError>;
  readonly scanBatch: (input: ScanBatchInput) => Effect.Effect<ScanBatchResult, PooldClientError>;
  readonly usageOpen: (input: UsageOpenInput) => Effect.Effect<UsageOpenResult, PooldClientError>;
  readonly usageFlush: () => Effect.Effect<UsageFlushResult, PooldClientError>;
  readonly usageSetRates: (
    input: UsageSetRatesInput,
  ) => Effect.Effect<UsageSetRatesResult, PooldClientError>;
  readonly usageConfigureSources: (
    input: UsageConfigureSourcesInput,
  ) => Effect.Effect<UsageConfigureSourcesResult, PooldClientError>;
  readonly usagePrepare: (
    input: UsagePrepareInput,
  ) => Effect.Effect<UsagePrepareResult, PooldClientError>;
  readonly usageSummarize: (
    input: UsageSummarizeInput,
  ) => Effect.Effect<UsageSummaryResult, PooldClientError>;
  readonly usageSubscribe: (
    topics: ReadonlyArray<string>,
  ) => Effect.Effect<UsageSubscribeResult, PooldClientError>;
  readonly usageIngestionFingerprint: () => Effect.Effect<
    {
      readonly fingerprint: unknown;
      readonly hash: string;
      readonly scanGeneration: number;
      readonly persistedScanGeneration: number | null;
    },
    PooldClientError
  >;
  readonly provOpen: (input: {
    readonly sessionId: string;
    readonly provider: ProvcoreProvider;
    readonly mode?: "semantic" | "reducer";
    readonly config?: {
      readonly flushIntervalMs?: number;
      readonly maxMessageBytes?: number;
      readonly batchByteCap?: number;
      readonly batchEventCap?: number;
    };
  }) => Effect.Effect<void, PooldClientError>;
  /** Fire-and-forget byte-plane command. Daemon protocol violations surface on uncorrelated id 0. */
  readonly provInBytes: (input: {
    readonly sessionId: string;
    readonly seq: number;
    readonly bytesBase64: string;
  }) => Effect.Effect<void, PooldClientError>;
  /** Fire-and-forget EOF marker. */
  readonly provInEof: (sessionId: string) => Effect.Effect<void, PooldClientError>;
  readonly provClose: (sessionId: string) => Effect.Effect<void, PooldClientError>;
  /** Correlated process-plane spawn. Session events cannot precede the successful acknowledgement. */
  readonly provSpawn: (input: ProvSpawnInput) => Effect.Effect<ProvSpawnedResult, PooldClientError>;
  /** Fire-and-forget child stdin write. The daemon makes a skipped or duplicated seq session-fatal. */
  readonly provStdin: (input: {
    readonly sessionId: string;
    readonly seq: number;
    readonly bytesBase64: string;
  }) => Effect.Effect<void, PooldClientError>;
  /** Fire-and-forget child stdin close. */
  readonly provStdinClose: (sessionId: string) => Effect.Effect<void, PooldClientError>;
  /** Fire-and-forget best-effort child kill; provExit remains the source of truth. */
  readonly provKill: (input: {
    readonly sessionId: string;
    readonly signal?: NodeJS.Signals | string;
  }) => Effect.Effect<void, PooldClientError>;
  /**
   * Correlated session teardown. The daemon intentionally emits no provExit for
   * a terminated session and returns final reducer/backpressure statistics here.
   */
  readonly provTerminate: (
    sessionId: string,
  ) => Effect.Effect<ProvProcessStats | undefined, PooldClientError>;
  /** Daemon-lifetime process-plane totals plus active-session rows. */
  readonly provStats: (input?: {
    readonly sessionId?: string;
  }) => Effect.Effect<ProvStatsResult, PooldClientError>;
  /**
   * Fire-and-forget output-credit grant in decoded wire bytes. Credits for an
   * already removed session are ignored by the daemon because teardown
   * legitimately races consumer drain.
   */
  readonly provCredit: (input: {
    readonly sessionId: string;
    readonly bytes: number;
  }) => Effect.Effect<void, PooldClientError>;
}

export interface PooldClientService extends PooldCommandSurface {
  /** Current daemon process id, when a transport session is running. */
  readonly daemonPid: Effect.Effect<Option.Option<number>, never>;
  /**
   * Capability list from the daemon handshake (`["pool","scan"]` since the scan service
   * landed; empty for older binaries). Acquiring it lazily spawns the daemon.
   */
  readonly capabilities: Effect.Effect<ReadonlyArray<string>, PooldClientError>;
  /** Stop the current daemon process. The next command lazily starts and rehydrates a new one. */
  readonly stop: Effect.Effect<void>;
}

export class PooldClient extends Context.Service<PooldClient, PooldClientService>()(
  "stego/pool/PooldClient",
) {}

export interface PooldClientOptions {
  /**
   * Pool state is volatile inside the daemon. This hook runs after every respawn
   * so the owner can re-send configure/restoreState before the session is used.
   */
  readonly rehydrate?: (
    poold: PooldCommandSurface,
    capabilities: ReadonlyArray<string>,
  ) => Effect.Effect<void, PooldClientError>;
  /** Asynchronous usage event frames are not request responses; they are correlated by subscriptionId. */
  readonly onUsageEvent?: (subscriptionId: number, event: unknown) => void;
  /**
   * Asynchronous provcore batches are not request responses. `rawLine` is the daemon
   * output line before JSON parsing when `captureProvEventRawLines` is enabled; raw
   * passthrough events are spliced into it verbatim. It is empty otherwise.
   */
  readonly onProvEvents?: (
    sessionId: string,
    batchSeq: number,
    events: ReadonlyArray<unknown>,
    rawLine: string,
  ) => Effect.Effect<void, never>;
  /**
   * Keep a second raw-text copy of daemon stdout only when the consumer splices raw
   * ingestion frames. Process-plane consumers use parsed wireBytes and leave this off.
   */
  readonly captureProvEventRawLines?: boolean;
  /** Process-plane stderr frames are lossless and ordered by seq within each session. */
  readonly onProvStderr?: (
    sessionId: string,
    seq: number,
    bytesBase64: string,
  ) => Effect.Effect<void, never>;
  readonly onProvStderrEof?: (sessionId: string) => Effect.Effect<void, never>;
  /** Process-plane exit is emitted only after reduced stdout drained to EOF. */
  readonly onProvExit?: (
    sessionId: string,
    exitCode: number | null,
    signalCode: string | null,
    stats: ProvProcessStats | undefined,
  ) => Effect.Effect<void, never>;
  /** Session-fatal process-plane error (for example a stdin sequence gap or pipe failure). */
  readonly onProvFatal?: (sessionId: string, reason: string) => Effect.Effect<void, never>;
  /**
   * The daemon transport was invalidated (exit, stream close, or decode failure).
   * Mirror-mode sessions are session-fatal at this point; shadow mode ignores it.
   */
  readonly onSessionInvalidated?: (error: PooldClientError) => Effect.Effect<void, never>;
  /** Fire-and-forget command violations are reported by the daemon with uncorrelated id 0. */
  readonly onUncorrelatedError?: (message: string) => Effect.Effect<void, never>;
  /** Additional daemon environment, merged over the server process environment. */
  readonly environment?: NodeJS.ProcessEnv;
}

type PooldOperation =
  | "hello"
  | "configure"
  | "upsertAccount"
  | "removeAccount"
  | "reportUsage"
  | "reportRateLimited"
  | "reportSuccess"
  | "select"
  | "acquireTurn"
  | "releaseTurn"
  | "releaseAffinity"
  | "snapshot"
  | "snapshotAll"
  | "restoreState"
  | "exportState"
  | "scanFile"
  | "scanBatch"
  | "usageOpen"
  | "usageFlush"
  | "usageSetRates"
  | "usageConfigureSources"
  | "usagePrepare"
  | "usageSummarize"
  | "usageSubscribe"
  | "usageIngestionFingerprint"
  | "provOpen"
  | "provInBytes"
  | "provInEof"
  | "provClose"
  | "provSpawn"
  | "provStdin"
  | "provStdinClose"
  | "provKill"
  | "provTerminate"
  | "provStats"
  | "provCredit"
  | "waitForExit";

interface PendingRequest {
  readonly operation: PooldOperation;
  readonly deferred: Deferred.Deferred<PooldWireResponse, PooldClientError>;
}

interface PooldSessionTransport {
  readonly handle: ChildProcessSpawner.ChildProcessHandle;
  readonly pending: Ref.Ref<Map<number, PendingRequest>>;
  readonly nextRequestId: Ref.Ref<number>;
  readonly writeMutex: Semaphore.Semaphore;
}

interface PooldSession extends PooldSessionTransport {
  readonly commands: PooldCommandSurface;
  /** Filled in by the handshake before the session is published; empty for pre-scan daemons. */
  capabilities: ReadonlyArray<string>;
  readonly scope: Scope.Closeable;
}

const makePooldLineCapture = () => {
  const decoder = new TextDecoder();
  const lines: Array<string> = [];
  let pending: Array<Uint8Array> = [];
  let pendingBytes = 0;

  const pushLine = (bytes: Uint8Array) => {
    const line = decoder.decode(bytes);
    if (line.trim().length > 0) lines.push(line);
  };

  const appendLinePart = (part: Uint8Array) => {
    if (part.byteLength === 0) return;
    pending.push(part);
    pendingBytes += part.byteLength;
  };

  const finishLine = (part: Uint8Array) => {
    appendLinePart(part);
    const bytes = new Uint8Array(pendingBytes);
    let offset = 0;
    for (const pendingPart of pending) {
      bytes.set(pendingPart, offset);
      offset += pendingPart.byteLength;
    }
    pending = [];
    pendingBytes = 0;
    pushLine(bytes);
  };

  return {
    accept: (chunk: Uint8Array) => {
      let start = 0;
      for (;;) {
        const newline = chunk.indexOf(0x0a, start);
        if (newline === -1) {
          if (start < chunk.byteLength) appendLinePart(chunk.subarray(start));
          return;
        }
        finishLine(chunk.subarray(start, newline));
        start = newline + 1;
      }
    },
    next: () => lines.shift(),
  };
};

const isDecodeFailed = Schema.is(PooldDecodeFailed);

function withRequestTimeout<A>(
  effect: Effect.Effect<A, PooldClientError>,
  operation: PooldOperation,
  timeout: Duration.Duration = REQUEST_TIMEOUT,
): Effect.Effect<A, PooldClientError> {
  return effect.pipe(
    Effect.timeoutOption(timeout),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new PooldRequestTimedOut({
              operation,
              timeoutMs: Duration.toMillis(timeout),
            }),
          ),
        onSome: Effect.succeed,
      }),
    ),
  );
}

function withHandshakeTimeout(
  effect: Effect.Effect<PooldWireResponse, PooldClientError>,
): Effect.Effect<PooldWireResponse, PooldClientError> {
  return effect.pipe(
    Effect.timeoutOption(HANDSHAKE_TIMEOUT),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new PooldHandshakeTimedOut({
              timeoutMs: Duration.toMillis(HANDSHAKE_TIMEOUT),
            }),
          ),
        onSome: Effect.succeed,
      }),
    ),
  );
}

const writeFrame = (
  session: PooldSessionTransport,
  operation: PooldOperation,
  frame: Record<string, unknown>,
): Effect.Effect<void, PooldClientError> =>
  session.writeMutex.withPermits(1)(
    encodeJsonUnknown(frame).pipe(
      Effect.map((encoded) => `${encoded}\n`),
      // One complete NDJSON frame per Writable.write. Interrupting a drain wait
      // leaves the accepted buffer in Node's ordered queue (stdin has endOnDone: false).
      Effect.flatMap((encoded) =>
        Stream.run(Stream.encodeText(Stream.make(encoded)), session.handle.stdin),
      ),
      Effect.mapError(
        (cause) =>
          new PooldCommandFailed({
            operation,
            cause,
          }),
      ),
    ),
  );

const requestOnSession = Effect.fnUntraced(function* (
  session: PooldSessionTransport,
  operation: PooldOperation,
  command: Record<string, unknown>,
): Effect.fn.Return<PooldWireResponse, PooldClientError> {
  const requestId = yield* Ref.modify(session.nextRequestId, (current) => [current, current + 1]);
  const deferred = yield* Deferred.make<PooldWireResponse, PooldClientError>();
  yield* Ref.update(session.pending, (pending) => {
    const next = new Map(pending);
    next.set(requestId, { operation, deferred });
    return next;
  });
  return yield* writeFrame(session, operation, { ...command, id: requestId }).pipe(
    Effect.andThen(Deferred.await(deferred)),
    Effect.ensuring(
      Ref.update(session.pending, (pending) => {
        const next = new Map(pending);
        next.delete(requestId);
        return next;
      }),
    ),
  );
});

const unexpectedResponse = (
  operation: PooldOperation,
  expectedType: string,
  response: PooldWireResponse,
): Effect.Effect<never, PooldUnexpectedResponse> =>
  Effect.fail(
    new PooldUnexpectedResponse({
      operation,
      expectedType,
      actualType: response.type,
    }),
  );

const requestOk = (
  session: PooldSessionTransport,
  operation: PooldOperation,
  command: Record<string, unknown>,
): Effect.Effect<void, PooldClientError> =>
  withRequestTimeout(requestOnSession(session, operation, command), operation).pipe(
    Effect.flatMap((response) =>
      response.type === "ok" ? Effect.void : unexpectedResponse(operation, "ok", response),
    ),
  );

function makeCommandSurface(session: PooldSessionTransport): PooldCommandSurface {
  return {
    configure: (pools, accounts) =>
      requestOk(session, "configure", { type: "configure", pools, accounts }),
    upsertAccount: (account) =>
      requestOk(session, "upsertAccount", { type: "upsertAccount", account }),
    removeAccount: (accountId) =>
      requestOk(session, "removeAccount", { type: "removeAccount", accountId }),
    reportUsage: (snapshot) => requestOk(session, "reportUsage", { type: "reportUsage", snapshot }),
    reportRateLimited: (accountId, kind, untilMs) =>
      requestOk(session, "reportRateLimited", {
        type: "reportRateLimited",
        accountId,
        kind,
        ...(untilMs !== undefined ? { untilMs } : {}),
      }),
    reportSuccess: (accountId) =>
      requestOk(session, "reportSuccess", { type: "reportSuccess", accountId }),
    select: (poolId, threadId, model) =>
      withRequestTimeout(
        requestOnSession(session, "select", {
          type: "select",
          poolId,
          threadId,
          ...(model !== undefined ? { model } : {}),
        }),
        "select",
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "selected"
            ? Effect.succeed(response.selection)
            : unexpectedResponse("select", "selected", response),
        ),
      ),
    acquireTurn: (accountId, threadId) =>
      requestOk(session, "acquireTurn", { type: "acquireTurn", accountId, threadId }),
    releaseTurn: (threadId) => requestOk(session, "releaseTurn", { type: "releaseTurn", threadId }),
    releaseAffinity: (threadId) =>
      requestOk(session, "releaseAffinity", { type: "releaseAffinity", threadId }),
    snapshot: (poolId) =>
      withRequestTimeout(
        requestOnSession(session, "snapshot", { type: "snapshot", poolId }),
        "snapshot",
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "state"
            ? Effect.succeed(response.snapshot)
            : unexpectedResponse("snapshot", "state", response),
        ),
      ),
    snapshotAll: () =>
      withRequestTimeout(
        requestOnSession(session, "snapshotAll", { type: "snapshotAll" }),
        "snapshotAll",
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "stateAll"
            ? Effect.succeed(response.snapshots)
            : unexpectedResponse("snapshotAll", "stateAll", response),
        ),
      ),
    restoreState: (state) =>
      requestOk(session, "restoreState", {
        type: "restoreState",
        cooldowns: state.cooldowns ?? [],
        affinity: state.affinity ?? [],
      }),
    exportState: () =>
      withRequestTimeout(
        requestOnSession(session, "exportState", { type: "exportState" }),
        "exportState",
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "exportedState"
            ? Effect.succeed({
                cooldowns: response.cooldowns,
                affinity: response.affinity,
              })
            : unexpectedResponse("exportState", "exportedState", response),
        ),
      ),
    scanFile: (input) =>
      withRequestTimeout(
        requestOnSession(session, "scanFile", {
          type: "scanFile",
          path: input.path,
          provider: input.provider,
          ...(input.responseMode === undefined ? {} : { responseMode: input.responseMode }),
          ...(input.includeScanCache === undefined
            ? {}
            : { includeScanCache: input.includeScanCache }),
        }),
        "scanFile",
        SCAN_REQUEST_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "scanFileResult"
            ? Effect.succeed(response.scan as TranscriptScanDocument)
            : unexpectedResponse("scanFile", "scanFileResult", response),
        ),
      ),
    scanBatch: (input) =>
      withRequestTimeout(
        requestOnSession(session, "scanBatch", {
          type: "scanBatch",
          paths: input.paths,
          provider: input.provider,
          ...(input.parallelism === undefined ? {} : { parallelism: input.parallelism }),
          ...(input.responseMode === undefined ? {} : { responseMode: input.responseMode }),
          ...(input.includeScanCache === undefined
            ? {}
            : { includeScanCache: input.includeScanCache }),
        }),
        "scanBatch",
        SCAN_REQUEST_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "scanBatchResult"
            ? Effect.succeed({
                results: response.results as ReadonlyArray<ScanBatchEntry>,
                totalBytes: response.totalBytes,
                wallMs: response.wallMs,
                scanMs: response.scanMs,
                serializationMs: response.serializationMs,
                parallelism: response.parallelism,
                scannedFiles: response.scannedFiles,
                failedFiles: response.failedFiles,
              })
            : unexpectedResponse("scanBatch", "scanBatchResult", response),
        ),
      ),
    usageOpen: (input) =>
      withRequestTimeout(
        requestOnSession(session, "usageOpen", {
          type: "usageOpen",
          stateDir: input.stateDir,
          ...(input.legacyCacheDir === undefined ? {} : { legacyCacheDir: input.legacyCacheDir }),
        }),
        "usageOpen",
        SCAN_REQUEST_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "usageOpened"
            ? Effect.succeed({
                storeVersion: response.storeVersion,
                importedLegacyCache: response.importedLegacyCache,
                scanGeneration: response.scanGeneration,
                persistedScanGeneration: response.persistedScanGeneration,
              })
            : unexpectedResponse("usageOpen", "usageOpened", response),
        ),
      ),
    usageFlush: () =>
      withRequestTimeout(
        requestOnSession(session, "usageFlush", { type: "usageFlush" }),
        "usageFlush",
        SCAN_REQUEST_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "usageFlushed"
            ? Effect.succeed({
                scanGeneration: response.scanGeneration,
                persistedScanGeneration: response.persistedScanGeneration,
                cacheDirty: response.cacheDirty,
              })
            : unexpectedResponse("usageFlush", "usageFlushed", response),
        ),
      ),
    usageSetRates: (input) =>
      withRequestTimeout(
        requestOnSession(session, "usageSetRates", {
          type: "usageSetRates",
          ratesVersion: input.ratesVersion,
          fetchedAtMs: input.fetchedAtMs,
          documentJson: input.documentJson,
        }),
        "usageSetRates",
        USAGE_CONTROL_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "usageRatesUpdated"
            ? Effect.succeed({ accepted: response.accepted, modelCount: response.modelCount })
            : unexpectedResponse("usageSetRates", "usageRatesUpdated", response),
        ),
      ),
    usageConfigureSources: (input) =>
      withRequestTimeout(
        requestOnSession(session, "usageConfigureSources", {
          type: "usageConfigureSources",
          manifestRevision: input.manifestRevision,
          sources: input.sources,
          ...(input.watchDebounceMs === undefined
            ? {}
            : { watchDebounceMs: input.watchDebounceMs }),
        }),
        "usageConfigureSources",
        USAGE_CONTROL_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "usageSourcesConfigured"
            ? Effect.succeed({
                scanGeneration: response.scanGeneration,
                watchingSources: response.watchingSources,
              })
            : unexpectedResponse("usageConfigureSources", "usageSourcesConfigured", response),
        ),
      ),
    usagePrepare: (input) =>
      withRequestTimeout(
        requestOnSession(session, "usagePrepare", {
          type: "usagePrepare",
          manifestRevision: input.manifestRevision,
          windowStartMs: input.windowStartMs,
          windowEndMs: input.windowEndMs ?? 0,
          strictWindowMinMs: input.strictWindowMinMs ?? 0,
          strictWindowMaxMs: input.strictWindowMaxMs ?? 0,
          retentionCutoffMs: input.retentionCutoffMs ?? 0,
          ...(input.maxStaleMs === undefined ? {} : { maxStaleMs: input.maxStaleMs }),
          ...(input.reconcile === undefined ? {} : { reconcile: input.reconcile }),
          pricing: input.pricing ?? {},
        }),
        "usagePrepare",
        SCAN_REQUEST_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "usagePrepared"
            ? Effect.succeed({
                scanGeneration: response.scanGeneration,
                reconciled: response.reconciled,
                fromMemory: response.fromMemory,
                reusedTranscriptScanAtMs: response.reusedTranscriptScanAtMs,
                unlistedRateModels: response.unlistedRateModels,
                unresolvedServiceTierRecords: response.unresolvedServiceTierRecords,
                sourceDiagnostics: response.sourceDiagnostics,
                prepareDurationMs: response.prepareDurationMs,
              })
            : unexpectedResponse("usagePrepare", "usagePrepared", response),
        ),
      ),
    usageSummarize: (input) =>
      withRequestTimeout(
        requestOnSession(session, "usageSummarize", {
          type: "usageSummarize",
          scanGeneration: input.scanGeneration,
          input: input.input,
          pricing: input.pricing ?? {},
          externalSources: input.externalSources ?? [],
          serviceTierCorrections: input.serviceTierCorrections ?? [],
        }),
        "usageSummarize",
        SCAN_REQUEST_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "usageSummaryResult"
            ? Effect.succeed({
                scanGeneration: response.scanGeneration,
                buckets: response.buckets,
                sources: response.sources,
                readAtMs: response.readAtMs,
                effectiveScannedAtMs: response.effectiveScannedAtMs,
                fromMemory: response.fromMemory,
                ingestDurationMs: response.ingestDurationMs,
                materializeDurationMs: response.materializeDurationMs,
                aggregationDurationMs: response.aggregationDurationMs,
                cacheDirty: response.cacheDirty,
                provisional: response.provisional,
                duplicatesDropped: response.duplicatesDropped,
                outOfWindow: response.outOfWindow,
              })
            : unexpectedResponse("usageSummarize", "usageSummaryResult", response),
        ),
      ),
    usageSubscribe: (topics) =>
      withRequestTimeout(
        requestOnSession(session, "usageSubscribe", { type: "usageSubscribe", topics }),
        "usageSubscribe",
        USAGE_CONTROL_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "usageSubscribed"
            ? Effect.succeed({ subscriptionId: response.subscriptionId })
            : unexpectedResponse("usageSubscribe", "usageSubscribed", response),
        ),
      ),
    usageIngestionFingerprint: () =>
      withRequestTimeout(
        requestOnSession(session, "usageIngestionFingerprint", {
          type: "usageIngestionFingerprint",
        }),
        "usageIngestionFingerprint",
        USAGE_CONTROL_TIMEOUT,
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "usageIngestionFingerprint"
            ? Effect.succeed({
                fingerprint: response.fingerprint,
                hash: response.hash,
                scanGeneration: response.scanGeneration,
                persistedScanGeneration: response.persistedScanGeneration,
              })
            : unexpectedResponse(
                "usageIngestionFingerprint",
                "usageIngestionFingerprint",
                response,
              ),
        ),
      ),
    provOpen: (input) =>
      withRequestTimeout(
        requestOnSession(session, "provOpen", {
          type: "provOpen",
          sessionId: input.sessionId,
          provider: input.provider,
          mode: input.mode,
          config: input.config ?? {},
        }),
        "provOpen",
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "provOpened"
            ? Effect.void
            : unexpectedResponse("provOpen", "provOpened", response),
        ),
      ),
    provInBytes: (input) =>
      writeFrame(session, "provInBytes", {
        type: "provInBytes",
        sessionId: input.sessionId,
        seq: input.seq,
        bytes: input.bytesBase64,
      }),
    provInEof: (sessionId) =>
      writeFrame(session, "provInEof", {
        type: "provInEof",
        sessionId,
      }),
    provClose: (sessionId) =>
      withRequestTimeout(
        requestOnSession(session, "provClose", {
          type: "provClose",
          sessionId,
        }),
        "provClose",
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "provClosed"
            ? Effect.void
            : unexpectedResponse("provClose", "provClosed", response),
        ),
      ),
    provSpawn: (input) =>
      withRequestTimeout(
        requestOnSession(session, "provSpawn", {
          type: "provSpawn",
          sessionId: input.sessionId,
          ...(input.provider === undefined ? {} : { provider: input.provider }),
          ...(input.mode === undefined ? {} : { mode: input.mode }),
          ...(input.shell === undefined ? {} : { shell: input.shell }),
          argv: input.argv,
          ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
          ...(input.env === undefined
            ? {}
            : {
                env: Object.fromEntries(
                  Object.entries(input.env).filter(
                    (entry): entry is [string, string] => typeof entry[1] === "string",
                  ),
                ),
              }),
          config: input.config ?? {},
          ...(input.initialOutputCreditBytes === undefined
            ? {}
            : { initialOutputCreditBytes: input.initialOutputCreditBytes }),
        }),
        "provSpawn",
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "provSpawned"
            ? Effect.succeed({
                sessionId: response.sessionId,
                pid: response.pid,
                jobProtected: response.jobProtected,
              })
            : unexpectedResponse("provSpawn", "provSpawned", response),
        ),
      ),
    provStdin: (input) =>
      writeFrame(session, "provStdin", {
        type: "provStdin",
        sessionId: input.sessionId,
        seq: input.seq,
        bytes: input.bytesBase64,
      }),
    provStdinClose: (sessionId) =>
      writeFrame(session, "provStdinClose", {
        type: "provStdinClose",
        sessionId,
      }),
    provKill: (input) =>
      writeFrame(session, "provKill", {
        type: "provKill",
        sessionId: input.sessionId,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      }),
    provTerminate: (sessionId) =>
      withRequestTimeout(
        requestOnSession(session, "provTerminate", {
          type: "provTerminate",
          sessionId,
        }),
        "provTerminate",
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "provTerminated"
            ? Effect.succeed(response.stats)
            : unexpectedResponse("provTerminate", "provTerminated", response),
        ),
      ),
    provStats: (input) =>
      withRequestTimeout(
        requestOnSession(session, "provStats", {
          type: "provStats",
          ...(input?.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        }),
        "provStats",
      ).pipe(
        Effect.flatMap((response) =>
          response.type === "provStats"
            ? Effect.succeed({
                aggregate: response.aggregate,
                sessions: response.sessions,
              })
            : unexpectedResponse("provStats", "provStats", response),
        ),
      ),
    provCredit: (input) =>
      writeFrame(session, "provCredit", {
        type: "provCredit",
        sessionId: input.sessionId,
        bytes: input.bytes,
      }),
  };
}

/** @public */
export const make = Effect.fn("pool.pooldClient.make")(function* (input: PooldClientOptions = {}) {
  const config = yield* ServerConfig.ServerConfig;
  const binary = yield* PooldBinary.PooldBinary;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const ownerScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
    Scope.close(scope, Exit.void),
  );
  const mutex = yield* Semaphore.make(1);
  const state: { session: PooldSession | null } = { session: null };

  const failPending = Effect.fnUntraced(function* (
    session: PooldSessionTransport,
    error: PooldClientError,
  ) {
    const pending = yield* Ref.getAndSet(session.pending, new Map());
    yield* Effect.forEach(pending.values(), (request) => Deferred.fail(request.deferred, error), {
      discard: true,
    });
  });

  const processResponse = Effect.fnUntraced(function* (
    session: PooldSessionTransport,
    response: PooldWireResponse,
    rawLine: string,
  ) {
    if (response.type === "usageEvent") {
      input.onUsageEvent?.(response.subscriptionId, response.event);
      return;
    }
    if (response.type === "provEvents") {
      if (input.onProvEvents !== undefined) {
        yield* input.onProvEvents(response.sessionId, response.batchSeq, response.events, rawLine);
      }
      return;
    }
    if (response.type === "provStderr") {
      if (input.onProvStderr !== undefined) {
        yield* input.onProvStderr(response.sessionId, response.seq, response.bytes);
      }
      return;
    }
    if (response.type === "provStderrEof") {
      if (input.onProvStderrEof !== undefined) yield* input.onProvStderrEof(response.sessionId);
      return;
    }
    if (response.type === "provExit") {
      if (input.onProvExit !== undefined) {
        yield* input.onProvExit(
          response.sessionId,
          response.exitCode,
          response.signalCode,
          response.stats,
        );
      }
      return;
    }
    if (response.type === "provFatal") {
      if (input.onProvFatal !== undefined)
        yield* input.onProvFatal(response.sessionId, response.reason);
      return;
    }
    if (response.id === 0) {
      const message = response.type === "error" ? response.message : "unknown";
      if (input.onUncorrelatedError !== undefined) yield* input.onUncorrelatedError(message);
      yield* Effect.logWarning("Pool daemon rejected a command frame", {
        daemonMessage: message,
      });
      return;
    }

    const pending = yield* Ref.modify(session.pending, (current) => {
      const next = new Map(current);
      const request = next.get(response.id);
      next.delete(response.id);
      return [Option.fromUndefinedOr(request), next] as const;
    });
    if (Option.isNone(pending)) return;

    if (response.type === "error") {
      yield* Deferred.fail(
        pending.value.deferred,
        new PooldDaemonError({
          operation: pending.value.operation,
          daemonMessage: response.message,
        }),
      );
      return;
    }
    if (response.type === "exhausted") {
      yield* Deferred.fail(
        pending.value.deferred,
        new PoolExhausted({
          poolId: response.poolId,
          threadId: response.threadId,
          nextAvailableAtMs: response.nextAvailableAtMs,
        }),
      );
      return;
    }
    yield* Deferred.succeed(pending.value.deferred, response);
  });

  const closeSessionLocked = Effect.fnUntraced(function* (
    error: PooldClientError,
    expected?: PooldSession,
  ) {
    if (expected !== undefined && state.session !== expected) {
      return;
    }
    const session = state.session;
    state.session = null;
    if (session === null) return;
    yield* failPending(session, error);
    yield* Scope.close(session.scope, Exit.void).pipe(Effect.ignore);
  });

  const invalidateSession = Effect.fnUntraced(function* (
    session: PooldSession,
    error: PooldClientError,
  ) {
    // Fail waiters before taking the session mutex: startup itself holds that
    // mutex, and a daemon exit during hello must release the handshake promptly.
    yield* failPending(session, error);
    if (input.onSessionInvalidated !== undefined) {
      yield* input.onSessionInvalidated(error);
    }
    yield* mutex.withPermits(1)(closeSessionLocked(error, session));
  });

  const startSession = Effect.fnUntraced(function* (
    sessionScope: Scope.Closeable,
  ): Effect.fn.Return<PooldSession, PooldClientError, Scope.Scope> {
    const executablePath = yield* binary.resolve;
    const command = ChildProcess.make(executablePath, [], {
      cwd: config.cwd,
      ...(input.environment === undefined
        ? {}
        : { env: input.environment, extendEnv: true as const }),
      stdin: {
        stream: "pipe",
        endOnDone: false,
      },
      stdout: "pipe",
      stderr: "pipe",
      killSignal: "SIGTERM",
      forceKillAfter: Duration.seconds(2),
    });
    const handle = yield* Effect.acquireRelease(
      spawner
        .spawn(command)
        .pipe(Effect.mapError((cause) => new PooldSpawnFailed({ path: executablePath, cause }))),
      (child) => child.kill().pipe(Effect.ignore),
    );

    const pending = yield* Ref.make(new Map<number, PendingRequest>());
    const nextRequestId = yield* Ref.make(1);
    const writeMutex = yield* Semaphore.make(1);
    const transport: PooldSessionTransport = {
      handle,
      pending,
      nextRequestId,
      writeMutex,
    };
    const session: PooldSession = {
      ...transport,
      commands: makeCommandSurface(transport),
      capabilities: [],
      scope: sessionScope,
    };

    const lineCapture =
      input.onProvEvents === undefined || input.captureProvEventRawLines !== true
        ? undefined
        : makePooldLineCapture();
    const stdout =
      lineCapture === undefined
        ? handle.stdout
        : handle.stdout.pipe(Stream.tap((chunk) => Effect.sync(() => lineCapture.accept(chunk))));
    const responseFiber = yield* stdout.pipe(
      Stream.pipeThroughChannel(Ndjson.decode({ ignoreEmptyLines: true })),
      Stream.mapEffect((value) =>
        decodePooldResponse(value).pipe(
          Effect.map((response) => ({ line: lineCapture?.next() ?? "", response })),
          Effect.mapError((cause) => new PooldDecodeFailed({ cause })),
        ),
      ),
      Stream.runForEach(({ line, response }) => processResponse(session, response, line)),
      Effect.mapError((cause) =>
        isDecodeFailed(cause) ? cause : new PooldDecodeFailed({ cause }),
      ),
      Effect.forkIn(sessionScope),
    );

    yield* Effect.gen(function* () {
      const result = yield* Effect.result(Fiber.join(responseFiber));
      const error = Result.isFailure(result) ? result.failure : new PooldStreamClosed();
      yield* invalidateSession(session, error);
    }).pipe(Effect.ignore, Effect.forkIn(ownerScope));

    yield* handle.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkIn(sessionScope));

    yield* Effect.gen(function* () {
      const status = yield* handle.exitStatus.pipe(
        Effect.mapError(
          (cause) =>
            new PooldCommandFailed({
              operation: "waitForExit",
              cause,
            }),
        ),
      );
      const error =
        status._tag === "Exited"
          ? new PooldExited({ exitCode: Number(status.code), signal: null })
          : new PooldExited({ exitCode: null, signal: String(status.signal) });
      yield* invalidateSession(session, error);
    }).pipe(Effect.ignore, Effect.forkIn(ownerScope));

    const helloResponse = yield* withHandshakeTimeout(
      requestOnSession(session, "hello", { type: "hello" }),
    );
    if (helloResponse.type !== "hello") {
      return yield* new PooldUnexpectedResponse({
        operation: "hello",
        expectedType: "hello",
        actualType: helloResponse.type,
      });
    }
    if (helloResponse.protocolVersion !== POOLD_PROTOCOL_VERSION) {
      return yield* new PooldProtocolMismatch({
        expectedVersion: POOLD_PROTOCOL_VERSION,
        receivedVersion: helloResponse.protocolVersion,
      });
    }
    session.capabilities = helloResponse.capabilities ?? [];

    if (input.rehydrate !== undefined) {
      yield* input.rehydrate(session.commands, session.capabilities);
    }

    return session;
  });

  const acquireSession = mutex.withPermits(1)(
    Effect.gen(function* () {
      if (state.session !== null) {
        const running = yield* state.session.handle.isRunning.pipe(
          Effect.orElseSucceed(() => false),
        );
        if (running) {
          return state.session;
        }
        yield* closeSessionLocked(new PooldStreamClosed(), state.session);
      }

      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const sessionScope = yield* Scope.make();
          const started = yield* Effect.exit(
            restore(
              startSession(sessionScope).pipe(Effect.provideService(Scope.Scope, sessionScope)),
            ),
          );
          if (Exit.isFailure(started)) {
            yield* Scope.close(sessionScope, Exit.void).pipe(Effect.ignore);
            return yield* Effect.failCause(started.cause);
          }

          state.session = started.value;
          return started.value;
        }),
      );
    }),
  );

  yield* Effect.addFinalizer(() =>
    mutex.withPermits(1)(closeSessionLocked(new PooldStreamClosed())),
  );

  const configure: PooldClient["Service"]["configure"] = Effect.fn("PooldClient.configure")(
    function* (pools, accounts) {
      const session = yield* acquireSession;
      return yield* session.commands.configure(pools, accounts);
    },
  );

  const upsertAccount: PooldClient["Service"]["upsertAccount"] = Effect.fn(
    "PooldClient.upsertAccount",
  )(function* (account) {
    const session = yield* acquireSession;
    return yield* session.commands.upsertAccount(account);
  });

  const removeAccount: PooldClient["Service"]["removeAccount"] = Effect.fn(
    "PooldClient.removeAccount",
  )(function* (accountId) {
    const session = yield* acquireSession;
    return yield* session.commands.removeAccount(accountId);
  });

  const reportUsage: PooldClient["Service"]["reportUsage"] = Effect.fn("PooldClient.reportUsage")(
    function* (snapshot) {
      const session = yield* acquireSession;
      return yield* session.commands.reportUsage(snapshot);
    },
  );

  const reportRateLimited: PooldClient["Service"]["reportRateLimited"] = Effect.fn(
    "PooldClient.reportRateLimited",
  )(function* (accountId, kind, untilMs) {
    const session = yield* acquireSession;
    return yield* session.commands.reportRateLimited(accountId, kind, untilMs);
  });

  const reportSuccess: PooldClient["Service"]["reportSuccess"] = Effect.fn(
    "PooldClient.reportSuccess",
  )(function* (accountId) {
    const session = yield* acquireSession;
    return yield* session.commands.reportSuccess(accountId);
  });

  const select: PooldClient["Service"]["select"] = Effect.fn("PooldClient.select")(
    function* (poolId, threadId, model) {
      const session = yield* acquireSession;
      return yield* session.commands.select(poolId, threadId, model);
    },
  );

  const acquireTurn: PooldClient["Service"]["acquireTurn"] = Effect.fn("PooldClient.acquireTurn")(
    function* (accountId, threadId) {
      const session = yield* acquireSession;
      return yield* session.commands.acquireTurn(accountId, threadId);
    },
  );

  const releaseTurn: PooldClient["Service"]["releaseTurn"] = Effect.fn("PooldClient.releaseTurn")(
    function* (threadId) {
      const session = yield* acquireSession;
      return yield* session.commands.releaseTurn(threadId);
    },
  );

  const releaseAffinity: PooldClient["Service"]["releaseAffinity"] = Effect.fn(
    "PooldClient.releaseAffinity",
  )(function* (threadId) {
    const session = yield* acquireSession;
    return yield* session.commands.releaseAffinity(threadId);
  });

  const snapshot: PooldClient["Service"]["snapshot"] = Effect.fn("PooldClient.snapshot")(
    function* (poolId) {
      const session = yield* acquireSession;
      return yield* session.commands.snapshot(poolId);
    },
  );

  const snapshotAll: PooldClient["Service"]["snapshotAll"] = Effect.fn("PooldClient.snapshotAll")(
    function* () {
      const session = yield* acquireSession;
      return yield* session.commands.snapshotAll();
    },
  );

  const restoreState: PooldClient["Service"]["restoreState"] = Effect.fn(
    "PooldClient.restoreState",
  )(function* (exportedState) {
    const session = yield* acquireSession;
    return yield* session.commands.restoreState(exportedState);
  });

  const exportState: PooldClient["Service"]["exportState"] = Effect.fn("PooldClient.exportState")(
    function* () {
      const session = yield* acquireSession;
      return yield* session.commands.exportState();
    },
  );

  const scanFile: PooldClient["Service"]["scanFile"] = Effect.fn("PooldClient.scanFile")(
    function* (input) {
      const session = yield* acquireSession;
      return yield* session.commands.scanFile(input);
    },
  );

  const scanBatch: PooldClient["Service"]["scanBatch"] = Effect.fn("PooldClient.scanBatch")(
    function* (input) {
      const session = yield* acquireSession;
      return yield* session.commands.scanBatch(input);
    },
  );

  const usageOpen: PooldClient["Service"]["usageOpen"] = Effect.fn("PooldClient.usageOpen")(
    function* (input) {
      const session = yield* acquireSession;
      return yield* session.commands.usageOpen(input);
    },
  );
  const usageFlush: PooldClient["Service"]["usageFlush"] = Effect.fn("PooldClient.usageFlush")(
    function* () {
      const session = yield* acquireSession;
      return yield* session.commands.usageFlush();
    },
  );
  const usageSetRates: PooldClient["Service"]["usageSetRates"] = Effect.fn(
    "PooldClient.usageSetRates",
  )(function* (input) {
    const session = yield* acquireSession;
    return yield* session.commands.usageSetRates(input);
  });
  const usageConfigureSources: PooldClient["Service"]["usageConfigureSources"] = Effect.fn(
    "PooldClient.usageConfigureSources",
  )(function* (input) {
    const session = yield* acquireSession;
    return yield* session.commands.usageConfigureSources(input);
  });
  const usagePrepare: PooldClient["Service"]["usagePrepare"] = Effect.fn(
    "PooldClient.usagePrepare",
  )(function* (input) {
    const session = yield* acquireSession;
    return yield* session.commands.usagePrepare(input);
  });
  const usageSummarize: PooldClient["Service"]["usageSummarize"] = Effect.fn(
    "PooldClient.usageSummarize",
  )(function* (input) {
    const session = yield* acquireSession;
    return yield* session.commands.usageSummarize(input);
  });
  const usageSubscribe: PooldClient["Service"]["usageSubscribe"] = Effect.fn(
    "PooldClient.usageSubscribe",
  )(function* (topics) {
    const session = yield* acquireSession;
    return yield* session.commands.usageSubscribe(topics);
  });
  const usageIngestionFingerprint: PooldClient["Service"]["usageIngestionFingerprint"] = Effect.fn(
    "PooldClient.usageIngestionFingerprint",
  )(function* () {
    const session = yield* acquireSession;
    return yield* session.commands.usageIngestionFingerprint();
  });

  const provOpen: PooldClient["Service"]["provOpen"] = Effect.fn("PooldClient.provOpen")(
    function* (input) {
      const session = yield* acquireSession;
      return yield* session.commands.provOpen(input);
    },
  );
  const provInBytes: PooldClient["Service"]["provInBytes"] = Effect.fnUntraced(function* (input) {
    const session = yield* acquireSession;
    return yield* session.commands.provInBytes(input);
  });
  const provInEof: PooldClient["Service"]["provInEof"] = Effect.fnUntraced(function* (sessionId) {
    const session = yield* acquireSession;
    return yield* session.commands.provInEof(sessionId);
  });
  const provClose: PooldClient["Service"]["provClose"] = Effect.fn("PooldClient.provClose")(
    function* (sessionId) {
      const session = yield* acquireSession;
      return yield* session.commands.provClose(sessionId);
    },
  );
  const provSpawn: PooldClient["Service"]["provSpawn"] = Effect.fn("PooldClient.provSpawn")(
    function* (input) {
      const session = yield* acquireSession;
      return yield* session.commands.provSpawn(input);
    },
  );
  const provStdin: PooldClient["Service"]["provStdin"] = Effect.fnUntraced(function* (input) {
    const session = yield* acquireSession;
    return yield* session.commands.provStdin(input);
  });
  const provStdinClose: PooldClient["Service"]["provStdinClose"] = Effect.fnUntraced(
    function* (sessionId) {
      const session = yield* acquireSession;
      return yield* session.commands.provStdinClose(sessionId);
    },
  );
  const provKill: PooldClient["Service"]["provKill"] = Effect.fnUntraced(function* (input) {
    const session = yield* acquireSession;
    return yield* session.commands.provKill(input);
  });
  const provTerminate: PooldClient["Service"]["provTerminate"] = Effect.fn(
    "PooldClient.provTerminate",
  )(function* (sessionId) {
    const session = yield* acquireSession;
    return yield* session.commands.provTerminate(sessionId);
  });
  const provStats: PooldClient["Service"]["provStats"] = Effect.fn("PooldClient.provStats")(
    function* (input) {
      const session = yield* acquireSession;
      return yield* session.commands.provStats(input);
    },
  );
  const provCredit: PooldClient["Service"]["provCredit"] = Effect.fnUntraced(function* (input) {
    const session = yield* acquireSession;
    return yield* session.commands.provCredit(input);
  });

  const capabilities: PooldClient["Service"]["capabilities"] = Effect.map(
    acquireSession,
    (session) => session.capabilities,
  ).pipe(Effect.withSpan("PooldClient.capabilities"));

  const stop: PooldClient["Service"]["stop"] = mutex
    .withPermits(1)(closeSessionLocked(new PooldStreamClosed()))
    .pipe(Effect.withSpan("PooldClient.stop"));

  return PooldClient.of({
    configure,
    upsertAccount,
    removeAccount,
    reportUsage,
    reportRateLimited,
    reportSuccess,
    select,
    acquireTurn,
    releaseTurn,
    releaseAffinity,
    snapshot,
    snapshotAll,
    restoreState,
    exportState,
    scanFile,
    scanBatch,
    usageOpen,
    usageFlush,
    usageSetRates,
    usageConfigureSources,
    usagePrepare,
    usageSummarize,
    usageSubscribe,
    usageIngestionFingerprint,
    provOpen,
    provInBytes,
    provInEof,
    provClose,
    provSpawn,
    provStdin,
    provStdinClose,
    provKill,
    provTerminate,
    provStats,
    provCredit,
    capabilities,
    daemonPid: Effect.sync(() => Option.fromUndefinedOr(state.session?.handle.pid)),
    stop,
  });
});

export const layer = (input: PooldClientOptions = {}) => Layer.effect(PooldClient, make(input));
