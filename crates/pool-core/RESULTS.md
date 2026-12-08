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

## M4 domain cutover payoff

End-to-end production `UsageService` measurements were run on 2026-12-08 in the
`stego-payoff` worktree with `apps/server/scripts/bench-usage-domain.ts`. Each measured
run used a fresh Node child process, fresh state directory, copied byte-identical corpus,
pinned file mtimes, static preseeded rates, `usageHistoryRetentionDays: "unlimited"`, one
discarded warmup per mode, and three measured iterations per mode. Cold latency ends when
`readSummary` returns; persistence flushing is separately available as `settled` in the raw
JSON. Cold daemon-mode latency includes first daemon spawn/handshake/`usageOpen`, since that
is the user-visible first-read cost. Raw artifacts and environment notes are under
`crates-scratch/m4-payoff/`.

Machine: Windows 10.0.26300 x64, 13th Gen Intel Core i7-13700 (24 logical CPUs), 31.8 GiB
RAM, Node v22.23.2, release `stego-poold.exe` SHA-256
`7ab461e6ebe9537d4b79860fd081f6370e78a97a2fae082d5ff9e90ad481c3e0`.

Median wall time / total CPU (Node server plus captured daemon child):

| corpus                      |                    phase |  legacy `STEGO_USAGE_ENGINE=legacy` |                      daemon cutover | legacy/daemon wall ratio |
| --------------------------- | -----------------------: | ----------------------------------: | ----------------------------------: | -----------------------: |
| Claude 32 files / 51.80 MiB |           cold hydration |             240.2 ms / 282.5 ms CPU |             239.1 ms / 374.8 ms CPU |                    1.00x |
| Claude 32 files / 51.80 MiB | warm incremental refresh |               17.2 ms / 31.0 ms CPU |               49.4 ms / 46.9 ms CPU |                    0.35x |
| Claude 32 files / 51.80 MiB |     warm aggregate query |   4.07 ms/query / 7.17 ms CPU/query | 33.13 ms/query / 35.18 ms CPU/query |                    0.12x |
| Codex 50 files / 51.09 MiB  |           cold hydration |             259.6 ms / 406.5 ms CPU |             265.1 ms / 374.5 ms CPU |                    0.98x |
| Codex 50 files / 51.09 MiB  | warm incremental refresh |               41.8 ms / 77.0 ms CPU |               91.0 ms / 78.1 ms CPU |                    0.46x |
| Codex 50 files / 51.09 MiB  |     warm aggregate query | 13.69 ms/query / 18.25 ms CPU/query | 64.82 ms/query / 68.36 ms CPU/query |                    0.21x |

Peak working-set snapshots at cold-read completion were not a daemon win in this harness:
Claude server peak was 305.8 MiB legacy vs 270.9 MiB daemon-mode, with daemon process peaks
of 42.8 MiB and 47.4 MiB respectively; Codex server peak was 286.6 MiB legacy vs 273.1 MiB
daemon-mode, with daemon peaks of 28.7 MiB and 47.8 MiB. These are per-process Windows
working-set peaks, not a precise peak combined-memory measurement.

Correctness held under the benchmark's cross-process semantic parity check for both providers:
exact bucket identity, integer token/record/session totals, aggregate nanodollar cost, and
source row counts matched in every measured cold, incremental, cached-control, and aggregation
query run. Individual f64 bucket cost components can differ by about one microdollar across
independently hydrated processes because addition order differs; the raw JSON retains those
values instead of treating that representation artifact as a data mismatch.

The important performance result is negative, not a payoff: at this ~52 MiB scale the daemon
cutover is neutral for cold hydration and substantially slower for warm incremental refresh
and warm aggregation. Two structural facts explain most of that outcome and bound how the
numbers should be interpreted:

1. `STEGO_USAGE_ENGINE=legacy` is not a pure-TypeScript scanner. `UsageService`'s legacy
   aggregation path still uses the pre-existing scan daemon for whole-file transcript scanning
   (`apps/server/src/usage/UsageService.ts`, `readTranscriptFiles`). Consequently these numbers
   isolate the usage-domain ownership/aggregation cutover on top of the already-migrated scan
   plane; they must not be added to the scan-only speedup as if scan time were being migrated
   again. A truly pre-scan-daemon TypeScript end-to-end baseline requires either historical
   code or an explicit scan-disable hook and remains unmeasured here.
2. The warm-query comparison is asymmetric by design. After the untimed rollup warmup, legacy
   aggregation reuses TypeScript per-file rollups, while daemon mode performs a SQLite/wire
   aggregation per distinct query. The cached-control rows in the raw output are almost as
   expensive as distinct aggregation queries in daemon mode, indicating fixed daemon freshness/
   wire cost dominates this small corpus rather than useful aggregation work.

Other caveats: Windows process CPU accounting is quantized (often 15.625 ms); cold iterations
show substantial spread (for example Claude daemon cold was 219.8/239.1/388.7 ms); rates were
a small deterministic document rather than the production multi-megabyte rates cache; and the
incremental mutation was approximately 24 KiB appended plus 152 KiB new-session input for
Claude, and 5.4 KiB appended plus 179 KiB new-session input for Codex. No real user data or
network access was used.

## M4 warm-path performance fix — per-file rollup reuse in the daemon

Date: 2026-12-08, branch `feat/m4-perf-fix`. The payoff measurement above showed the daemon
losing 8x/4x on warm distinct-window aggregation queries. A measured breakdown (method and
raw artifacts in `crates-scratch/m4-perf-fix/STEP0-BREAKDOWN.md`) refuted the initial
wire-dominated hypothesis: summarize responses are only ~8-10 KB at this scale, and the cost
was daemon-side compute — `aggregate_sources` re-priced and re-bucketed all ~30k records on
every query (20.3 ms Claude / 26.4 ms Codex), plus a per-prepare `unresolvedServiceTierRecords`
scan that serialized every codex record's identity JSON (~25 ms, codex only).

The fix mirrors the TypeScript pipeline's structural advantage inside the daemon:

- Per-file pre-aggregated rollups (`build_file_rollup` in `usage_aggregate.rs`): `(day,
  alias-mapped model)` partial buckets plus pre-filter file facts (`rawDays`, `hasDedupeKey`),
  cached in the usage actor keyed by path and validated by a new per-file content serial that
  bumps on every cache replacement or in-place service-tier correction. Rollup contexts key on
  timeZone + priceOverrides + modelAliases + modelFilter; a rates update clears the cache.
  Eligibility mirrors `canUseRollup` in `UsageService.ts`: daily resolution only, no tail
  records, no internal duplicate keys, path unique across the aggregate input, every dedupe
  key globally unique and absent from external rows, and no cross-file session involvement
  for codex (conservative per-generation shared-session memo plus per-query fallback/external
  session intersection). One deviation is deliberate: unresolved service-tier markers do not
  disqualify, because the content serial already invalidates the rollup exactly when a
  correction mutates the file — the TypeScript disqualifier exists only because its WeakMap
  keys on object identity and cannot see mutations.
- `unresolvedServiceTierRecords` occurrence scanning is memoized per scan generation; only
  the window filter is query-dependent.

Parity held byte-exact everywhere: `ingestion_shadow_parity.mjs` reports zero diffs across
all 21 comparisons including the aggregation matrix (canonical bucket bytes and
insertion-order revision bytes), and the benchmark's cross-process semantic parity check
matched exactly in every measured phase for both providers.

Median-of-3 wall measurements, same machine and harness as the payoff table above
(raw: `crates-scratch/m4-perf-fix/rollup-{claude,codex}.json`, baselines in
`baseline-{claude,codex}.json`):

| corpus                      |                    phase | legacy wall | daemon before | daemon after | before ratio | after ratio |
| --------------------------- | -----------------------: | ----------: | ------------: | -----------: | -----------: | ----------: |
| Claude 32 files / 51.80 MiB |           cold hydration |     197.4ms |       216.4ms |      173.3ms |        1.04x |       1.14x |
| Claude 32 files / 51.80 MiB | warm incremental refresh |      14.5ms |        47.9ms |       21.9ms |        0.35x |       0.66x |
| Claude 32 files / 51.80 MiB |     warm aggregate query |    2.27ms/q |     32.57ms/q |     3.66ms/q |        0.12x |       0.62x |
| Codex 50 files / 51.09 MiB  |           cold hydration |     230.5ms |       258.0ms |      199.3ms |        1.08x |       1.16x |
| Codex 50 files / 51.09 MiB  | warm incremental refresh |      38.5ms |        93.6ms |       60.4ms |        0.49x |       0.64x |
| Codex 50 files / 51.09 MiB  |     warm aggregate query |   12.53ms/q |     66.16ms/q |     7.15ms/q |        0.24x |   **1.75x** |

(Legacy/before baselines differ slightly across measurement days because the corpus is
re-copied per run; the before column uses the same-day reproduction in
`baseline-{claude,codex}.json` where phases overlap, and the original payoff medians
otherwise. All rows on the after side are same-day medians with exact parity.)

Per-query daemon compute after the fix (self-reported, probe artifacts
`probe-rollup-{claude,codex}.json`): aggregation 20.3/26.4 ms -> **0.07/0.10 ms**,
materialize 1.7/3.0 ms -> 0.36/0.11 ms, codex prepare compute 25.5 ms -> 1.2 ms.

Honest remainder: at this corpus size the warm distinct-window query is now dominated by
fixed costs both modes share (TypeScript scan-dir/settings/revision path, ~2-3 ms) plus the
daemon's two wire round trips (~2 ms of pipe latency on Windows). The Claude query ratio
0.62x is within noise of those fixed floors — the daemon's own aggregation work is now
0.1 ms of a 3.7 ms query — while Codex, whose legacy per-record cost is real, is 1.75x
_faster_ than legacy. Closing the residual Claude gap requires cutting daemon-specific
round-trip latency (e.g. a combined prepare+summarize fast path), and the warm incremental
refresh gap (0.64-0.66x) lives in the scan/ingestion path rather than aggregation; both are
deliberately out of scope here because they are not rollup-shaped problems.
