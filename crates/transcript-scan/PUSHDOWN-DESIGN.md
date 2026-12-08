# Scan aggregation pushdown design

This document records the boundary for the M1 scan-path optimization. It exists because the
correctness constraint spans three implementations: the Rust scanner, the daemon wire protocol,
and `UsageService`'s incremental TypeScript cache.

## What `UsageService` does with a daemon scan today

The daemon is used only for files that need a whole-file parse: cold files, rewritten or shrunk
files, compressed archives, and files whose saved parser state cannot be reused. Files unchanged
since the cache read, and plain files that merely grew, stay on the TypeScript reader because only
TypeScript currently implements resume from a saved position.

For each daemon `scanBatch` entry, `UsageService` currently reads:

- `records`: raw committed parser output;
- `tailRecords`: speculative records from the unterminated tail;
- `malformedRecords`: timestamps of malformed usage observations;
- `position`: committed resume offset, guard, and provider state.

It then runs the same `applyParsedFile` logic as a TypeScript whole-file parse:

1. committed rows are passed through `dedupeWithinFile` (first occurrence of a key wins, later
   copies merge token channels/cost by maximum);
2. tail rows are appended for the current read but are not committed to the scan cache;
3. malformed timestamps, the committed deduped rows, tail rows, and the position become the cached
   file entry;
4. saved unresolved-service-tier corrections are matched back onto equivalent reparsed records;
5. later summary code filters rows by the requested window, handles cross-file first-seen dedupe,
   resolves model aliases and pricing, and aggregates by day/hour, provider, model, and source.

The raw pre-dedupe committed array has no downstream consumer after step 1. In particular, no raw
record array is persisted, returned to clients, or needed for incremental append accounting. The
conformance corpus already freezes the exact canonical form as `scanCacheCommittedRecords`.

## Minimal sufficient daemon response

The minimal canonical record payload is therefore:

- committed records **after** `dedupeWithinFile`, in first-key occurrence order;
- tail records in parser order, not deduplicated;
- malformed-record timestamps;
- the exact resume position and provider state;
- counts of the raw and committed-deduped rows for diagnostics and parity checks.

Moving final day/model/token aggregation into the daemon would not be correctness-preserving as a
replacement for this payload. That aggregate depends on the requested window, timezone, model
filter/aliases, price overrides, rates table, and source directory. It also cannot represent the
scan cache: future incremental appends, deleted-file retention, cross-file first-key claiming,
hourly windows, distinct-session counting, and unresolved-tier correction all need row-level
timestamps, keys, token channels, speed, cost, model, and session identity.

## What stays in TypeScript

These remain TypeScript responsibilities unchanged:

- transcript discovery, walk order, freshness checks, and source ordering;
- incremental append/resume from cached positions, including host `fileId` validation;
- scan-cache persistence, cache ordering, retention pruning, deleted-file history, and reloads;
- cross-file dedupe and first-copy bucket ownership;
- service-tier correction resolution and preservation;
- request-dependent filtering and aggregation: windows, timezones, model filters/aliases, rates,
  price overrides, pricing, day/hour buckets, and final summary construction;
- graceful degradation when the daemon or the new capability is unavailable.

## What moves to Rust

Rust already parses the file and already has a byte-compatible port of `dedupeWithinFile` (the
conformance golden files prove it). M1 moves only the deterministic whole-file projection:

1. apply in-file committed-record dedupe/merge in the scanner worker;
2. intern repeated model and session strings within that file;
3. encode committed and tail rows in a compact positional row form;
4. keep parser semantics byte-compatible: no change to line splitting, lossy UTF-8 handling,
   timestamps, state round-trips, malformed diagnostics, tail handling, or resume positions.

This is aggregation pushdown, not a new semantic aggregate. The daemon returns the same logical
records the TypeScript path would have after its existing dedupe step.

## Wire design

Protocol version remains `1`; all existing commands and default response shapes are unchanged.
`scanFile` and `scanBatch` accept one additional `responseMode`, `"scanCache"`, and `hello` adds
the additive capability `"scan-cache"`. Clients must feature-detect that capability. An old daemon
simply continues to offer `pool`/`scan`; a new client then uses the TypeScript reader fallback.
An old client talking to a new daemon is unaffected because it never requests the new mode.

In `"scanCache"` mode the scan document keeps the existing identity, byte count, position, resumed
flag, and malformed timestamps. Raw `records` are omitted. The compact projection supersedes
`includeScanCache`; requesting both does not re-add the object-per-record form. A new
`scanCacheProjection` object carries:

- `models`: file-local intern table;
- `sessions`: file-local intern table;
- `committedRecords`: compact rows for `dedupeWithinFile(records)`;
- `tailRecords`: compact rows for the speculative tail.

Each row is a positional array. Indexes 0–11 are always present:

```text
0   timestampMs
1   modelIndex into models
2   sessionIndex into sessions
3   totals.uncachedInputTokens
4   totals.cachedInputTokens
5   totals.cacheCreationTokens
6   totals.outputTokens
7   totals.reasoningTokens
8   dedupeKey (string or null)
9   reportedCostUsd (number or null)
10  speed (0 = standard, 1 = fast, 2 = ultrafast)
11  optional-field bitmask
```

When bit 1 is set the next value is `rateModel` as a model-table index. When bit 2 is set the next
value is `cacheCreation1hTokens`. When bit 4 is set the next value is `modelCalls`. When bit 8 is
set the next value is `unresolvedServiceTierTurnId`. Optional values occur in that fixed order and
only when their bit is set, so every representable `UsageRecord` round-trips losslessly without
paying for trailing nulls on the common path.

The document also carries `recordCount`, `scanCacheCommittedRecordCount`, and `tailRecordCount`.
These counts are small and make incorrect projections detectable without reintroducing raw rows.

## Parity rule

For every fixture or generated input, decoding the compact projection must produce exactly the
same committed record array as `dedupeWithinFile` applied to the full-mode daemon response (and to
the TypeScript parser output), compared as canonical JSON. Tail records, malformed timestamps, and
positions must match the full response exactly. The 30-fixture conformance suite remains the
parser-semantics gate; it is not relaxed or rewritten for the production wire mode.
