// @effect-diagnostics nodeBuiltinImport:off -- degraded daemon recovery intentionally reads the
// daemon's SQLite image synchronously when no daemon process is available to serve it.
import * as NodeSqlite from "node:sqlite";
import * as NodeZlib from "node:zlib";

import type { UsageProviderKind } from "@stego-dev/contracts";
import type { UsageRecord, UsageSpeed } from "@stego-dev/provider-core/server/usage";

import type { CachedFile } from "./usageScanCache.ts";

export const USAGE_SQLITE_CACHE_FILE_NAME = "usage-scan-cache-v1.sqlite";
const PAYLOAD_SCHEMA = "stego-usage-file-payload/v1";
const SPEEDS: readonly UsageSpeed[] = ["standard", "fast", "ultrafast"];

export interface UsageSqliteCacheSnapshot {
  readonly files: ReadonlyArray<readonly [string, CachedFile]>;
  readonly sources: ReadonlyArray<
    readonly [
      string,
      {
        readonly dir: string;
        readonly volumeId: string;
      },
    ]
  >;
  readonly coveredSince: ReadonlyArray<readonly [string, number]>;
  readonly persistedScanGeneration: number;
}

type CompactRow = readonly unknown[];

const finiteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const decodeRow = (
  row: CompactRow,
  models: readonly string[],
  sessions: readonly string[],
): UsageRecord | null => {
  if (!Array.isArray(row) || row.length < 12) return null;
  const timestampMs = finiteNumber(row[0]);
  const model = typeof row[1] === "number" ? models[row[1]] : undefined;
  const sessionId = typeof row[2] === "number" ? sessions[row[2]] : undefined;
  const uncachedInputTokens = finiteNumber(row[3]);
  const cachedInputTokens = finiteNumber(row[4]);
  const cacheCreationTokens = finiteNumber(row[5]);
  const outputTokens = finiteNumber(row[6]);
  const reasoningTokens = finiteNumber(row[7]);
  const speedIndex = finiteNumber(row[10]);
  const flags = finiteNumber(row[11]);
  if (
    timestampMs === null ||
    model === undefined ||
    sessionId === undefined ||
    uncachedInputTokens === null ||
    cachedInputTokens === null ||
    cacheCreationTokens === null ||
    outputTokens === null ||
    reasoningTokens === null ||
    speedIndex === null ||
    flags === null ||
    flags < 0 ||
    flags > 15 ||
    !Number.isInteger(flags)
  ) {
    return null;
  }
  const speed = SPEEDS[speedIndex];
  if (speed === undefined) return null;
  let cursor = 12;
  let rateModel: string | undefined;
  let cacheCreation1hTokens: number | undefined;
  let modelCalls: number | undefined;
  let unresolvedServiceTierTurnId: string | undefined;
  if ((flags & 1) !== 0) {
    const index = finiteNumber(row[cursor++]);
    rateModel = index === null ? undefined : models[index];
    if (rateModel === undefined) return null;
  }
  if ((flags & 2) !== 0) {
    const value = finiteNumber(row[cursor++]);
    if (value === null) return null;
    cacheCreation1hTokens = value;
  }
  if ((flags & 4) !== 0) {
    const value = finiteNumber(row[cursor++]);
    if (value === null) return null;
    modelCalls = value;
  }
  if ((flags & 8) !== 0) {
    const value = row[cursor++];
    if (typeof value !== "string") return null;
    unresolvedServiceTierTurnId = value;
  }
  if (cursor !== row.length) return null;
  return {
    provider: "claude",
    timestampMs,
    model,
    ...(rateModel === undefined ? {} : { rateModel }),
    sessionId,
    totals: {
      uncachedInputTokens,
      cachedInputTokens,
      cacheCreationTokens,
      outputTokens,
      reasoningTokens,
    },
    ...(cacheCreation1hTokens === undefined ? {} : { cacheCreation1hTokens }),
    reportedCostUsd: typeof row[9] === "number" && Number.isFinite(row[9]) ? row[9] : null,
    dedupeKey: typeof row[8] === "string" ? row[8] : null,
    speed,
    ...(modelCalls === undefined ? {} : { modelCalls }),
    ...(unresolvedServiceTierTurnId === undefined ? {} : { unresolvedServiceTierTurnId }),
  };
};

const decodeRows = (
  rows: unknown,
  models: readonly string[],
  sessions: readonly string[],
  provider: UsageProviderKind,
): UsageRecord[] | null => {
  if (!Array.isArray(rows)) return null;
  const decoded: UsageRecord[] = [];
  for (const row of rows) {
    const record = decodeRow(row as CompactRow, models, sessions);
    if (record === null) return null;
    decoded.push({ ...record, provider });
  }
  return decoded;
};

const decodePayload = (
  encoding: number,
  payload: Uint8Array,
  provider: UsageProviderKind,
): Pick<CachedFile, "records" | "tailRecords" | "malformedRecords"> | null => {
  try {
    const jsonBytes =
      encoding === 0
        ? payload
        : encoding === 1
          ? NodeZlib.zstdDecompressSync(Buffer.from(payload))
          : null;
    if (jsonBytes === null) return null;
    const document = JSON.parse(Buffer.from(jsonBytes).toString("utf8")) as {
      readonly schema?: unknown;
      readonly models?: unknown;
      readonly sessions?: unknown;
      readonly committedRecords?: unknown;
      readonly tailRecords?: unknown;
      readonly malformedRecords?: unknown;
    };
    if (
      document.schema !== PAYLOAD_SCHEMA ||
      !Array.isArray(document.models) ||
      !Array.isArray(document.sessions) ||
      document.models.some((value) => typeof value !== "string") ||
      document.sessions.some((value) => typeof value !== "string")
    ) {
      return null;
    }
    const models = document.models as readonly string[];
    const sessions = document.sessions as readonly string[];
    const records = decodeRows(document.committedRecords, models, sessions, provider);
    const tailRecords = decodeRows(document.tailRecords, models, sessions, provider);
    if (
      records === null ||
      tailRecords === null ||
      !Array.isArray(document.malformedRecords) ||
      document.malformedRecords.some(
        (value) => typeof value !== "number" || !Number.isFinite(value),
      )
    ) {
      return null;
    }
    return {
      records,
      tailRecords,
      malformedRecords: document.malformedRecords as readonly number[],
    };
  } catch {
    return null;
  }
};

/**
 * Read the daemon-owned SQLite scan cache without writing to it. This is only a degraded-mode
 * rehydration path; any malformed row invalidates that file entry, never the whole snapshot.
 */
export function readUsageSqliteCache(storePath: string): UsageSqliteCacheSnapshot | null {
  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(storePath, { readOnly: true });
    const metaRows = database
      .prepare("SELECT key, value FROM meta")
      .all() as unknown as ReadonlyArray<{ readonly key: string; readonly value: string }>;
    const meta = new Map(metaRows.map((row) => [row.key, row.value]));
    if (meta.get("schema_version") !== "1") return null;
    const persistedScanGeneration = Number(meta.get("persisted_scan_generation") ?? 0);

    const files: Array<readonly [string, CachedFile]> = [];
    const fileRows = database
      .prepare(
        `SELECT path, provider, size, mtime_ms, file_id, resume_offset, guard_length, guard_hash,
                state_json, payload_encoding, payload
         FROM files ORDER BY cache_order`,
      )
      .all() as unknown as ReadonlyArray<{
      readonly path: string;
      readonly provider: string;
      readonly size: number;
      readonly mtime_ms: number;
      readonly file_id: string | null;
      readonly resume_offset: number;
      readonly guard_length: number;
      readonly guard_hash: number;
      readonly state_json: string;
      readonly payload_encoding: number;
      readonly payload: Uint8Array;
    }>;
    for (const row of fileRows) {
      const provider = row.provider as UsageProviderKind;
      const usage = decodePayload(row.payload_encoding, row.payload, provider);
      if (usage === null) continue;
      let state: unknown = null;
      try {
        state = JSON.parse(row.state_json);
      } catch {
        continue;
      }
      files.push([
        row.path,
        {
          size: row.size,
          mtimeMs: row.mtime_ms,
          provider,
          ...usage,
          position: {
            ...(row.file_id === null ? {} : { fileId: row.file_id }),
            resumeOffset: row.resume_offset,
            guardLength: row.guard_length,
            guardHash: row.guard_hash,
            state,
          },
        },
      ]);
    }

    const sourceRows = database
      .prepare(
        "SELECT hex(source_key) AS source_key_hex, dir, volume_id, covered_since_ms FROM sources ORDER BY ordinal",
      )
      .all() as unknown as ReadonlyArray<{
      readonly source_key_hex: string;
      readonly dir: string;
      readonly volume_id: string | null;
      readonly covered_since_ms: number | null;
    }>;
    const decodeHexText = (hex: string) => Buffer.from(hex, "hex").toString("utf8");
    return {
      files,
      sources: sourceRows.map((row) => [
        // node:sqlite truncates TEXT values at embedded NUL; source keys use NUL as their
        // provider/directory separator, so they are read as hex and decoded here.
        decodeHexText(row.source_key_hex),
        { dir: row.dir, volumeId: row.volume_id ?? "" },
      ]),
      coveredSince: sourceRows.flatMap((row) =>
        row.covered_since_ms === null
          ? []
          : [[decodeHexText(row.source_key_hex), row.covered_since_ms] as const],
      ),
      persistedScanGeneration: Number.isFinite(persistedScanGeneration)
        ? persistedScanGeneration
        : 0,
    };
  } catch {
    return null;
  } finally {
    try {
      database?.close();
    } catch {
      // Closing a read-only recovery snapshot must never mask the original decode result.
    }
  }
}
