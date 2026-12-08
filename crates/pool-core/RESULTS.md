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

All green at the slice-3 commit: 55 lib tests + 5 kernel concurrency tests + scan-cache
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
