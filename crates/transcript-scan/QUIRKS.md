# Semantic quirks and compatibility notes

This crate intentionally reproduces several behaviors that look odd in isolation. They come from
Stego's TypeScript usage scanner and from JavaScript's JSON/number semantics.

## Intentionally reproduced behavior

- **JavaScript canonical number output.** `JSON.stringify` has only one number type. A finite f64
  with an integral value is emitted as `0`, not Rust's usual `0.0`. `reportedCostUsd` uses a custom
  serializer for this reason; representation-sensitive golden comparison otherwise differs even when
  the numeric value is identical.
- **Claude token counts truncate.** Claude usage fields follow `tokenCount`: a finite positive JS
  number is truncated toward zero; missing, non-numeric, non-finite, zero, and negative inputs become
  zero. Rust stores the resulting count in `u64`.
- **Codex token counts validate as safe integers.** Codex usage passes through Effect `Schema.Int`,
  whose runtime behavior is `Number.isSafeInteger`, not truncation. Non-integral, negative,
  non-finite, or above-`2^53-1` token fields invalidate the usage object. This difference from Claude
  is deliberate.
- **Duplicate object keys.** `JSON.parse` keeps the last duplicate key. The Rust projector preserves
  object entry order and duplicates internally, then performs lookups from the end for the fields the
  reducer reads.
- **UTF-8 replacement.** Node's `Buffer.toString('utf8')` lossy-decodes malformed input. Rust first
  tries `str::from_utf8` and falls back to `String::from_utf8_lossy`; it does not reject the whole
  line merely because bytes are invalid UTF-8.
- **Raw-byte line splitting and marker gate.** Lines split only at byte `0x0A`; a final `0x0D` is
  stripped. The usage markers are matched as raw ASCII bytes before UTF-8 decoding or JSON parsing.
  Markers inside irrelevant strings are therefore false-positive candidates exactly as in TS.
- **Committed prefix versus speculative tail.** Only newline-terminated rows are committed. The final
  unterminated row is parsed against a copied/round-tripped provider state into `tailRecords` and is
  excluded from both `records` and scan-cache dedupe input.
- **Resume guard.** For plain `.jsonl`, `resumeOffset` is immediately after the final LF (not EOF),
  `guardLength=min(64,resumeOffset)`, and `guardHash` is unsigned 32-bit FNV-1a over the bytes before
  that offset. For `.jsonl.zst`, TS does not support byte-offset resume and returns a zero offset,
  zero guard length, and zero guard hash; this port does the same.
- **State round-trip for tails.** The committed Codex/Pi state is serialized before tail parsing and a
  copy is decoded back, matching the TS cache/state behavior. Consequently tail-only mutations do not
  leak into `position.state`, while malformed-tail diagnostics can still appear in
  `malformedRecords`.
- **Codex attribution is stateful.** Anonymous token rows, response/request ledgers, cumulative
  snapshots, fork-copy suppression, restart/reconcile/rewind/replay, bridge rows, compaction, model
  and service-tier state are all order-dependent. The scanner cannot be reduced to independent line
  parsing for Codex.
- **Pi session state is minimal but still stateful.** A valid `{type:"session",id}` row emits no usage
  record but updates the serialized `{sessionId}` used by later rows. Grok and Muse are stateless.
- **Grok timestamps are JS numbers, not integer milliseconds.** `agentTimestampMs` is used unchanged,
  including fractional values. The Rust public record model therefore stores `timestampMs` as `f64`
  and serializes it with JavaScript number spelling.

## Approximations and edge cases not proven by the golden corpus

- **General `Date.parse` syntax.** Real fixtures use ISO/RFC3339 timestamps. The Rust implementation
  uses strict RFC3339 parsing. JavaScript `Date.parse` accepts additional implementation-defined date
  forms; such inputs are outside the conformance corpus and are not claimed as byte-compatible.
- **Very large Claude token counts.** TS retains a floating-point count. Rust stores counts in `u64`;
  finite positive values above `u64::MAX` saturate under Rust's numeric cast. Usage counts in real
  transcripts are far below this range.
- **Streaming depth ceiling.** TS configures its projected JSON reader with `maxDepth: Infinity`.
  Rust uses recursive descent with a 2048-container ceiling to avoid stack overflow. Valid provider
  transcripts are nowhere near this depth, but adversarial deeper JSON is an intentional safety
  divergence.
- **Huge-line malformed-input equivalence.** TS switches from whole-line `JSON.parse` to its
  selective streaming tokenizer after 8 MiB. Rust always uses a whole-line selective projector. For
  valid JSON the consumed projection is the same. Exotic malformed huge rows can differ in exactly
  which partial projection is accepted because they exercise tokenizer error recovery rather than a
  semantic usage contract. No corpus fixture depends on that behavior.
- **Concurrent mutation while memory-mapping.** Plain files are memory-mapped read-only on the fast
  path. Normal append-only transcript writes are the intended use. If another process truncates or
  rewrites a file during an active scan, behavior is platform-dependent; TS also has no meaningful
  consistency guarantee for that mutation pattern.
- **Compressed input is buffered after decompression.** `.jsonl.zst` is decompressed through a zstd
  stream, then scanned from the decoded bytes. This is correct for the exposed result but uses memory
  proportional to decoded size. TS streams decoded chunks. Compressed files are archival snapshots in
  the source system and are not part of the benchmark corpus.
- **Host file identity is caller responsibility.** `scan_file_incremental` implements the engine-level
  guard/state resume contract. It deliberately omits host-specific `fileId` (`dev:ino` in TS); a cache
  driver must compare identity before reusing a position, just as the TS caller does. Positions whose
  state or byte guard do not validate fall back to a whole-file scan with `resumed:false`.
- **Commit-time size revalidation.** Incremental scans re-read only the append window and then
  revalidate file size before returning success. `ScanError::FileChanged` marks a dirty/racing snapshot
  so the caller must not commit it. Whole-file scans retain the same mmap/platform caveat below.

## Parser/performance invariants

- The scanner makes one Aho-Corasick pass over the committed input, recovers physical line
  boundaries locally around marker hits, and parses each matching line once in file order.
- The JSON projector validates all bytes, including ignored subtrees, but allocates/decodes only the
  provider-selected fields needed by the usage reducers.
- Unescaped strings and object keys are zero-copy borrows. Escaped strings are decoded only when they
  are selected or when an object key must be interpreted.
- `.jsonl` input is memory-mapped read-only and lazily paged; malformed input never causes partial
  committed records beyond the TS reducer semantics.
