# pool-core results

## M4 Slice 3 — daemon ingestion engine shadow parity

Date: 2026-12-09. The daemon ingestion engine (`src/usage_ingest.rs`, usage actor in
`src/kernel.rs`) was verified against a TypeScript oracle built from Stego's production
`listTranscriptFiles`, `readTranscriptRecords`, and `dedupeWithinFile`. The Rust side was
the real `stego-poold` usage actor driven over its NDJSON wire; the TypeScript side was a
minimal cache driver replicating `UsageService` scan semantics. Both scanned the same
randomized mutation sequences and their committed cache fingerprints — records, tail
records, malformed diagnostics, positions, insertion-ordered cache state, coverage,
active sources — were compared after canonical JSON ordering.

Result: **14 comparisons, 10 distinct cache states, 7 host file identity checks — zero
diffs**, verified across repeated runs (the corpus is randomized per run).

Scenario matrix:

- cold multi-provider scan (rows, tails, malformed diagnostics, walk order, coverage)
- append completion of an unterminated tail
- unterminated malformed tail
- rewrite at identical size (mtime-only change)
- truncate, and truncate-then-regrow with resume
- rename retaining original path history
- delete retaining history
- `.jsonl.zst` compressed archive replacing the original `.jsonl`
- watcher-driven dirty scan
- `allowStale` full-scan-marker reuse, `memoryOnly` reconcile
- SQLite rehydrate: daemon restart rereads persisted cache byte-identically
- retention pruning against the query window

Host file identity checks compare `GetFileInformationByHandle` volume serial + file index
against Node `fs.statSync(path, {bigint: true})` `dev`/`ino` for plain, nested, and
unicode paths.

Command:

```text
cargo build --manifest-path crates/Cargo.toml -p stego-pool-core
node crates/pool-core/tests/ingestion_shadow_parity.mjs
```

The harness is not wired into `cargo test` because it needs a Node runtime with the
TypeScript oracle; run it explicitly before changing ingestion semantics.

## M4 Slice 4 — aggregation/pricing/summary shadow parity

The daemon now owns the exact-read aggregation data plane behind `usagePrepare` →
`usageSummarize`: insertion-ordered cross-file dedupe, keyed-copy merging, codex shared
sessions, model aliases and filters, LiteLLM parsing/overrides, speed/context-tier pricing,
cache savings, timezone day/hour buckets, source metadata, external scan-kind rows, and the
two-phase codex service-tier correction mutation. New wire commands are `usageSetRates` and
`usageSummarize`; `usagePrepare` accepts pricing context for unlisted-model candidates.

The extended cross-runtime harness compares production TypeScript `UsageAggregator` output
with the real daemon over NDJSON, including canonical bucket bytes and insertion-order
summary revision bytes: **21 comparisons, 16 distinct cache states, 7 host file identity
checks — zero diffs**. The aggregation matrix covers pricing and provider-reported scaling,
price overrides, fast/ultrafast and context-tier rates, cache savings, aliases, external
scan rows, two-phase service-tier correction, model filters, UTC/Asia/Seoul/invalid-zone
fallback, America/New_York DST hourly windows, Australia/Lord_Howe daily windows, and the
original append/rename/delete/archive/watcher/SQLite ingestion matrix.

Command:

```text
node crates/pool-core/tests/ingestion_shadow_parity.mjs
```

### Slice-4 wire contract notes

- Rates are pushed as the raw LiteLLM JSON document plus control-plane `ratesVersion`;
  the daemon returns only `accepted`/`modelCount` and never performs network fetches.
- `usageSummarize` validates the captured scan generation before mutation. Service-tier
  corrections are validated atomically against `recordRef` path/stream/ordinal/occurrence/
  identity/native turn, update speed, clear the unresolved marker, dirty payloads, and
  return the post-correction generation. A mismatch is an error; a generation mismatch is
  `staleGeneration` and the adapter must restart at `usagePrepare`.
- External scan-kind rows use the compact positional row encoding with per-file interned
  model/session tables and a global flattened source ordinal. They are inputs to aggregation
  only; collection and freshness policy remain in TypeScript.
- Bucket JSON property order is the contract order because summary revisions hash
  insertion-ordered JSON, not canonicalized JSON.

### Remaining slice-5 integration boundary

The production `UsageService` shadow adapter is deliberately not wired yet. The evaluation
showed that a safe adapter cannot be a small local patch: it must reproduce or share the
scan-dir resolution/freshness policy, LiteLLM cache lifecycle, access-request/control-plane
settings reads, Codex resolver object-identity semantics, Cursor/OpenCode/Antigravity
collection, persisted-summary validation, and response adaptation while never affecting the
TS response. Slice 5 should introduce that adapter behind a default-off flag and use this
slice's harness protocol as its conformance target.

A precision caveat remains in bucket ordering: Rust uses a deterministic ASCII/Unicode-aware
lowercase-primary approximation of JavaScript `localeCompare`, not the full ICU collator.
The harness matrix is byte-identical for realistic provider/model names, but slice 5 should
replace this with an ICU collator if arbitrary non-ASCII model names become part of the
supported corpus.

## M4 Slice 3 — legacy scan-cache import parity

The legacy v4–v18 JSON cache importer (`src/legacy_import.rs`) was verified against a
TypeScript oracle decoding the same generated legacy cache documents: **28 cases, 69
decoded files, 71 decoded records — zero diffs**. Cases cover versioned v18 payloads,
legacy positional row tails, corrupt/missing state disqualification, grok key rewriting,
malformed-count dating, insertion-order preservation, and incomplete-cache coverage
drops.

Command:

```text
node crates/pool-core/tests/legacy_import_parity.mjs
```

## Verification gates

```text
cargo test --manifest-path crates/Cargo.toml --workspace
cargo clippy --manifest-path crates/Cargo.toml --workspace --all-targets -- -D warnings
cargo fmt --manifest-path crates/Cargo.toml --all -- --check
node crates/pool-core/tests/legacy_import_parity.mjs
node crates/pool-core/tests/ingestion_shadow_parity.mjs
node crates/transcript-scan/tests/append_fuzz_parity.mjs
```

All green at the slice-3 commit: 62 lib tests + 5 kernel concurrency tests + scan-cache
conformance + transcript-scan conformance/fuzz, clippy clean with `-D warnings`, fmt
clean.

## Known fidelity gaps deferred to later slices

- `unresolvedServiceTierRecords` in the `usagePrepare` response is an approximation of
  the slice-4 correction protocol shape; the two-phase service-tier correction protocol
  itself is slice-4 scope and will replace it.
- `usageSubscribe`/`usageEvent` wire plumbing exists and is unit-tested for shape, but
  the TS-side `UsageService` shadow adapter that would consume live events is not wired
  into the production server — slice-3 user-visible responses remain TypeScript-computed
  per the spec gate.
- `reconciled` in the `usagePrepare` response currently reports whether the requested
  reconcile mode was satisfied from memory; the exact contract will be pinned when the
  TS adapter consumes it in slice 4.
