#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalConsoleInEffect:off -- a measurement script driving real files and processes.
// Measures the transcript scanning hot path end to end on one corpus directory: the
// TypeScript reader at production concurrency against the wired daemon scanBatch path
// (transport, JSON.parse, file-identity injection, dedupe). Both sides must produce
// identical committed+deduped records; the run verifies it and says so.
//
//   node apps/server/scripts/bench-usage-scan.ts <corpus-dir> [--provider claude|codex] [--iterations N]
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeFSP from "node:fs/promises";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { TranscriptUsageFormat, UsageRecord } from "@stego-dev/provider-core/server/usage";

import * as ServerConfig from "../src/config.ts";
import * as PooldBinary from "../src/pool/PooldBinary.ts";
import * as PooldClient from "../src/pool/PooldClient.ts";
import { claudeUsageFormat } from "../src/provider/Drivers/claudeUsage.ts";
import { codexUsageFormat } from "../src/provider/Drivers/codexUsage.ts";
import { dedupeWithinFile } from "../src/usage/usageScanCache.ts";
import { readTranscriptRecords } from "../src/usage/usageTranscriptReader.ts";

// Keep in sync with UsageService.ts: chunk sizing and pipelining of the wired path.
const DAEMON_SCAN_CHUNK_BYTES = 64 * 1024 * 1024;
const DAEMON_SCAN_CHUNK_FILES = 512;
const DAEMON_SCAN_BATCH_CONCURRENCY = 2;
const TRANSCRIPT_READ_CONCURRENCY = 4;

function usage(): never {
  console.error(
    "usage: node apps/server/scripts/bench-usage-scan.ts <corpus-dir> [--provider claude|codex] [--iterations N]",
  );
  process.exit(2);
}

const args = process.argv.slice(2);
const corpusDir = args[0] !== undefined && !args[0].startsWith("--") ? args[0] : undefined;
if (corpusDir === undefined || !NodeFS.existsSync(corpusDir)) usage();
const flagValue = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const providerArg = flagValue("--provider");
const provider = (providerArg ??
  (corpusDir.includes("codex") ? "codex" : "claude")) as PooldClient.ScanProvider;
if (provider !== "claude" && provider !== "codex") usage();
const iterations = Number(flagValue("--iterations") ?? "3") || 3;

const format: TranscriptUsageFormat<never> = (
  provider === "claude" ? claudeUsageFormat : codexUsageFormat
) as TranscriptUsageFormat<never>;

interface CorpusFile {
  readonly path: string;
  readonly size: number;
}

const files: CorpusFile[] = NodeFS.readdirSync(corpusDir)
  .filter((name) => name.endsWith(".jsonl"))
  .sort()
  .map((name) => {
    const path = NodePath.join(corpusDir, name);
    return { path, size: NodeFS.statSync(path).size };
  });
if (files.length === 0) {
  console.error(`no .jsonl files in ${corpusDir}`);
  process.exit(2);
}
const inputBytes = files.reduce((sum, file) => sum + file.size, 0);

function fingerprint(byFile: ReadonlyArray<readonly UsageRecord[]>): string {
  let records = 0;
  let tokens = 0;
  let costMilli = 0;
  const keys = new Map<string, number>();
  for (const fileRecords of byFile) {
    records += fileRecords.length;
    for (const record of fileRecords) {
      tokens +=
        record.totals.uncachedInputTokens +
        record.totals.cachedInputTokens +
        record.totals.cacheCreationTokens +
        record.totals.outputTokens;
      if (record.reportedCostUsd !== null) costMilli += Math.round(record.reportedCostUsd * 1000);
      if (record.dedupeKey !== null)
        keys.set(record.dedupeKey, (keys.get(record.dedupeKey) ?? 0) + 1);
    }
  }
  let keyHash = 0;
  for (const [key, count] of [...keys].sort()) {
    for (let index = 0; index < key.length; index += 1) {
      keyHash = (Math.imul(keyHash, 31) + key.charCodeAt(index) * count) >>> 0;
    }
  }
  return `${records}:${tokens}:${costMilli}:${keys.size}:${keyHash}`;
}

const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
};

const sameCanonicalRecords = (
  left: ReadonlyArray<readonly UsageRecord[]>,
  right: ReadonlyArray<readonly UsageRecord[]>,
) =>
  left.length === right.length &&
  left.every((rows, index) => canonicalJson(rows) === canonicalJson(right[index]));

/** Production's pre-daemon path: per-file TypeScript reads with bounded concurrency. */
async function scanWithTypescript(): Promise<{
  readonly wallMs: number;
  readonly deduped: ReadonlyArray<readonly UsageRecord[]>;
}> {
  const started = performance.now();
  const deduped: Array<readonly UsageRecord[]> = Array.from({ length: files.length });
  let cursor = 0;
  const worker = async () => {
    while (cursor < files.length) {
      const index = cursor;
      cursor += 1;
      const file = files[index]!;
      const parsed = await readTranscriptRecords(file.path, format);
      deduped[index] = parsed === null ? [] : dedupeWithinFile(parsed.records);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(TRANSCRIPT_READ_CONCURRENCY, files.length) }, worker),
  );
  return { wallMs: performance.now() - started, deduped };
}

function chunkFiles(): ReadonlyArray<readonly CorpusFile[]> {
  const chunks: CorpusFile[][] = [];
  let current: CorpusFile[] = [];
  let currentBytes = 0;
  for (const file of files) {
    if (
      current.length > 0 &&
      (currentBytes + file.size > DAEMON_SCAN_CHUNK_BYTES ||
        current.length >= DAEMON_SCAN_CHUNK_FILES)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(file);
    currentBytes += file.size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

const mib = (bytes: number) => bytes / (1024 * 1024);
const mibPerSec = (bytes: number, ms: number) => ((bytes / (1024 * 1024)) * 1000) / ms;
const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

const fileIndexByPath = new Map(files.map((file, index) => [file.path, index] as const));
// Kept outside the Effect program: measuring a trusted daemon response cannot introduce
// user-controlled cyclic values, and this diagnostic must not allocate a schema round-trip.
const responseJsonBytes = (value: unknown) => JSON.stringify(value).length;

const program = Effect.gen(function* () {
  const client = yield* PooldClient.make({}).pipe(Effect.provide(PooldBinary.layer));

  const recordsFromScan = (scan: PooldClient.TranscriptScanDocument): readonly UsageRecord[] => {
    const projection = scan.scanCacheProjection;
    if (projection !== undefined) {
      const decoded = PooldClient.decodeScanCacheRecordRows(
        projection.committedRecords,
        projection.models,
        projection.sessions,
        scan.provider,
      );
      if (decoded === null) throw new Error(`malformed scan-cache projection for ${scan.path}`);
      return decoded as readonly UsageRecord[];
    }
    return dedupeWithinFile((scan.records ?? []) as readonly UsageRecord[]);
  };

  /** One wired daemon mode: scanBatch chunks, transport, conversion, and file-id injection. */
  const scanWithDaemon = Effect.fnUntraced(function* (responseMode: PooldClient.ScanResponseMode) {
    const started = yield* Effect.sync(() => performance.now());
    const deduped: Array<readonly UsageRecord[]> = Array.from({ length: files.length });
    let wireBytes = 0;
    let postMs = 0;
    let daemonScanMs = 0;
    let daemonWallMs = 0;
    const chunks = chunkFiles();
    yield* Effect.forEach(
      chunks,
      Effect.fnUntraced(function* (chunk) {
        const batch = yield* client.scanBatch({
          paths: chunk.map((file) => file.path),
          provider,
          responseMode,
        });
        wireBytes += responseJsonBytes(batch);
        daemonScanMs += batch.scanMs;
        daemonWallMs += batch.wallMs;
        const postStarted = performance.now();
        yield* Effect.promise(() =>
          Promise.all(
            batch.results.map(async (result) => {
              if (result.status !== "ok") return;
              const index = fileIndexByPath.get(result.path);
              if (index === undefined) return;
              // fileId injection is part of the wired cost, even though the bench never resumes.
              await NodeFSP.stat(result.path, { bigint: true }).catch(() => undefined);
              deduped[index] = recordsFromScan(result.scan);
            }),
          ),
        );
        postMs += performance.now() - postStarted;
      }),
      { concurrency: DAEMON_SCAN_BATCH_CONCURRENCY, discard: true },
    );
    const wallMs = (yield* Effect.sync(() => performance.now())) - started;
    return { wallMs, deduped, wireBytes, postMs, daemonScanMs, daemonWallMs };
  });

  // Warm the TypeScript parser machinery and both daemon response modes once, untimed.
  const warmupTs = yield* Effect.promise(() => scanWithTypescript());
  const warmupFull = yield* scanWithDaemon("full");
  const warmupCompact = yield* scanWithDaemon("scanCache");
  // The untimed warmup performs the strict byte-for-byte canonical-record parity check;
  // timed iterations use the cheap fingerprint only as a regression tripwire.
  const warmupIdentity =
    sameCanonicalRecords(warmupTs.deduped, warmupFull.deduped) &&
    sameCanonicalRecords(warmupTs.deduped, warmupCompact.deduped)
      ? "exact match"
      : "MISMATCH";

  const tsWalls: number[] = [];
  const fullWalls: number[] = [];
  const compactWalls: number[] = [];
  let identity = warmupIdentity;
  let recordCount = 0;
  let fullStats = warmupFull;
  let compactStats = warmupCompact;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const ts = yield* Effect.promise(() => scanWithTypescript());
    tsWalls.push(ts.wallMs);
    const full = yield* scanWithDaemon("full");
    fullWalls.push(full.wallMs);
    fullStats = full;
    const compact = yield* scanWithDaemon("scanCache");
    compactWalls.push(compact.wallMs);
    compactStats = compact;
    if (
      fingerprint(ts.deduped) !== fingerprint(full.deduped) ||
      fingerprint(ts.deduped) !== fingerprint(compact.deduped)
    ) {
      identity = "MISMATCH";
    }
    recordCount = ts.deduped.reduce((sum, rows) => sum + rows.length, 0);
  }

  // Daemon-side timings for single unchunked probes, splitting scan work from transport/parse.
  const fullProbe = yield* client.scanBatch({
    paths: files.map((file) => file.path),
    provider,
    responseMode: "full",
  });
  const compactProbe = yield* client.scanBatch({
    paths: files.map((file) => file.path),
    provider,
    responseMode: "scanCache",
  });

  const tsMedian = median(tsWalls);
  const fullMedian = median(fullWalls);
  const compactMedian = median(compactWalls);
  yield* Effect.sync(() => {
    const formatWalls = (walls: readonly number[]) =>
      walls.map((wall) => wall.toFixed(0)).join(", ");
    const daemonLine = (
      label: string,
      walls: readonly number[],
      medianMs: number,
      stats: typeof compactStats,
      probe: typeof compactProbe,
    ) => [
      `${label}:`,
      `  median ${medianMs.toFixed(1)} ms  (${mibPerSec(inputBytes, medianMs).toFixed(0)} MiB/s)   [${formatWalls(walls)}]`,
      `  wire ${mib(stats.wireBytes).toFixed(2)} MiB, daemon scan ${stats.daemonScanMs.toFixed(1)} ms / wall ${stats.daemonWallMs.toFixed(1)} ms, TS post ${stats.postMs.toFixed(1)} ms`,
      `  unchunked probe: scan ${probe.scanMs.toFixed(1)} ms, wall ${probe.wallMs.toFixed(1)} ms`,
    ];
    const lines = [
      "",
      `corpus: ${files.length} files, ${mib(inputBytes).toFixed(2)} MiB input, provider ${provider}`,
      `committed+deduped records per full scan: ${recordCount}`,
      `identity (TypeScript vs full vs scanCache): ${identity}`,
      "",
      `TypeScript reader baseline (concurrency ${TRANSCRIPT_READ_CONCURRENCY}):`,
      `  median ${tsMedian.toFixed(1)} ms  (${mibPerSec(inputBytes, tsMedian).toFixed(0)} MiB/s)   [${formatWalls(tsWalls)}]`,
      "",
      ...daemonLine(
        "daemon full object rows (previous wire)",
        fullWalls,
        fullMedian,
        fullStats,
        fullProbe,
      ),
      "",
      ...daemonLine(
        "daemon scanCache compact rows (new wire)",
        compactWalls,
        compactMedian,
        compactStats,
        compactProbe,
      ),
      "",
      `end-to-end speedup vs TypeScript: full ${(tsMedian / fullMedian).toFixed(2)}x, scanCache ${(tsMedian / compactMedian).toFixed(2)}x`,
      `wire reduction full -> scanCache: ${((1 - compactStats.wireBytes / fullStats.wireBytes) * 100).toFixed(1)}%`,
      `compact improvement over previous daemon wire: ${(fullMedian / compactMedian).toFixed(2)}x`,
      "",
      "wire bytes are the client-side re-encoded scanBatch payload (excluding the constant type/id envelope); for these corpora JSON.stringify reproduces the daemon's compact byte representation.",
      "",
    ];
    console.log(lines.join("\n"));
    if (identity !== "exact match") process.exitCode = 1;
  });
});

const layer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), {
    prefix: "stego-bench-usage-scan-",
  }).pipe(Layer.provide(NodeServices.layer)),
  NodeServices.layer,
);

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(layer)));
