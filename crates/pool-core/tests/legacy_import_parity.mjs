#!/usr/bin/env node
/* oxlint-disable stego/namespace-node-imports -- conformance utility, not product code. */
// TypeScript-oracle parity harness for the Rust legacy scan-cache importer: production
// decodeScanCache plus UsageService root restoration rules versus `usage_cache_oracle dump`
// after a real SQLite import, compared as canonical JSON.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { decodeScanCache } from "../../../apps/server/src/usage/usageScanCache.ts";
import { TEST_FORMAT_MAP } from "../../../apps/server/src/usage/usageTestFormats.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const windowsBinary = path.join(repo, "crates/target/debug/usage_cache_oracle.exe");
const binary = fs.existsSync(windowsBinary)
  ? windowsBinary
  : path.join(repo, "crates/target/debug/usage_cache_oracle");
if (!fs.existsSync(binary)) {
  console.error(
    `missing ${binary}; run: cargo build --manifest-path crates/Cargo.toml -p stego-pool-core --bin usage_cache_oracle`,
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

const MODELS = [
  "claude-sonnet-4-6",
  "gpt-5.2-codex",
  "grok-4",
  "pi/provider-model",
  "muse-large",
  "rate-model-alias",
  "<synthetic>",
];
const SESSIONS = ["session-a", "session-b", "shared-session"];

function usageRow(options = {}) {
  const row = [
    options.timestampMs ?? 1730000000000,
    options.modelIndex ?? 0,
    options.sessionIndex ?? 0,
    options.uncached ?? 11,
    options.cached ?? 22,
    options.cacheCreation ?? 5,
    options.output ?? 33,
    options.reasoning ?? 2,
    options.dedupeKey === undefined ? "message:req" : options.dedupeKey,
    options.reportedCostUsd === undefined ? 0.125 : options.reportedCostUsd,
    options.speed ?? 0,
  ];
  if (options.rateModelIndex !== undefined || options.tail !== undefined) {
    row.push(options.rateModelIndex === undefined ? null : options.rateModelIndex);
  }
  if (options.tail !== undefined) row.push(...options.tail);
  return row;
}

function entry(provider, overrides = {}) {
  return {
    s: 4096,
    m: 1730000000123,
    p: provider,
    r: [usageRow()],
    t: [],
    mr: 0,
    o: 4000,
    gl: 64,
    gh: 123456789,
    cs: null,
    fi: "123:456",
    ...overrides,
  };
}

function documentFor(version, files, extra = {}) {
  return {
    files,
    sources: {},
    coveredSince: {},
    version,
    models: MODELS,
    sessions: SESSIONS,
    ...extra,
  };
}

function sourceDocument(version, files, { completeCoverage = true } = {}) {
  return documentFor(version, files, {
    sources: {
      "claude\0/source": { dir: "/source", volumeId: "volume-1" },
      "codex\0/codex": { dir: "/codex", volumeId: "volume-2" },
    },
    coveredSince: completeCoverage
      ? { "claude\0/source": 1720000000000, "codex\0/codex": 1720000001000 }
      : {},
  });
}

function cacheFileName(version) {
  // Unsupported versions still occur inside the current file: the loader chooses
  // by file name first and only then inspects the document's version field.
  if (version === 18 || version < 4 || version > 18) return "usage-scan-cache-v18.json";
  if (version >= 5) return `usage-scan-cache-v${version}.json`;
  return "usage-scan-cache.json";
}

function providerEntries(version) {
  return {
    "/claude.jsonl": entry("claude"),
    "/codex.jsonl": entry("codex", { modelIndex: 1 }),
    "/grok.jsonl": entry("grok", { modelIndex: 2 }),
    "/pi.jsonl": entry("pi", {
      modelIndex: 3,
      cs: { sessionId: "session-a" },
    }),
    "/muse.jsonl": entry("muse", { modelIndex: 4 }),
    // Version is referenced by callers when mutating these entries; keeping the
    // parameter makes accidental unused-version fixture reuse obvious.
    ...(version < 0 ? { never: entry("claude") } : {}),
  };
}

function decodeSourcesLikeUsageService(document, current, decodedCache) {
  if (typeof document !== "object" || document === null) return { sources: {}, coveredSince: {} };
  const rawSources = document.sources;
  if (typeof rawSources !== "object" || rawSources === null || Array.isArray(rawSources)) {
    return { sources: {}, coveredSince: {} };
  }
  const sources = {};
  for (const [key, value] of Object.entries(rawSources)) {
    if (
      typeof value !== "object" ||
      value === null ||
      typeof value.dir !== "string" ||
      typeof value.volumeId !== "string"
    ) {
      return { sources: {}, coveredSince: {} };
    }
    sources[key] = { dir: value.dir, volumeId: value.volumeId };
  }
  let rawCoverage = {};
  if (Object.hasOwn(document, "coveredSince")) {
    if (
      typeof document.coveredSince !== "object" ||
      document.coveredSince === null ||
      Array.isArray(document.coveredSince)
    ) {
      return { sources: {}, coveredSince: {} };
    }
    for (const [key, value] of Object.entries(document.coveredSince)) {
      if (typeof value !== "number") return { sources: {}, coveredSince: {} };
      rawCoverage[key] = value;
    }
  }
  const saved = document.files;
  const complete =
    typeof saved === "object" && saved !== null && Object.keys(saved).length === decodedCache.size;
  const coveredSince = current && complete && decodedCache.size > 0 ? rawCoverage : {};
  return { sources, coveredSince };
}

function tsOracle(document, current) {
  const cache = decodeScanCache(document, TEST_FORMAT_MAP);
  const files = [...cache.entries()].map(([filePath, cached]) => ({
    path: filePath,
    size: cached.size,
    mtimeMs: cached.mtimeMs,
    provider: cached.provider,
    records: cached.records,
    tailRecords: cached.tailRecords,
    malformedRecords: cached.malformedRecords,
    position: cached.position,
  }));
  return {
    files,
    ...decodeSourcesLikeUsageService(document, current, cache),
  };
}

function rustOracle(temp, name, version, document) {
  const legacyDir = path.join(temp, `${name}-legacy`);
  const stateDir = path.join(temp, `${name}-state`);
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const fileName = cacheFileName(version);
  fs.writeFileSync(path.join(legacyDir, fileName), JSON.stringify(document));
  execFileSync(binary, ["import", stateDir, legacyDir], { encoding: "utf8" });
  const dump = JSON.parse(execFileSync(binary, ["dump", stateDir], { encoding: "utf8" }));
  return {
    files: dump.files,
    sources: dump.sources,
    coveredSince: dump.coveredSince,
  };
}

const cases = [];
function addCase(name, version, document) {
  cases.push({ name, version, document });
}

// Version-gate matrix: v4 is the first compatible generation; each row below is
// aimed at one gate in decodeScanCache rather than being a broad snapshot test.
addCase("v4-first-compatible-all-providers", 4, sourceDocument(4, providerEntries(4)));
addCase("v3-out-of-range", 3, sourceDocument(3, providerEntries(3)));
addCase("v19-out-of-range", 19, sourceDocument(19, providerEntries(19)));
addCase("v5-stateful-still-legacy", 5, sourceDocument(5, providerEntries(5)));
addCase("v6-pi-stateful-resumable-codex-still-legacy", 6, sourceDocument(6, providerEntries(6)));

const v7Files = providerEntries(7);
v7Files["/claude.jsonl"].r = [usageRow({ tail: ["turn-v7", 48, 3], rateModelIndex: 5, speed: 2 })];
v7Files["/pi.jsonl"].r = [usageRow({ modelIndex: 3, tail: ["turn-pi"], rateModelIndex: null })];
addCase("v7-unresolved-tier-supported", 7, sourceDocument(7, v7Files));

const v6TierFiles = providerEntries(6);
v6TierFiles["/claude.jsonl"].r = [usageRow({ tail: ["turn-v6", 48, 3] })];
addCase("v6-unresolved-tier-ignored", 6, sourceDocument(6, v6TierFiles));

// Versions without a semantic gate still round-trip through the same decoder;
// keeping them explicit makes the v4..v18 coverage matrix auditable.
addCase("v8-coverage", 8, sourceDocument(8, providerEntries(8)));
addCase("v9-coverage", 9, sourceDocument(9, providerEntries(9)));
addCase("v10-coverage", 10, sourceDocument(10, providerEntries(10)));
addCase("v11-coverage", 11, sourceDocument(11, providerEntries(11)));

addCase("v12-claude-legacy", 12, sourceDocument(12, { "/claude.jsonl": entry("claude") }));
addCase("v13-claude-resumable", 13, sourceDocument(13, { "/claude.jsonl": entry("claude") }));
addCase("v14-codex-legacy", 14, sourceDocument(14, { "/codex.jsonl": entry("codex") }));

const v15Mixed = {
  "/codex-clean.jsonl": entry("codex"),
  "/codex-malformed.jsonl": entry("codex", { mr: 2, mt: [1730000000001, 1730000000002] }),
};
addCase("v15-codex-malformed-dual-gate", 15, sourceDocument(15, v15Mixed));
addCase("v16-codex-resumable", 16, sourceDocument(16, { "/codex.jsonl": entry("codex") }));

const grokRewriteRow = usageRow({
  modelIndex: 2,
  dedupeKey: "session-a:prompt-1:grok-4",
  reportedCostUsd: null,
});
addCase(
  "v16-grok-row-level-key-rewrite-entry-legacy",
  16,
  sourceDocument(16, { "/grok.jsonl": entry("grok", { r: [grokRewriteRow] }) }),
);
addCase(
  "v17-grok-no-rewrite-entry-still-legacy",
  17,
  sourceDocument(17, { "/grok.jsonl": entry("grok", { r: [grokRewriteRow] }) }),
);
addCase("v18-current-all-providers", 18, sourceDocument(18, providerEntries(18)));

// Malformed count without timestamps preserves history but forces whole reparse.
addCase(
  "undated-malformed-non-resumable",
  18,
  sourceDocument(18, {
    "/undated.jsonl": entry("claude", { mr: 3, mt: undefined }),
  }),
);

// Corrupt non-null state disqualifies the whole entry in a non-legacy cache.
addCase(
  "corrupt-state-disqualifies-entry",
  18,
  sourceDocument(18, {
    "/pi-corrupt.jsonl": entry("pi", { cs: { sessionId: 42 } }),
    "/pi-valid.jsonl": entry("pi", { cs: { sessionId: "session-b" } }),
  }),
);
addCase(
  "missing-state-disqualifies-entry",
  18,
  sourceDocument(18, {
    "/claude-missing-state.jsonl": { ...entry("claude"), cs: undefined },
  }),
);

// One invalid positional row invalidates its whole file entry, not just the row.
addCase(
  "invalid-row-invalidates-entry",
  18,
  sourceDocument(18, {
    "/bad-row.jsonl": entry("claude", { r: [usageRow({ modelIndex: 99 })] }),
    "/good.jsonl": entry("claude"),
  }),
);

// Optional tuple order is the legacy order: unresolved turn, cacheCreation1h,
// modelCalls. Fractional modelCalls truncates; values <=1 disappear.
addCase(
  "legacy-optional-tail-order-and-modelcalls-truncation",
  18,
  sourceDocument(18, {
    "/optionals.jsonl": entry("claude", {
      r: [
        usageRow({ rateModelIndex: 5, tail: ["turn-optional", 48.5, 3.9], speed: 1 }),
        usageRow({ tail: [null, 12, 1.8] }),
        usageRow({ tail: ["turn-only"] }),
      ],
    }),
  }),
);

// Claude's parser never re-emits local synthetic placeholder rows, but the cache
// keeps deleted history by silently dropping only those rows at decode time.
addCase(
  "claude-synthetic-rows-drop-silently",
  18,
  documentFor(18, {
    "/synthetic.jsonl": entry("claude", {
      r: [usageRow({ modelIndex: 6 }), usageRow({ modelIndex: 0, dedupeKey: "other" })],
    }),
  }),
);

// JavaScript object enumeration order: canonical array-index keys first, then the
// insertion order of string keys. This order decides cross-file first-copy winners.
const orderedFiles = {};
orderedFiles["/z-first.jsonl"] = entry("claude");
orderedFiles["10"] = entry("claude", { m: 1730000000222 });
orderedFiles["2"] = entry("claude", { m: 1730000000111 });
orderedFiles["/a-last.jsonl"] = entry("claude");
addCase("javascript-file-key-enumeration-order", 18, sourceDocument(18, orderedFiles));

// Coverage is restored only for a complete current v18 cache. The corrupt entry
// makes this document incomplete even though its valid rows still import.
const incompleteFiles = {
  "/good.jsonl": entry("claude"),
  "/bad.jsonl": entry("claude", { s: "not-a-number" }),
};
addCase("v18-incomplete-cache-drops-coverage", 18, sourceDocument(18, incompleteFiles));
addCase(
  "v17-complete-legacy-cache-drops-coverage-because-not-current",
  17,
  sourceDocument(17, { "/claude.jsonl": entry("claude") }),
);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "stego-legacy-import-parity-"));
const failures = [];
let comparedFiles = 0;
let comparedRecords = 0;
for (const testCase of cases) {
  try {
    const ts = tsOracle(
      testCase.document,
      cacheFileName(testCase.version) === "usage-scan-cache-v18.json",
    );
    const rust = rustOracle(temp, testCase.name, testCase.version, testCase.document);
    comparedFiles += ts.files.length;
    comparedRecords += ts.files.reduce(
      (total, file) => total + file.records.length + file.tailRecords.length,
      0,
    );
    const diffs = [];
    if (canonText(ts.files) !== canonText(rust.files)) diffs.push("files");
    if (canonText(ts.sources) !== canonText(rust.sources)) diffs.push("sources");
    if (canonText(ts.coveredSince) !== canonText(rust.coveredSince)) diffs.push("coveredSince");
    if (diffs.length > 0) {
      failures.push(`${testCase.name}: ${diffs.join(", ")} mismatch`);
      fs.writeFileSync(
        path.join(temp, `${testCase.name}.ts.json`),
        JSON.stringify(canonical(ts), null, 2),
      );
      fs.writeFileSync(
        path.join(temp, `${testCase.name}.rust.json`),
        JSON.stringify(canonical(rust), null, 2),
      );
    }
  } catch (error) {
    failures.push(`${testCase.name}: ${error.stack ?? error}`);
  }
}

console.log(
  `legacy import parity: ${cases.length} cases, ${comparedFiles} decoded files, ${comparedRecords} decoded records`,
);
if (failures.length > 0) {
  console.error(`legacy import parity failures (${failures.length}):\n${failures.join("\n")}`);
  console.error(`artifacts: ${temp}`);
  process.exit(1);
}
fs.rmSync(temp, { recursive: true, force: true });
console.log("legacy import parity: zero diffs");
