# Transcript usage parser conformance expectations

This directory freezes the behavior of Stego's current TypeScript transcript usage readers so a
Rust implementation can be tested without inferring behavior from implementation details.

Oracle source snapshot:

- repository: `..\stego`, branch `main`, HEAD `abf208b637b976829441923817bfefe9b62d6510`
  (the worktree contains unrelated uncommitted changes, so the content hashes below are the real oracle identity)
- `packages/provider-core/src/server/usage.ts` sha256 prefix `8ec424f2b0f6396f`
- `apps/server/src/provider/Drivers/claudeUsage.ts` sha256 prefix `e443f970d5af80b4`
- `apps/server/src/provider/Drivers/codexUsage.ts` sha256 prefix `a59d0f13831b90d8`
- `apps/server/src/usage/usageTranscriptReader.ts` sha256 prefix `790482644a6e2668`
- `apps/server/src/usage/usageScanCache.ts` sha256 prefix `4a0c30a846be3f71`
- `apps/server/src/usage/usageAggregation.ts` sha256 prefix `808ca3edde20596d`

## Oracle entry point

The expected files were produced by calling:

```ts
readTranscriptRecords(filePath, claudeUsageFormat | codexUsageFormat);
```

with no resume position and with the default streaming threshold of 8 MiB. The TypeScript result's
host-specific `position.fileId` was deliberately removed from the golden files. Everything else is
preserved.

The machine-readable golden output is authoritative. This document is the human-readable index and
explains why the outputs are what they are. If this file and a golden JSON file disagree, the golden
JSON plus the cited parser source wins.

## Golden JSON schema (`t3-transcript-usage-conformance/v1`)

Keys are recursively sorted in the JSON files. A conforming implementation should compare parsed
JSON values, not object key order or whitespace.

- `schema`: literal `t3-transcript-usage-conformance/v1`.
- `provider`: `claude`, `codex`, `grok`, `pi`, or `muse`.
- `fixture`: path of the input relative to the corpus root.
- `inputBytes`: byte length of the exact UTF-8 input file.
- `inputSha256`: SHA-256 hex digest of the exact input bytes.
- `records`: `TranscriptParseResult.records`, records from newline-terminated committed lines only.
  This array is **not** pre-deduplicated.
- `tailRecords`: speculative records produced by parsing the final unterminated byte sequence against
  a copy of the committed state. These are not committed and must be parsed again on the next scan
  (`usageTranscriptReader.ts:482-487`).
- `malformedRecords`: timestamps of malformed/inconsistent usage observations read from the tail-state
  copy. For these fixtures there are no malformed tail-only records, so the values are committed-line
  diagnostics.
- `scanCacheCommittedRecords`: `dedupeWithinFile(records)` (`usageScanCache.ts:424-440`). This is the
  committed-record representation that the scan cache and later scan pipeline use. It intentionally
  excludes `tailRecords`.
- `position.resumeOffset`: byte offset immediately after the final newline byte (`0x0A`) consumed.
  It excludes an unterminated tail (`usageTranscriptReader.ts:462-478`).
- `position.guardLength`: `min(64, resumeOffset)` for uncompressed files; 0 for `.jsonl.zst`
  (`usageTranscriptReader.ts:489`).
- `position.guardHash`: unsigned FNV-1a 32-bit hash of the last `guardLength` bytes immediately before
  `resumeOffset` (`usageTranscriptReader.ts:73-80`, `292-309`, `489-495`).
- `position.state`: serialized parser state at the committed offset. Claude is stateless and therefore
  `null`; Codex has a substantial state object; Pi has `{sessionId}`; Grok and Muse are stateless.
- `resumed`: always `false` in this corpus because no resume position was supplied.

`UsageRecord` fields are defined at `packages/provider-core/src/server/usage.ts:14-29`. In these
fixtures optional fields are absent rather than `undefined`; JSON has no `undefined`.

## Grok, Pi, and Muse fixture expectations

The six newer fixtures are intentionally compact adversarial inputs generated as data, then frozen with
the production TypeScript oracle:

- `grok/01_multi_model_cost_split.jsonl`: multi-model insertion-order output, ticked versus unticked cost
  allocation, negative-tick/null-USD behavior, reasoning clamping, fractional agent timestamps, top-level
  fallback rows, non-turn rows, and zero-row drops.
- `grok/02_edges_and_unterminated_tail.jsonl`: single-model top-level `modelCalls` fallback, invalid/empty
  model entries, cache arithmetic clamping, and a valid unterminated tail row.
- `pi/01_messages_auxiliary_and_sessions.jsonl`: parent/fork session mutation, assistant `responseModel`
  precedence, tool/compaction/branch-summary model assignment, cache-warm usage, positive-cost zero-token
  retention, zero-cost zero-token drops, and invalid Effect-schema shapes.
- `pi/02_unterminated_tail.jsonl`: committed state plus speculative assistant tail.
- `muse/01_runtime_session_envelopes.jsonl`: schema payload versions 1/3, duplicate committed rows and
  scan-cache dedupe, string/object model forms, cache nullish fallback and negative first-value precedence,
  reasoning clamping, invalid envelope kinds/types/timestamps, and zero-row drops.
- `muse/02_unterminated_tail.jsonl`: speculative envelope tail.

Detailed reducer semantics are in `PARSER_SEMANTICS.md` section 20. Golden JSON remains authoritative.

## Token tuple notation used below

`u/c/w/o/r` means:

- `u`: `totals.uncachedInputTokens`
- `c`: `totals.cachedInputTokens`
- `w`: `totals.cacheCreationTokens`
- `o`: `totals.outputTokens`
- `r`: `totals.reasoningTokens`

`raw` is `records.length`; `cache` is `scanCacheCommittedRecords.length`; `tail` is
`tailRecords.length`. `malformed` lists exact millisecond timestamps.

The base instant `2026-08-01T10:00:00.000Z` is `1785578400000` ms. The fork fixtures use base
`2026-08-01T05:00:00.000Z` = `1785560400000` ms.

## Claude fixture expectations

Claude record construction is specified by `claudeUsage.ts:40-118`. Essential facts used below:

- line/object ignored unless top-level `type` is exactly `"assistant"` (`:44`)
- `message` and `message.usage` must be objects (`:46-52`)
- timestamp must parse (`:54-55`, `usage.ts:53-57`)
- model must be a non-empty string and not `<synthetic>` (`:57-58`)
- token channels are `tokenCount`: positive finite numbers truncated, all else zero
  (`usage.ts:49-51`)
- `input_tokens` is already the uncached input count for Claude (unlike Codex)
- `cache_creation.ephemeral_1h_input_tokens` becomes optional `cacheCreation1hTokens` only if positive
  after coercion (`claudeUsage.ts:33-38`)
- finite numeric top-level `costUSD` is copied; everything else becomes `null` (`:65`, `:81`)
- speed is `fast` only for exact lowercase string `"fast"` (`:82`)
- dedupe key is `${message.id ?? ""}:${requestId ?? ""}`, or `null` only when both are absent (`:60-63`)
- valid advisor iterations emit separate records with suffix `:advisor:<original array index>` (`:86-116`)
- Claude is stateless (`claudeUsage.ts:121-133` has no state codec)

### `claude/01_basic_single_record.jsonl`

- bytes 554, physical lines 1, final newline yes
- raw 1, cache 1, tail 0, malformed `[]`
- record at `1785578400000`, model `claude-sonnet-4-6`, session `claude-basic-session`, speed `standard`
- totals exactly `u123/c456/w78/o42/r0`
- `cacheCreation1hTokens: 48`, `reportedCostUsd: 0.0123`, dedupe key `msg_basic:req_basic`

### `claude/02_content_block_dedupe.jsonl`

- lines 3, raw 3, cache 1, tail 0
- all three raw records share key `msg_copy:req_copy`, timestamp `1785578400000`, model
  `claude-sonnet-4-6`, speed `standard`, session `claude-session-1`
- raw output progression exactly:
  1. `u2/c67934/w1097/o3/r0`
  2. `u2/c67934/w1097/o100/r0`
  3. `u2/c67934/w1097/o264/r0`
- `scanCacheCommittedRecords[0]` is the first copy's identity/time/model/session/speed with merged
  totals `u2/c67934/w1097/o264/r0`. This is the per-channel maximum merge from
  `usageAggregation.ts:333-371` applied by `dedupeWithinFile`.

### `claude/03_synthetic_excluded.jsonl`

- lines 3, raw 3, cache 3
- the executor whose model is `<synthetic>` emits nothing
- expected records:
  1. `claude-sonnet-4-6`, `u11/c22/w3/o7/r0`, key `msg_real:req_real`
  2. executor `claude-sonnet-4-6`, `u20/c30/w4/o9/r0`, key `msg_advisors:req_advisors`
  3. advisor `claude-haiku-4-5`, `u12/c3/w2/o4/r0`, key `msg_advisors:req_advisors:advisor:1`
- the synthetic advisor at iteration index 0 is skipped; the valid advisor at original index 1 keeps
  suffix `:advisor:1`, not a compacted ordinal.

### `claude/04_cost_variants.jsonl`

- lines 6, raw/cache 6
- all are `claude-sonnet-4-6`, `standard`, timestamp `1785578400000`, and have `u1/c0/w0/oN/r0`,
  where `o` is 1 through 6 in file order
- exact costs:
  - `msg_cost_number`: `1.25`
  - `msg_cost_absent`: `null`
  - `msg_cost_zero`: `0`
  - `msg_cost_negative`: `-0.5`
  - `msg_cost_string`: `null` because string `"0.75"` is not a number
  - `msg_cost_null`: `null`
- negative finite numbers are copied as costs even though negative cost is economically odd; the parser
  only checks `typeof cost === "number" && Number.isFinite(cost)`.

### `claude/05_speed_variants.jsonl`

- lines 5, raw/cache 5
- exact speed sequence: `standard`, `fast`, `standard`, `standard`, `standard`
- missing, `"standard"`, `"ultrafast"`, and uppercase `"FAST"` all map to `standard`; Claude has no
  ultrafast path in this parser.

### `claude/06_advisor_iterations.jsonl`

- one physical line, raw/cache 3
- records in exact order:
  1. executor `claude-sonnet-4-6`, fast, `u4/c118320/w2676/o4506/r0`, cost `0.375`, key
     `msg_advisor_parent:req_advisor_parent`, no `cacheCreation1hTokens`
  2. advisor index 1, `claude-fable-5-1`, fast, `u54204/c0/w500/o4229/r0`,
     `cacheCreation1hTokens: 300`, cost `null`, key
     `msg_advisor_parent:req_advisor_parent:advisor:1`
  3. advisor index 4, `claude-haiku-4-5`, fast, `u12/c3/w2/o4/r0`, no 1h field, cost `null`, key
     `msg_advisor_parent:req_advisor_parent:advisor:4`
- skipped iterations: index 0 has type `message`, index 2 is `<synthetic>`, index 3 has no model, and
  index 5 is a string.
- advisors inherit executor speed but not executor cost/session-independent identity fields beyond
  session/timestamp (`claudeUsage.ts:100-116`).

### `claude/07_cache_creation_1h.jsonl`

- lines 5, raw/cache 5
- exact optional 1h values by message id:
  - `msg_ttl_split`: `600000`, totals `u0/c0/w1000000/o0/r0`
  - `msg_ttl_missing`: absent, totals `u0/c0/w100/o1/r0`
  - `msg_ttl_zero`: absent, totals `u0/c0/w100/o2/r0`
  - `msg_ttl_fraction`: `7` after truncation of `7.9`, totals `u0/c0/w100/o3/r0`
  - `msg_ttl_negative`: absent, totals `u0/c0/w100/o4/r0`

### `claude/08_malformed_and_noise.jsonl`

- physical lines 9; lines 2-6 are documented non-JSON/noise lines
- raw/cache 2, tail 0, malformed `[]`
- exact outputs:
  1. key `msg_noise_before:req_noise_before`, totals `u10/c0/w0/o11/r0`
  2. key `msg_noise_after:req_noise_after`, totals `u10/c0/w0/o13/r0`
- malformed JSON is silently ignored because `JSON.parse` failure returns no records
  (`claudeUsage.ts:23-31`). Claude has no malformed-record diagnostic state.

### `claude/09_unterminated_tail.jsonl`

- physical lines 2; final byte is not LF
- raw/cache 1, tail 1
- committed `resumeOffset` is 474, not the file length 932
- committed record: key `msg_tail_committed:req_tail_committed`, `u10/c0/w0/o5/r0`
- tail-only speculative record: key `msg_tail_open:req_tail_open`, `u10/c0/w0/o7/r0`
- guard hash/length are computed at the committed offset, so the tail is not protected as committed input.

### `claude/10_unicode_and_crlf.jsonl`

- physical lines 2, all committed line endings CRLF, valid UTF-8 with Korean/emoji/non-ASCII content
- raw/cache 2, tail 0
- session id for both records is the Unicode string `세션-α`
- first input timestamp `2026-08-01T12:00:00+02:00` normalizes through `Date.parse` to
  `1785578400000` ms; second timestamp `.123Z` becomes `1785578401123`
- totals: `u10/c20/w3/o6/r0` then `u11/c21/w4/o7/r0`
- a trailing carriage return byte is stripped before UTF-8 decoding (`usageTranscriptReader.ts:407-413`).

### `claude/11_token_count_coercion.jsonl`

- lines 3, raw/cache 3
- exact totals:
  1. `u12/c0/w0/o0/r0`: `12.9` truncates to 12; negative cache read, zero cache creation, and string output become 0
  2. `u1000/c0/w2/o3/r0`: `0.8` truncates to 0, `2.9` to 2, `3.1` to 3
  3. `u0/c0/w0/o0/r0`: string and null are not numbers
- records with all-zero token totals are still records. There is no nonzero-tokens gate in Claude.

### `claude/12_missing_identity_and_invalid_shapes.jsonl`

- physical lines 9, raw/cache 4
- exact dedupe keys in output order:
  1. `null` when both message id and request id are absent
  2. `msg_only:` when only message id exists
  3. `:req_only` when only request id exists
  4. `msg_no_session:req_no_session`; this row has no string `sessionId`, so output `sessionId` is exactly
     the empty string while the key still forms normally
- ignored shapes include invalid timestamp, `type:"user"`, missing usage, empty model, and non-object message.

### `claude/13_very_long_line.jsonl`

- bytes 8,500,960; first committed line alone exceeds the default 8 MiB streaming threshold
  (`usageTranscriptReader.ts:52`, `428-460`)
- raw/cache 2, tail 0
- first record key `msg_big:req_big`, fast, cost `0.25`, totals `u10/c20/w5/o42/r0`
- second ordinary record key `msg_after_big:req_after_big`, standard, totals `u10/c0/w0/o7/r0`
- the streaming projection selects only fields declared at `claudeUsage.ts:122-129`; megabytes of tool
  content must not affect the usage result.

### `claude/14_realistic_session.jsonl`

- physical lines 242, bytes 142,933, deterministic synthetic-but-realistic multi-turn session
- raw 180, cache 60, tail 0, malformed `[]`
- raw ordering interleaves three copies per assistant message; every executor key occurs three times
- exact full output is large and is therefore authoritative in
  `expected/claude/14_realistic_session.expected.json`
- important aggregate invariants:
  - 55 executor dedupe keys and 5 advisor keys survive in-file dedupe (60 total)
  - 5 synthetic executor messages are ignored
  - 5 valid advisor iterations appear at turns 10, 20, 30, 40, 50
  - for each executor key, merged output equals the final copy's maximum output; input/cache channels are
    constant across copies
  - first raw record: `1785582073000`, `u3/c40317/w337/o18/r0`
  - final raw record: `1785586015000`, `u2/c57435/w535/o195/r0`
- this fixture is intended for throughput/allocation behavior as well as semantic conformance.

## Codex fixture expectations

Codex parsing is stateful. The record mapping is at `codexUsage.ts:446-481`:

- Codex `input_tokens` is inclusive of cached and cache-write portions; emitted
  `uncachedInputTokens = input - cached - cache_write` (`:451-459`)
- `cachedInputTokens = cached_input_tokens`
- `cacheCreationTokens = cache_write_input_tokens`
- `outputTokens = output_tokens`
- `reasoningTokens = reasoning_output_tokens`, a subset of output
- cost is always `null`
- dedupe key is `null` except identified `token_usage_record` rows, where it is
  `JSON.stringify(["codex", sessionId, responseId])` (`:267-282`)
- unresolved tier attribution is added only before any thread settings row was seen, when provider is
  `openai` and session/turn ids are non-empty (`:474-479`)

### `codex/01_legacy_no_cumulative_basic.jsonl`

- lines 5, raw/cache 2
- first snapshot at `1785578405000`: usage object input 100, cached 30, write 10, output 20, reasoning 5
  maps to `u60/c30/w10/o20/r5`
- exact repeat of the same last-token usage at the next line is suppressed by `lastUsageSignature`
  (`codexUsage.ts:411-413`)
- second different snapshot at `1785578407000` maps to `u80/c40/w0/o25/r7`
- both records carry `unresolvedServiceTierTurnId: turn-legacy` because no settings row has been seen
  and provider/session/turn are available.

### `codex/02_cumulative_normal_progression.jsonl`

- lines 7, raw/cache 3
- exact records:
  1. `1785578410000`, fast, `u60/c30/w10/o20/r5`
  2. `1785578411000`, fast, `u20/c5/w5/o5/r2`
  3. `1785578412000`, ultrafast, `u7/c2/w1/o2/r1`
- cumulative snapshots validate exact deltas against `lastCumulativeUsage` (`codexUsage.ts:331-387`).
- tier `priority` aliases to fast; `ultrafast` stays ultrafast (`:484-489`).
- no unresolved tier fields because the first settings row precedes usage.

### `codex/03_continuation_no_baseline_latest_only.jsonl`

- lines 6, raw/cache 2
- first cumulative snapshot inherits old totals (500 input/60 output) while reporting only the current
  100/20 request. With no prior baseline, only `last` is billed once the unseen prefix is valid usage
  (`codexUsage.ts:382-387`).
- exact outputs:
  1. `1785578402000`, `u60/c30/w10/o20/r5`
  2. `1785578405000`, `u10/c0/w0/o2/r0`
- repeating the same event does not bill again; the small same-cumulative row is ignored by the
  no-cumulative-change test at `:348-354` before the final exact-delta event bills normally.

### `codex/04_resume_restart_counters.jsonl`

- lines 6, raw/cache 3
- exact outputs at 2s/3s/4s: `u100/o20`, `u30/o5`, `u10/o2` (all cache/reasoning zero)
- `cumulative == last` means a new Codex process restarted cumulative counters (`:364-366`). The exact
  same `(timestamp,last)` pair is a replay and suppressed by `sequenceStartSignature` (`:367-373`), but
  a later different request may also restart with the same equality shape and must still bill.

### `codex/05_rewind_rebase.jsonl`

- lines 7, raw/cache 4, malformed `[]`
- exact outputs: `u50/o10`, `u30/o5`, `u20/o4`, `u10/o2` at 2s/3s/4s/5s
- the third cumulative counter is lower than the prior baseline, but because it is newer than
  `latestCumulativeAtMs` it is a true rewind/rebase, not a stale replay (`:374-387`).
- because `cumulative - last` remains a valid usage object, the reported `last` is billed and the lowered
  cumulative becomes the new baseline. No malformed diagnostic is produced in this exact-valid case.

### `codex/06_stale_snapshot_replay_malformed.jsonl`

- lines 6, raw/cache 3, malformed exactly `[1785578402500]`
- exact billed records:
  1. `1785578402000`, `u100/c0/w0/o20/r0`
  2. `1785578403000`, `u30/c0/w0/o8/r0`
  3. `1785578404000`, `u10/c0/w0/o2/r0`
- the middle stale snapshot at 2.5s is older than the baseline dated at 3s and does not reconcile. It is
  classified as replayed, the prior baseline is restored, and it is counted malformed but not billed
  (`codexUsage.ts:388-405`).

### `codex/07_interrupted_turn_bridge.jsonl`

- lines 9, raw/cache 4, malformed `[]`
- exact outputs:
  1. `1785578401000`, `gpt-6-sol`, standard, `u100/c0/w0/o20/r0`, unresolved `turn-1`
  2. `1785578402000`, same model/turn, `u150/c0/w0/o10/r0`
  3. `1785578403000`, same model/turn, `u50/c0/w0/o5/r0`
  4. `1785578406000`, `gpt-6-astra`, fast, `u30/c0/w0/o5/r0`, no unresolved field
- anonymous `token_usage_record` rows are not emitted immediately. At the next cumulative snapshot they
  bridge the exact counter gap and are emitted before the snapshot's own final request
  (`codexUsage.ts:90-118`, `388-427`).
- the last anonymous row's remainder after subtracting `last` is zero and is filtered out, so only one
  output is produced for the final request, not two.

### `codex/08_identified_response_ledger.jsonl`

- lines 9, raw/cache 3
- exact records:
  1. `1785578402000`, `u80/c0/w0/o10/r0`, key `["codex","codex-ledger","resp-1"]` as a JSON string
  2. `1785578405000`, `u90/c0/w0/o15/r0`, key `["codex","codex-ledger","resp-compaction"]`
  3. `1785578408000`, `u30/c0/w0/o5/r0`, key `null`
- while `requestLedgerActive` is true, `token_count` snapshots rebase cumulative state but emit no usage
  (`codexUsage.ts:325-329`). A later `turn_context` clears ledger mode (`:246-257`), after which ordinary
  cumulative snapshots resume.

### `codex/09_ledger_transition_flush.jsonl`

- lines 7, raw/cache 3
- exact records:
  1. anonymous row at `1785578402000`, `u15/c0/w0/o3/r0`, dedupe key `null`
  2. identified row at `1785578403000`, `u25/c0/w0/o5/r0`, key
     `["codex","codex-flush","resp-upgrade"]`
  3. ordinary snapshot at `1785578406000`, `u10/c0/w0/o1/r0`
- when the first identified response row arrives, pending anonymous rows are flushed first and folded
  into the cumulative baseline (`codexUsage.ts:267-282`).

### `codex/10_forked_from_copy_suppression.jsonl`

- lines 7, raw/cache 2
- first meta is child `child` with `forked_from_id:"parent"`; a copied parent meta follows but does not
  override the first session identity (`codexUsage.ts:229-244`)
- copied parent-history usage at 1ms and 2ms is suppressed and establishes the child baseline. Genuine
  child usage begins after a 6 second gap.
- exact outputs:
  1. `1785560406000`, `u200/c0/w0/o20/r0`
  2. `1785560406100`, `u400/c0/w0/o40/r0`
- final state has `forkCopyAnchorMs: 1785560400002` and `suppressingForkCopies: false`.

### `codex/11_subagent_spawn_copy_suppression.jsonl`

- lines 5, raw/cache 1
- spawn parent is detected through `payload.source.subagent.thread_spawn.parent_thread_id`
  (`codexUsage.ts:183-192`)
- copied rows at 1ms and 2ms are suppressed. The next usage is exactly 1000ms after the anchor. Because
  the test is strict `< 1000` (`:194-203`), this ends suppression and is genuine usage.
- exact output at `1785560401002`: `u20/c0/w0/o2/r0`, unresolved `turn-spawn`.

### `codex/12_zero_context_and_compaction.jsonl`

- lines 6, raw/cache 2
- exact billed records: `u100/o20` at 2s and `u30/o5` at 4s, cache/reasoning zero
- the marker with zero input/output components is not a model request and emits nothing
  (`codexUsage.ts:341-346`); it clears `lastUsageSignature`
- zero cumulative rebasing deletes `sequenceStartSignature` (`:62-68`), so the following restart-like
  snapshot is a new billable sequence even if its usage signature looks repeated.

### `codex/13_malformed_shapes_and_recovery.jsonl`

- lines 10, raw/cache 3
- malformed timestamps exactly `[1785578403000, 1785578405000, 1785578406000]`
- exact billed records:
  1. `1785578402000`, `u100/c0/w0/o20/r0`
  2. `1785578404000`, `u10/c0/w0/o2/r0`
  3. `1785578409000`, `u20/c0/w0/o3/r0`
- malformed at 3s: paired `last` is not valid integer usage. A valid cumulative value still becomes the
  next baseline before the malformed return (`codexUsage.ts:331-339`).
- malformed at 5s: cumulative violates `cached + write <= input`, so invalid cumulative/usage pairing is rejected.
- malformed at 6s: `last.total_tokens != input + output` (`:356-359`).
- a malformed `token_usage_record` and malformed raw JSON emit nothing and do not increment
  `malformedRecords`; diagnostics are only the structured token-count paths.

### `codex/14_meta_context_tier_attribution.jsonl`

- lines 16, raw/cache 6
- first session meta uses fallback key `session_id`, so session id is `sess-meta-fallback`; second meta
  `evil-override` is ignored because first meta wins (`codexUsage.ts:229-244`)
- exact speed sequence at usage timestamps 2s-6s and 10s:
  `standard`, `fast`, `ultrafast`, `ultrafast`, `standard`, `standard`
- usage rows carry `u10/o1`, `u11/o2`, `u12/o3`, `u13/o4`, `u14/o5`, `u16/o7`; all cache/reasoning zero
- a settings row with no `thread_settings` object still sets `sawThreadSettings` but does not change
  speed, so the fourth row remains ultrafast
- unknown tier maps to standard
- a `turn_context` with empty model suppresses the usage at 8s; a later context without `turn_id` sets
  model `gpt-6-astra` but leaves `turnId` empty (`:246-257`), so the final record is emitted with no
  unresolved tier id.

### `codex/15_long_line_and_unterminated_tail.jsonl`

- bytes 8,500,816, physical lines 4, final byte not LF
- the third physical line is committed and over 8 MiB, forcing streaming projection; because only
  `type`, `timestamp`, and `payload.{type,info}` are selected, the huge top-level `padding` string is not retained
- raw/cache 1, tail 1
- committed record at `1785578402000`: `u75/c20/w5/o99/r10`, unresolved `turn-long`
- speculative tail record at `1785578403000`: `u26/c3/w1/o21/r2`, dedupe key `null`
- `resumeOffset` is 8,500,558 (after the committed long line newline), not the file size.

### `codex/16_realistic_session.jsonl`

- physical lines 239, bytes 54,011, deterministic realistic rollout
- raw/cache 45, tail 0, malformed `[]`
- one billed request for each of 45 turns
- exact full output is authoritative in `expected/codex/16_realistic_session.expected.json`
- important aggregate invariants:
  - first billed record at `1785578401700`: `u75/c21/w1/o6/r1`
  - last billed record at `1785578510900`: `u87/c35/w3/o16/r0`
  - every turn has a distinct context and exact cumulative progression
  - exact duplicate snapshots at turns divisible by 5 are suppressed
  - turns 10/20/30/40 use identified `token_usage_record` rows with dedupe keys containing their response ids;
    paired context snapshots are ignored while the ledger is active
  - zero-size context markers at turns 15/30/45 emit no records
  - speed rotates through standard/fast/ultrafast according to settings rows; first three usage records
    retain unresolved tier attribution, later rows do not
- suitable for sustained throughput/state-transition conformance.

## Manual trace 1: Claude advisor extraction (`claude/06_advisor_iterations.jsonl`)

Input essence: one assistant line with executor usage and `iterations` array:

- index 0: type `message`
- index 1: valid advisor `claude-fable-5-1`, input 54204, cache write 500, output 4229, 1h split 300
- index 2: advisor `<synthetic>`
- index 3: advisor without model
- index 4: valid advisor `claude-haiku-4-5`
- index 5: string

Trace:

1. `JSON.parse` succeeds and top-level type is `assistant` (`claudeUsage.ts:23-31`, `40-45`).
2. `message` and `usage` are objects, timestamp parses, model is non-synthetic (`:46-58`).
3. `message.id` + top-level `requestId` produce base key
   `msg_advisor_parent:req_advisor_parent` (`:60-63`).
4. Executor record is pushed first. Token channels come only from top-level usage. Speed is exact
   `"fast"`; cost `0.375` is finite numeric (`:67-84`).
5. The iteration loop starts (`:89-92`). Index 0 is not `advisor_message`; index 2 is synthetic; index 3
   has no model; index 5 is not an object (`:93-99`).
6. Index 1 is valid. It gets independent token channels, 1h split 300, cost `null`, inherited executor
   speed `fast`, and key `base:advisor:1` (`:100-116`). Index 4 similarly gets key `base:advisor:4`.
7. Return order is executor, advisor index 1, advisor index 4. No renumbering occurs.

Therefore raw/cache count is exactly 3. No scan-level merge occurs because the three keys differ.

## Manual trace 2: Codex interrupted-turn bridge (`codex/07_interrupted_turn_bridge.jsonl`)

State before line 1 is initial (`codexUsage.ts:163-178`).

1. Session meta sets `sessionId=codex-interrupted`, provider `openai`; turn context sets model
   `gpt-6-sol`, turn `turn-1`.
2. Snapshot at 1s: previous cumulative is null. `last=A=(100,20)` and `cumulative=A`. Because the
   equality shape means restart and the unseen prefix `cumulative-last=0` is valid, A bills. Baseline
   becomes A and is dated at 1s.
3. Anonymous request rows at 2s and 3s (`B=150/10`, `C=50/5`) have no response id. They emit nothing;
   they are pushed to `unreportedRequests` with the attribution current at read time (`:284-286`).
4. Settings priority changes speed to fast. A new turn context changes model to `gpt-6-astra`, turn
   `turn-2`, and clears request-ledger mode, but does not discard pending anonymous rows.
5. Anonymous row `D=30/5` at 5s is also queued with the new attribution.
6. Snapshot at 6s reports `last=D`, `cumulative=A+B+C+D`. It does not equal `previous + D`, so normal
   exact reconciliation fails. `unreportedRequests()` checks whether `cumulative-previous` exactly
   equals the sum of all pending rows (`:93-118`). It does.
7. The final pending row's usage minus `last` is zero, invalid/empty after validation, so it is filtered.
   Pending rows B and C are returned with their original `turn-1`/standard attribution; final D is
   returned with current `turn-2`/fast attribution.
8. Output order is B, C, D. The earlier ordinary A was already output at step 2, hence four total records.

This is why attribution must be captured when anonymous rows are first read, not when the snapshot
later reconciles them (`:78-88`).

## Manual trace 3: Codex stale replay versus rewind (`codex/06_stale_snapshot_replay_malformed.jsonl`)

1. At 2s, `last=A=100/20`, cumulative A. Baseline becomes A and `latestCumulativeAtMs=2000` relative to
   the fixture base.
2. At 3s, `last=B=30/8`, cumulative A+B. Exact delta reconciliation succeeds. Baseline becomes A+B and
   `latestCumulativeAtMs` advances to 3s.
3. At 2.5s an old inconsistent snapshot is re-emitted. Its cumulative is A, lower than the current
   baseline, but its timestamp is **older** than the baseline timestamp. This cannot be a real rewind.
4. Because it is neither restart-shaped nor exact-delta reconciled, and bridge rows do not exist, the
   replay predicate at `codexUsage.ts:391-402` fires: `timestampMs < latestCumulativeAtMs`.
5. The parser restores `previous` as the baseline, preserves pending rows, calls
   `noteMalformedRecord(state, timestampMs)`, and returns no records (`:399-405`).
6. At 4s, cumulative `(A+B)+D` and `last=D` reconcile exactly against the restored A+B baseline, so D is billed.

Final malformed timestamps are exactly `[1785578402500]`; final records are A, B, D only. This fixture
separates time-ordered rewind handling from simple “lower counters” logic.

## Manual trace 4: committed bytes versus unterminated tail (`claude/09_unterminated_tail.jsonl`)

1. Reader scans bytes for newline `0x0A` (`usageTranscriptReader.ts:462-478`).
2. The first line ends in LF. It is parsed against committed state and included in `records`.
   `resumeOffset` advances immediately after that LF.
3. The second JSON object has no LF. It is accumulated as a pending tail but never parsed into `records`.
4. After EOF, the state is encoded and decoded into a copy. `finish(tailState, tailRecords)` parses the
   tail only into `tailRecords` (`:482-487`).
5. The guard hash is calculated from bytes before `resumeOffset`, not EOF (`:489-495`).
6. Consequently the next scan can resume at the end of line 1, reread the mutable tail, and commit it
   only after a newline arrives. Claude is stateless, but the same rule is crucial for Codex state.

## Reader-level invariants applying to every fixture

- Lines are split only on byte `0x0A`; a trailing `0x0D` is stripped before UTF-8 conversion
  (`usageTranscriptReader.ts:54`, `59`, `407-413`).
- ASCII usage markers are matched on raw bytes before decoding. A line without a marker is never JSON-parsed
  by the usage parser (`usageTranscriptReader.ts:334-338`, `415-418`). Claude marker: `"usage"`; Codex markers:
  token count/record, turn context, settings, session meta (`claudeUsage.ts:130`, `codexUsage.ts:510-517`).
- Lines up to 8 MiB are buffered and parsed as whole JSON. Once a line crosses the threshold, a streaming
  JSON reader projects only `selectFields` and then invokes `parseProjected` (`usageTranscriptReader.ts:428-460`).
- A trailing partial line is always speculative, even if it is valid JSON.
- Resume requires same device/inode `fileId`, positive offset, decodable state, and matching FNV guard.
  Compressed `.jsonl.zst` files are always fully reparsed and cache no resumable offset (`:292-309`,
  `317-323`, `390-405`, `489-505`).
- `dedupeWithinFile` merges only committed records and only equal non-null dedupe keys
  (`usageScanCache.ts:424-440`). `mergeUsageCopies` takes per-channel maxima, max/non-null cost, max
  modelCalls, and otherwise keeps the first copy identity (`usageAggregation.ts:329-371`).
