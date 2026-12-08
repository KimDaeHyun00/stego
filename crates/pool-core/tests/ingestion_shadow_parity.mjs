#!/usr/bin/env node
/* oxlint-disable stego/namespace-node-imports -- conformance utility, not product code. */
// Cross-runtime ingestion shadow harness: the production TypeScript reader/walker/deduper
// oracle versus the real stego-poold usage actor over its NDJSON wire. Committed cache
// fingerprints must be byte-identical after canonical JSON ordering.
import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import {
  listTranscriptFiles,
  readTranscriptRecords,
} from "../../../apps/server/src/usage/usageTranscriptReader.ts";
import { dedupeWithinFile } from "../../../apps/server/src/usage/usageScanCache.ts";
import {
  UsageAggregator,
  resolveModelAliases,
} from "../../../apps/server/src/usage/usageAggregation.ts";
import {
  createOverrideRateTable,
  parseRateTable,
} from "../../../apps/server/src/usage/usagePricing.ts";
import { TEST_FORMATS } from "../../../apps/server/src/usage/usageTestFormats.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const corpus = path.join(repo, "crates/transcript-corpus");
const windowsBinary = path.join(repo, "crates/target/debug/stego-poold.exe");
const binary = fs.existsSync(windowsBinary)
  ? windowsBinary
  : path.join(repo, "crates/target/debug/stego-poold");
if (!fs.existsSync(binary)) {
  console.error(
    `missing ${binary}; run: cargo build --manifest-path crates/Cargo.toml -p stego-pool-core`,
  );
  process.exit(2);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => value[key] !== undefined)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}
const canonText = (value) => JSON.stringify(canonical(value));
const fingerprintHash = (value) =>
  crypto.createHash("sha256").update(canonText(value), "utf8").digest("hex");

function usageRecord(record) {
  // Parser records are already immutable logical values. Copying the enumerable own fields here
  // keeps cache entries independent of reader object identity while preserving undefined-vs-null.
  return { ...record, totals: { ...record.totals } };
}

class TypescriptIngestionOracle {
  constructor(manifest) {
    this.manifest = manifest;
    this.fileCache = new Map();
    this.coveredSince = new Map();
    this.lastFullScans = new Map();
  }

  cover(source, windowStartMs) {
    if ((this.coveredSince.get(source.sourceKey) ?? Infinity) <= windowStartMs) return;
    this.coveredSince.set(source.sourceKey, windowStartMs);
  }

  recordFullScan(source, windowStartMs, scannedAtMs) {
    const current = this.lastFullScans.get(source.sourceKey) ?? [];
    const kept = current.filter((entry) => entry.windowStartMs < windowStartMs).slice(-31);
    kept.push({ scannedAtMs, windowStartMs });
    this.lastFullScans.set(source.sourceKey, kept);
  }

  freshFullScanAtMs(source, windowStartMs, nowMs, maxStaleMs) {
    const entries = this.lastFullScans.get(source.sourceKey);
    if (entries === undefined) return undefined;
    let newest;
    for (const entry of entries) {
      if (entry.windowStartMs <= windowStartMs && nowMs - entry.scannedAtMs <= maxStaleMs) {
        if (newest === undefined || entry.scannedAtMs > newest) newest = entry.scannedAtMs;
      }
    }
    return newest;
  }

  async readFile(file, provider) {
    const cached = this.fileCache.get(file.path);
    if (
      cached !== undefined &&
      cached.size === file.size &&
      cached.mtimeMs === file.mtimeMs &&
      cached.provider === provider
    ) {
      return {
        path: file.path,
        records:
          cached.tailRecords.length === 0
            ? [...cached.records]
            : [...cached.records, ...cached.tailRecords],
        malformedRecords: [...cached.malformedRecords],
        failed: false,
        updated: false,
      };
    }
    const resumeFrom =
      cached !== undefined && cached.provider === provider && file.size > cached.size
        ? cached.position
        : undefined;
    const parsed = await readTranscriptRecords(file.path, TEST_FORMATS[provider], resumeFrom);
    if (parsed === null) {
      return {
        path: file.path,
        records: cached?.provider === provider ? [...cached.records, ...cached.tailRecords] : [],
        malformedRecords: cached?.provider === provider ? [...cached.malformedRecords] : [],
        failed: true,
        updated: false,
      };
    }
    const base = parsed.resumed && cached !== undefined ? cached.records : [];
    const records = dedupeWithinFile([...base, ...parsed.records]).map(usageRecord);
    const tailRecords = parsed.tailRecords.map(usageRecord);
    return {
      path: file.path,
      records: tailRecords.length === 0 ? [...records] : [...records, ...tailRecords],
      malformedRecords: [...parsed.malformedRecords],
      failed: false,
      updated: true,
      entry: {
        size: file.size,
        mtimeMs: file.mtimeMs,
        provider,
        records,
        tailRecords,
        malformedRecords: [...parsed.malformedRecords],
        position: { ...parsed.position },
      },
    };
  }

  async scanSource(source, windowStartMs, fromMemory) {
    if (!fs.existsSync(source.dir)) {
      this.cover(source, windowStartMs);
      this.recordFullScan(source, windowStartMs, Date.now());
      return { source, files: null, walked: undefined, unread: 0 };
    }
    if (fromMemory) return { source, files: [], walked: undefined, unread: 0, reused: true };
    const discovered = await listTranscriptFiles(
      source.dir,
      windowStartMs,
      source.fileName === undefined ? undefined : { fileName: source.fileName },
    );
    const read = await Promise.all(
      discovered.files.map((file) => this.readFile(file, source.provider)),
    );
    for (const outcome of read) {
      if (outcome.updated) this.fileCache.set(outcome.path, outcome.entry);
    }
    const livePaths = new Set(discovered.files.map((file) => file.path));
    for (const outcome of read) {
      if (outcome.failed || !outcome.path.endsWith(".jsonl.zst")) continue;
      const originalPath = outcome.path.slice(0, -4);
      if (!livePaths.has(originalPath)) this.fileCache.delete(originalPath);
    }
    const unread = discovered.failedPaths + read.filter((file) => file.failed).length;
    if (unread === 0) {
      this.cover(source, windowStartMs);
      this.recordFullScan(source, windowStartMs, Date.now());
    }
    return {
      source,
      files: read.map(({ entry: _entry, ...file }) => file),
      walked: discovered.walked,
      unread,
    };
  }

  isWithinDirectory(filePath, dir) {
    const relative = path.relative(dir, filePath);
    return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
  }

  reorderCache(scanned) {
    for (const { source, walked } of scanned) {
      if (walked === undefined) continue;
      const within = (filePath) => this.isWithinDirectory(path.dirname(filePath), source.dir);
      const saved = [...this.fileCache.keys()];
      const members = new Set(
        saved.filter(
          (filePath) =>
            this.fileCache.get(filePath).provider === source.provider && within(filePath),
        ),
      );
      if (members.size < 2) continue;
      const listed = new Set(walked);
      const target = [
        ...walked.filter((filePath) => members.has(filePath)),
        ...saved.filter((filePath) => members.has(filePath) && !listed.has(filePath)),
      ];
      let next = 0;
      const ordered = saved.map((filePath) => (members.has(filePath) ? target[next++] : filePath));
      if (ordered.every((filePath, index) => filePath === saved[index])) continue;
      const entries = new Map(this.fileCache);
      this.fileCache.clear();
      for (const filePath of ordered) this.fileCache.set(filePath, entries.get(filePath));
    }
  }

  pruneRetention(retentionCutoffMs) {
    if (!(retentionCutoffMs > 0)) return;
    let pruned = 0;
    for (const [filePath, entry] of this.fileCache.entries()) {
      if (entry.mtimeMs < retentionCutoffMs) {
        this.fileCache.delete(filePath);
        pruned += 1;
      }
    }
    if (pruned === 0) return;
    for (const [key, since] of this.coveredSince.entries()) {
      if (since < retentionCutoffMs) this.coveredSince.set(key, retentionCutoffMs);
    }
    for (const entries of this.lastFullScans.values()) {
      for (const entry of entries) {
        if (entry.windowStartMs < retentionCutoffMs) entry.windowStartMs = retentionCutoffMs;
      }
    }
  }

  async prepare(options) {
    const startedAtMs = Date.now();
    const dirs = this.manifest;
    const memoryOnly =
      options.reconcile === "memoryOnly" &&
      dirs.length > 0 &&
      new Set(dirs.map((source) => source.dir)).size === dirs.length &&
      dirs.every(
        (source) => (this.coveredSince.get(source.sourceKey) ?? Infinity) <= options.windowStartMs,
      );
    const scanned = [];
    for (const source of dirs) {
      const overlapping = dirs.some(
        (other) =>
          other.provider !== source.provider &&
          (this.isWithinDirectory(other.dir, source.dir) ||
            this.isWithinDirectory(source.dir, other.dir)),
      );
      const freshAt =
        options.reconcile === "allowStale" &&
        options.maxStaleMs !== undefined &&
        options.maxStaleMs > 0 &&
        !overlapping
          ? this.freshFullScanAtMs(source, options.windowStartMs, startedAtMs, options.maxStaleMs)
          : undefined;
      scanned.push(
        await this.scanSource(source, options.windowStartMs, memoryOnly || freshAt !== undefined),
      );
    }
    this.reorderCache(scanned);
    this.pruneRetention(options.retentionCutoffMs ?? 0);
    return this.fingerprint();
  }

  fingerprint() {
    const coveredKeys = [...this.coveredSince.keys()].sort();
    return {
      files: [...this.fileCache.entries()].map(([filePath, entry], index) => ({
        cacheOrder: index,
        path: filePath,
        provider: entry.provider,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        records: entry.records,
        tailRecords: entry.tailRecords,
        malformedRecords: entry.malformedRecords,
        position: entry.position,
      })),
      coveredSince: coveredKeys.map((key) => [key, this.coveredSince.get(key)]),
      sources: this.manifest.map((source) => ({
        sourceKey: source.sourceKey,
        provider: source.provider,
        dir: source.dir,
        ordinal: source.ordinal,
        fileName: source.fileName,
        coveredSince: this.coveredSince.get(source.sourceKey),
      })),
    };
  }
}

class DaemonClient {
  constructor(binaryPath) {
    this.child = spawn(binaryPath, [], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.buffer = "";
    this.pending = new Map();
    this.events = [];
    this.stderr = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.accept(chunk));
    this.child.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
  }

  accept(chunk) {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline === -1) return;
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim() === "") continue;
      const message = JSON.parse(line);
      if (message.type === "usageEvent") {
        this.events.push(message);
        continue;
      }
      const waiter = this.pending.get(message.id);
      if (waiter !== undefined) {
        this.pending.delete(message.id);
        waiter(message);
      }
    }
  }

  command(message) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(message.id);
        reject(
          new Error(
            `timed out waiting for ${message.type} id ${message.id}; stderr: ${this.stderr}`,
          ),
        );
      }, 15000);
      this.pending.set(message.id, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  async close() {
    this.child.stdin.end();
    await new Promise((resolve) => this.child.once("exit", resolve));
  }
}

function fixtureBytes(provider, name) {
  return fs.readFileSync(path.join(corpus, "fixtures", provider, name));
}

function writeBytes(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

function touchExplicit(file, epochMs) {
  const time = new Date(epochMs);
  fs.utimesSync(file, time, time);
}

function makeSource(provider, dir, ordinal, fileName) {
  return {
    sourceKey: `${provider}\0${dir}`,
    provider,
    dir,
    ordinal,
    ...(fileName === undefined ? {} : { fileName }),
  };
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "stego-ingestion-shadow-"));
const tree = path.join(temp, "tree");
const stateDir = path.join(temp, "daemon-state");
fs.mkdirSync(stateDir, { recursive: true });
const dirs = {
  claude: path.join(tree, "claude-root"),
  codex: path.join(tree, "codex-root"),
  grok: path.join(tree, "grok-root"),
  pi: path.join(tree, "pi-root"),
  muse: path.join(tree, "muse-root"),
  missingMuse: path.join(tree, "missing-muse-root"),
};
for (const dir of Object.values(dirs)) {
  if (dir !== dirs.missingMuse) fs.mkdirSync(dir, { recursive: true });
}
const manifest = [
  makeSource("claude", dirs.claude, 0),
  makeSource("codex", dirs.codex, 1),
  makeSource("grok", dirs.grok, 2, "updates.jsonl"),
  makeSource("pi", dirs.pi, 3),
  makeSource("muse", dirs.muse, 4, "session.jsonl"),
  makeSource("muse", dirs.missingMuse, 5, "session.jsonl"),
];
const manifestRevision = "shadow-manifest-v1";

const claudeBytes = fixtureBytes("claude", "01_basic_single_record.jsonl");
const claudeExtraBytes = fixtureBytes("claude", "04_cost_variants.jsonl");
const codexBytes = fixtureBytes("codex", "02_cumulative_normal_progression.jsonl");
const codexLedgerBytes = fixtureBytes("codex", "08_identified_response_ledger.jsonl");
const grokBytes = fixtureBytes("grok", "01_multi_model_cost_split.jsonl");
const piBytes = fixtureBytes("pi", "01_messages_auxiliary_and_sessions.jsonl");
const museBytes = fixtureBytes("muse", "01_runtime_session_envelopes.jsonl");

const paths = {
  claudeA: path.join(dirs.claude, "nested", "a.jsonl"),
  claudeZ: path.join(dirs.claude, "z.jsonl"),
  claudeRenamed: path.join(dirs.claude, "renamed.jsonl"),
  codexC: path.join(dirs.codex, "deep", "c.jsonl"),
  codexLedger: path.join(dirs.codex, "ledger.jsonl"),
  grokUpdates: path.join(dirs.grok, "updates.jsonl"),
  grokIgnored: path.join(dirs.grok, "ignored.jsonl"),
  piP: path.join(dirs.pi, "deep", "p.jsonl"),
  museSession: path.join(dirs.muse, "session.jsonl"),
  claudeArchive: path.join(dirs.claude, "renamed.jsonl.zst"),
};
const claudeCut = Math.max(1, Math.floor(claudeBytes.length * 0.43));
const codexCut = Math.max(1, Math.floor(codexBytes.length * 0.37));
writeBytes(paths.claudeA, claudeBytes.subarray(0, claudeCut));
writeBytes(paths.claudeZ, claudeExtraBytes);
writeBytes(paths.codexC, codexBytes.subarray(0, codexCut));
writeBytes(paths.codexLedger, codexLedgerBytes);
writeBytes(paths.grokUpdates, grokBytes);
writeBytes(paths.grokIgnored, grokBytes);
writeBytes(paths.piP, piBytes);
writeBytes(paths.museSession, museBytes);

const failures = [];
const comparisons = [];
let fileIdentityChecks = 0;
let nextId = 1;
let daemon = new DaemonClient(binary);
const oracle = new TypescriptIngestionOracle(manifest);

async function command(type, fields = {}) {
  const id = nextId++;
  const response = await daemon.command({ type, id, ...fields });
  if (response.type === "error") {
    throw new Error(`${type} failed: ${response.message}`);
  }
  return response;
}

function prepareFields(overrides = {}) {
  return {
    manifestRevision,
    windowStartMs: 0,
    windowEndMs: 0,
    strictWindowMinMs: 0,
    strictWindowMaxMs: 0,
    retentionCutoffMs: 0,
    reconcile: "required",
    ...overrides,
  };
}

async function compare(label, overrides = {}) {
  const options = prepareFields(overrides);
  const tsFingerprint = await oracle.prepare(options);
  const prepare = await command("usagePrepare", options);
  const response = await command("usageIngestionFingerprint");
  const rsFingerprint = response.fingerprint;
  const tsText = canonText(tsFingerprint);
  const rsText = canonText(rsFingerprint);
  comparisons.push({ label, tsHash: fingerprintHash(tsFingerprint), rsHash: response.hash });
  if (tsText !== rsText || response.hash !== fingerprintHash(rsFingerprint)) {
    const detailDir = path.join(temp, "diffs");
    fs.mkdirSync(detailDir, { recursive: true });
    fs.writeFileSync(
      path.join(detailDir, `${label}-ts.json`),
      JSON.stringify(canonical(tsFingerprint), null, 2),
    );
    fs.writeFileSync(
      path.join(detailDir, `${label}-rust.json`),
      JSON.stringify(canonical(rsFingerprint), null, 2),
    );
    failures.push(
      `${label}: fingerprint mismatch ts=${fingerprintHash(tsFingerprint)} rust=${response.hash} (details in ${detailDir})`,
    );
  }
  return { prepare, response };
}

async function settleWatcher(ms = 360) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

try {
  const hello = await command("hello");
  if (!hello.capabilities?.includes("usage-incremental")) {
    failures.push("hello does not advertise usage-incremental");
  }
  await command("usageOpen", { stateDir, legacyCacheDir: path.join(temp, "no-legacy") });
  await command("usageSubscribe", { topics: ["ingestion"] });
  const configured = await command("usageConfigureSources", {
    manifestRevision,
    sources: manifest,
    watchDebounceMs: 150,
  });
  if (configured.watchingSources < 5) {
    failures.push(`expected at least 5 live source watchers, got ${configured.watchingSources}`);
  }

  await compare("01-cold-multiprovider");
  for (const file of oracle.fingerprint().files) {
    if (typeof file.position.fileId !== "string") {
      failures.push(`missing host fileId in cold fingerprint for ${file.path}`);
      continue;
    }
    const stats = fs.statSync(file.path, { bigint: true });
    const expected = `${stats.dev}:${stats.ino}`;
    fileIdentityChecks += 1;
    if (file.position.fileId !== expected) {
      failures.push(
        `host fileId mismatch for ${file.path}: ${file.position.fileId} !== ${expected}`,
      );
    }
  }
  await settleWatcher();

  fs.appendFileSync(paths.claudeA, claudeBytes.subarray(claudeCut));
  fs.appendFileSync(paths.codexC, codexBytes.subarray(codexCut));
  await compare("02-append-completion");

  fs.appendFileSync(
    paths.claudeA,
    Buffer.from('{"type":"assistant","timestamp":"2026-08-01T10:00:01.000Z","malformedTail":'),
  );
  await compare("03-unterminated-malformed-tail");

  const rewritten = Buffer.from(claudeBytes);
  const digit = rewritten.indexOf("123");
  if (digit === -1) throw new Error("claude fixture no longer contains token count 123");
  rewritten[digit + 2] = rewritten[digit + 2] === 0x39 ? 0x38 : 0x39;
  fs.writeFileSync(paths.claudeA, rewritten);
  touchExplicit(paths.claudeA, Date.now() + 7);
  await compare("04-rewrite-same-size");

  fs.writeFileSync(paths.codexC, codexBytes.subarray(0, Math.floor(codexCut / 2)));
  touchExplicit(paths.codexC, Date.now() + 11);
  await compare("05-truncate");
  fs.appendFileSync(paths.codexC, codexBytes.subarray(Math.floor(codexCut / 2)));
  touchExplicit(paths.codexC, Date.now() + 13);
  await compare("06-truncate-regrow-resume");

  fs.renameSync(paths.claudeZ, paths.claudeRenamed);
  await compare("07-rename-retains-original-history");

  fs.unlinkSync(paths.piP);
  await compare("08-delete-retains-history");

  fs.writeFileSync(
    paths.claudeArchive,
    zlib.zstdCompressSync(fs.readFileSync(paths.claudeRenamed)),
  );
  fs.unlinkSync(paths.claudeRenamed);
  await compare("09-compressed-archive-replaces-original");

  // Watcher proof: mutate, do not send usagePrepare, and inspect the daemon only after the
  // debounce interval. The fingerprint must already reflect the newline append; the TypeScript
  // oracle is then advanced to the same state as the control measurement.
  fs.appendFileSync(paths.grokUpdates, Buffer.from("\n"));
  await settleWatcher(550);
  const watched = await command("usageIngestionFingerprint");
  const tsAfterWatch = await oracle.prepare(prepareFields());
  comparisons.push({
    label: "10-watcher-shadow-scan",
    tsHash: fingerprintHash(tsAfterWatch),
    rsHash: watched.hash,
  });
  if (
    canonText(tsAfterWatch) !== canonText(watched.fingerprint) ||
    watched.hash !== fingerprintHash(watched.fingerprint)
  ) {
    failures.push("10-watcher-shadow-scan: watcher-updated daemon fingerprint mismatch");
  }
  if (!daemon.events.some((message) => message.event?.kind === "ingestionIdle")) {
    failures.push("usageSubscribe did not observe an ingestionIdle event");
  }

  await compare("11-allow-stale-reuse", { reconcile: "allowStale", maxStaleMs: 60_000 });
  await compare("12-memory-only", { reconcile: "memoryOnly" });

  // Slice-4 aggregation shadow matrix. The TypeScript oracle feeds the same logical rows (in
  // daemon cache/source order) to the production UsageAggregator; the Rust side receives the
  // rows through usagePrepare + usageSummarize. Canonical bucket bytes and insertion-order
  // revision bytes are both checked.
  const ratesDocument = Object.fromEntries(
    [
      "claude-sonnet-4-6",
      "gpt-6-astra",
      "gpt-6-sol",
      "grok-4.5",
      "grok-free",
      "grok",
      "actual-model",
      "requested-model",
      "Tools/summaries",
      "muse-model",
      "priced-model",
      "opencode-target",
    ].map((model, index) => [
      model,
      {
        input_cost_per_token: (index + 1) / 1e6,
        output_cost_per_token: (index + 2) / 1e6,
        cache_read_input_token_cost: (index + 1) / 1e7,
        cache_creation_input_token_cost: (index + 1) / 8e5,
        ...(model === "gpt-6-sol"
          ? {
              input_cost_per_token_priority: 0.000002,
              output_cost_per_token_priority: 0.000004,
              input_cost_per_token_ultrafast: 0.000003,
              output_cost_per_token_ultrafast: 0.000006,
              input_cost_per_token_above_0k_tokens: 0.000002,
              output_cost_per_token_above_0k_tokens: 0.000005,
            }
          : {}),
      },
    ]),
  );
  const ratesVersion = "shadow-rates-v1";
  await command("usageSetRates", {
    ratesVersion,
    fetchedAtMs: Date.now(),
    documentJson: JSON.stringify(ratesDocument),
  });
  const tsRates = parseRateTable(ratesDocument);
  const pricing = {
    ratesVersion,
    priceOverrides: {
      "grok-free": {
        inputCostPerMillionTokens: 20,
        outputCostPerMillionTokens: 30,
        cacheWriteCostPerMillionTokens: 25,
        cacheReadCostPerMillionTokens: 2,
      },
    },
    modelAliases: { "opencode-raw": "opencode-target" },
  };
  const tsAliases = resolveModelAliases(pricing.modelAliases);
  const tsOverrides = createOverrideRateTable(pricing.priceOverrides);
  const externalTsRecord = {
    provider: "opencode",
    timestampMs: 1785578460000,
    model: "opencode-raw",
    sessionId: "external-session",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 20,
      cacheCreationTokens: 10,
      outputTokens: 30,
      reasoningTokens: 5,
    },
    reportedCostUsd: null,
    speed: "fast",
    dedupeKey: "external-key",
  };
  const externalRows = [
    [1785578460000, 0, 0, 100, 20, 10, 30, 5, "external-key", null, 1, 0],
    [1785578460000, 0, 0, 80, 10, 5, 20, 2, "external-key", null, 1, 0],
    [1772953199000, 0, 0, 1, 0, 0, 1, 0, "dst-before", null, 0, 0],
    [1772953200000, 0, 0, 2, 0, 0, 2, 0, "dst-after", null, 0, 0],
  ];
  const externalSources = [
    {
      ordinal: 6,
      provider: "opencode",
      dir: "opencode:/external",
      volumeId: "external-volume",
      files: [
        {
          path: "opencode:/external/session",
          models: ["opencode-raw"],
          sessions: ["external-session"],
          records: externalRows,
        },
      ],
    },
  ];

  function oracleRows() {
    const rows = [];
    for (const source of manifest) {
      for (const [filePath, entry] of oracle.fileCache.entries()) {
        if (
          entry.provider !== source.provider ||
          !oracle.isWithinDirectory(path.dirname(filePath), source.dir)
        )
          continue;
        rows.push(
          ...[...entry.records, ...entry.tailRecords].map((record) => [record, source.dir]),
        );
      }
    }
    rows.push(
      [externalTsRecord, "opencode:/external"],
      [
        {
          ...externalTsRecord,
          totals: {
            ...externalTsRecord.totals,
            uncachedInputTokens: 80,
            cachedInputTokens: 10,
            cacheCreationTokens: 5,
            outputTokens: 20,
            reasoningTokens: 2,
          },
        },
        "opencode:/external",
      ],
    );
    for (const [timestampMs, size, key] of [
      [1772953199000, 1, "dst-before"],
      [1772953200000, 2, "dst-after"],
    ]) {
      rows.push([
        {
          ...externalTsRecord,
          timestampMs,
          speed: "standard",
          dedupeKey: key,
          totals: {
            uncachedInputTokens: size,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: size,
            reasoningTokens: 0,
          },
        },
        "opencode:/external",
      ]);
    }
    return rows;
  }
  function revision(input, buckets) {
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify([
          6,
          input.timeZone,
          input.sinceDay,
          input.untilDay,
          input.resolution ?? "day",
          input.sinceTime ?? null,
          input.untilTime ?? null,
          input.modelFilter ?? null,
          buckets,
        ]),
        "utf8",
      )
      .digest("base64url");
  }
  async function compareAggregation(label, extraInput = {}) {
    const input = {
      sinceDay: "2026-08-01",
      untilDay: "2026-08-10",
      timeZone: "UTC",
      resolution: "day",
      ...extraInput,
    };
    const rows = oracleRows();
    const aggregator = new UsageAggregator({
      ...input,
      sinceTimeMs: input.sinceTime === undefined ? undefined : Date.parse(input.sinceTime),
      untilTimeMs: input.untilTime === undefined ? undefined : Date.parse(input.untilTime),
      rates: tsRates,
      priceOverrides: tsOverrides,
      modelAliases: tsAliases,
      modelFilter: input.modelFilter,
    });
    for (const [record, sourcePath] of rows) aggregator.add(record, sourcePath);
    const tsResult = aggregator.finish();
    const daemonResult = await command("usageSummarize", {
      scanGeneration: (await command("usagePrepare", prepareFields({ reconcile: "memoryOnly" })))
        .scanGeneration,
      input: {
        ...input,
        sinceTimeMs: input.sinceTime === undefined ? undefined : Date.parse(input.sinceTime),
        untilTimeMs: input.untilTime === undefined ? undefined : Date.parse(input.untilTime),
      },
      pricing,
      externalSources,
      serviceTierCorrections: [],
    });
    const same = canonText(tsResult.buckets) === canonText(daemonResult.buckets);
    const tsRevision = revision(input, tsResult.buckets);
    const rsRevision = revision(input, daemonResult.buckets);
    comparisons.push({
      label,
      tsHash: fingerprintHash(tsResult.buckets),
      rsHash: fingerprintHash(daemonResult.buckets),
    });
    if (!same || tsRevision !== rsRevision) {
      fs.writeFileSync(
        path.join(temp, `${label}-ts-buckets.json`),
        JSON.stringify(tsResult.buckets, null, 2),
      );
      fs.writeFileSync(
        path.join(temp, `${label}-rust-buckets.json`),
        JSON.stringify(daemonResult.buckets, null, 2),
      );
      failures.push(
        `${label}: aggregation mismatch canonical=${same} revisions ${tsRevision}/${rsRevision}`,
      );
    }
  }

  // Resolve the two ledger speed tiers through the two-phase correction protocol, then mutate the
  // same TypeScript oracle objects. Reparse preservation is exercised by the next memory-only prepare.
  const correctionPrepare = await command(
    "usagePrepare",
    prepareFields({ reconcile: "memoryOnly" }),
  );
  const corrections = correctionPrepare.unresolvedServiceTierRecords.map((recordRef, index) => ({
    recordRef,
    speed: index === 2 ? "ultrafast" : "fast",
  }));
  for (const entry of oracle.fileCache.values()) {
    for (const record of [...entry.records, ...entry.tailRecords]) {
      if (record.unresolvedServiceTierTurnId !== undefined) {
        record.speed =
          record.unresolvedServiceTierTurnId === "turn-ledger-2" ? "ultrafast" : "fast";
        delete record.unresolvedServiceTierTurnId;
      }
    }
  }
  await command("usageSummarize", {
    scanGeneration: correctionPrepare.scanGeneration,
    input: { sinceDay: "2026-08-01", untilDay: "2026-08-10", timeZone: "UTC", resolution: "day" },
    pricing,
    externalSources,
    serviceTierCorrections: corrections,
  });
  await compareAggregation("15-aggregation-daily-pricing-alias-external-tier");
  await compareAggregation("16-aggregation-seoul-daily", { timeZone: "Asia/Seoul" });
  await compareAggregation("17-aggregation-invalid-zone-fallback", { timeZone: "not/a-zone" });
  await compareAggregation("18-aggregation-hourly", {
    resolution: "hour",
    sinceTime: "2026-08-01T10:00:00.000Z",
    untilTime: "2026-08-01T13:00:00.000Z",
  });
  await compareAggregation("19-aggregation-model-filter", {
    modelFilter: { include: [{ provider: "opencode", model: "opencode-raw" }] },
  });
  await compareAggregation("20-aggregation-new-york-dst-hourly", {
    timeZone: "America/New_York",
    resolution: "hour",
    sinceDay: "2026-03-08",
    untilDay: "2026-03-08",
    sinceTime: "2026-03-08T06:00:00.000Z",
    untilTime: "2026-03-08T10:00:00.000Z",
  });
  await compareAggregation("21-aggregation-lord-howe-daily", {
    timeZone: "Australia/Lord_Howe",
    sinceDay: "2026-03-08",
    untilDay: "2026-03-08",
  });

  // SQLite durability proof: flush, kill the process, reopen the same state directory, restore
  // the control-plane manifest, and compare the rehydrated pre-scan cache image.
  await command("usageFlush");
  await daemon.close();
  daemon = new DaemonClient(binary);
  await command("usageOpen", { stateDir, legacyCacheDir: path.join(temp, "no-legacy") });
  await command("usageConfigureSources", {
    manifestRevision,
    sources: manifest,
    watchDebounceMs: 150,
  });
  const restored = await command("usageIngestionFingerprint");
  const tsBeforeRestart = oracle.fingerprint();
  comparisons.push({
    label: "13-sqlite-rehydrate",
    tsHash: fingerprintHash(tsBeforeRestart),
    rsHash: restored.hash,
  });
  if (
    canonText(tsBeforeRestart) !== canonText(restored.fingerprint) ||
    restored.hash !== fingerprintHash(restored.fingerprint)
  ) {
    failures.push("13-sqlite-rehydrate: persisted cache image mismatch");
  }

  const retentionCutoffMs = Date.now() + 60_000;
  await compare("14-retention-prune", { retentionCutoffMs });

  await command("usageFlush");
  const flushed = await command("usageIngestionFingerprint");
  if (flushed.persistedScanGeneration !== flushed.scanGeneration) {
    failures.push(
      `flush did not persist generation: memory=${flushed.scanGeneration} persisted=${flushed.persistedScanGeneration}`,
    );
  }
} catch (error) {
  failures.push(error.stack ?? String(error));
} finally {
  await daemon.close().catch(() => undefined);
}

const uniqueHashes = new Set(comparisons.map((item) => item.tsHash));
if (failures.length > 0) {
  console.error(`ingestion shadow parity FAILED after ${comparisons.length} comparisons`);
  for (const failure of failures) console.error(`- ${failure}`);
  console.error(`artifacts: ${temp}`);
  process.exit(1);
}
console.log(
  `ingestion shadow parity: ${comparisons.length} comparisons, ${uniqueHashes.size} distinct cache states, ${fileIdentityChecks} host file identity checks — zero diffs`,
);
for (const item of comparisons) console.log(`  ${item.label}: ${item.tsHash}`);
console.log(`artifacts: ${temp}`);
