# pool-core ingestion semantic quirks and compatibility notes

The usage ingestion engine deliberately reproduces behaviors of Stego's TypeScript
`UsageService` cache driver that look odd in isolation. The shadow parity harness
(`tests/ingestion_shadow_parity.mjs`) is the authority: any "more correct" behavior that
differs from the TypeScript driver is a bug here, not an improvement.

## Cache identity, ordering, and dedupe

- **Cache key is the path string as walked.** No canonicalization, case folding, or symlink
  resolution is applied to cache keys. Two spellings of the same file are two cache entries,
  exactly as in TypeScript.
- **Insertion order is load-bearing.** After every scan the cache is reordered to
  `[walked files in walk order] + [deleted files in previous cache order]`. This order is
  persisted (`cache_order` table) and included in the shadow fingerprint. Rust `HashMap`
  iteration order must never leak into scan or commit order.
- **First-winner dedupe across files.** `dedupeKey` collisions are won by whichever file
  comes first in cache order. Reordering or re-scanning a subset of files must not change
  the winner, mirroring `dedupeWithinFile` applied over concatenated cache order in TS.
- **Correction preservation by occurrence order.** Whole-file reparses match tier
  corrections to newly parsed records by identity-key occurrence order, not by index. A
  reparse that produces the same records in a different order can therefore attach
  corrections to different logical rows — same as TS `applyParsedFile`.
- **Read failure is not an empty scan.** A file that fails to read keeps its cached records
  with `failed: true` and is never committed as an empty file. Consequently `cover` and
  `recordFullScan` are skipped for the source in that pass (coverage only advances when
  nothing went unread).

## Coverage keys and full-scan freshness

- **Coverage key is `provider + "\0" + dir`, not `sourceKey`.** The manifest `sourceKey`
  is host-configured identity used for dirty-row persistence; coverage and full-scan
  markers key on the provider/dir pair because two sources for the same pair share
  coverage in TS (`${provider}\0${dir}` string concatenation). The NUL separator is
  literal in both runtimes.
- **`recordFullScan` keeps a 32-entry rolling window keyed by window start.** Entries with
  `windowStartMs >=` the new scan's window start are dropped, the list is capped at 31
  kept entries, then the new entry is appended. `freshFullScanAtMs` picks the _newest_
  entry whose `windowStartMs <= query window start` and whose age is within `maxStaleMs`;
  entries are not required to exactly match the query window.
- **Provider takeover invalidates the old provider's full-scan markers** for the same dir,
  because rows are keyed by provider and a stale marker would suppress a needed rescan.

## Deletion, rename, and compressed archival

- **Deleted files retain their rows.** A file that disappears from the walk stays in the
  cache (and in SQLite) with its records intact; only `deletedAt`-style retention pruning
  removes it. Rename therefore looks like delete + add and the old path keeps its history.
- **`.jsonl.zst` archive replaces the original.** When a compressed sibling is
  successfully read and the original `.jsonl` is absent from the walk, the original's
  cache entry is dropped in favor of the archive. Compressed entries are never
  byte-offset resumable (`resumeOffset=0`), so they always reparse whole-file.
- **Retention pruning is window-driven, not time-driven.** Pruning happens inside
  `usagePrepare` against the retention cutoff computed from the query window, matching the
  TS reconcile path.

## Windows paths and file identity

- **Directory containment comparison is case-insensitive per component on Windows**,
  replicating Node `path.win32.relative` semantics: drive letters and UNC share names
  compare case-insensitively, `..\` segments are normalized before comparison, and a
  `\\?\`-prefixed path is _not_ inside its plain-spelling twin (prefix mismatch is
  significant). Golden vectors live in
  `windows_within_directory_matches_node_win32_goldens`.
- **Host file identity is `dwVolumeSerialNumber` + `nFileIndexHigh/Low`** via
  `GetFileInformationByHandle`, matching what libuv synthesizes into Node bigint stat's
  `dev`/`ino`. Rust std metadata does not expose these as stable APIs.
- **Identity mismatch degrades to whole-file reparse, never wrong data.** If the host
  identity cannot be obtained or does not match the cached one, resume is disabled but the
  scan still proceeds. Correctness never depends on the watcher or on identity matching.

## Watcher semantics

- **The watcher is an accelerator, never a correctness dependency.** Every watcher event
  only marks the source dirty; the reconcile pass re-walks the directory and re-derives
  everything from stat results. Watcher failure, overflow, or a missed event is
  indistinguishable from "nothing changed until the next query-time reconcile".
- **Events are coalesced per source with a debounce deadline**; the exact event kind
  (create/write/remove/rename) is intentionally discarded.

## JavaScript number semantics

- Sizes, mtimes, coverage timestamps, and window bounds are `f64` end to end, because the
  TS side compares them as JS numbers (including fractional grok timestamps). Converting
  to integers would change equality behavior at exactly the boundary cases the shadow
  harness exercises.

## Aggregation and pricing semantics

- **Keyed-record insertion order is semantic.** Cross-file dedupe merges copies into the
  first copy's bucket; keyed contributions are accumulated at finish time in first-seen
  insertion order. Rust hash-map iteration order must never leak into cost addition because
  binary64 addition is not associative.
- **A keyed copy outside the window still claims its key.** Later in-window copies then only
  update the held copy and may contribute nothing, matching TypeScript exactly.
- **Bucket ordering follows JavaScript `localeCompare`, not byte ordering.** The current
  implementation uses a lowercase-primary deterministic approximation suitable for the ASCII
  provider/model corpus; full ICU collation is a documented slice-5 integration decision.
- **Bucket/revision JSON property order is contractual.** Summary revision bytes hash the
  insertion-ordered payload, so buckets are constructed field-by-field rather than through
  sorted maps or reordered structs.
- **Reported-cost scaling is not list pricing.** Category costs and speed premium scale by
  `reported / listCost`; cache savings remain unscaled list-price savings. Overrides suppress
  provider-reported cost and use per-million settings keys exactly.
- **Timezone conversion is wall-clock arithmetic.** Day strings come from the IANA zone;
  hourly `hourIndex` is anchored at `sinceTimeMs`, not at the zone's wall-clock hour.
- **Service-tier corrections survive reparses by identity plus occurrence order.** Whole-file
  reparses consume same-identity corrections in row order; resumed tail reparses only inherit
  cached tail corrections when both tail index and identity match.
