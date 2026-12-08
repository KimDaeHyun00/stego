# Transcript usage parser semantics for Rust reimplementation

This document specifies the behavior frozen by the conformance corpus. It is intentionally written as
a precise independent specification rather than a port of TypeScript control flow. Source citations refer
to the oracle snapshot listed in `EXPECTED.md`.

The corpus covers JSONL transcript usage parsing for **Claude**, **Codex**, **Grok**, **Pi**, and
**Muse**, plus the byte-scanning, long-line projection, committed-tail, resume-position,
malformed-diagnostic, and in-file dedupe behavior surrounding them. Antigravity is documented only to
explain why it is out of scope.

---

## 1. Conformance boundary

### 1.1 Primary oracle function

For each fixture, behavior is defined by:

```text
readTranscriptRecords(path, format, resumeFrom = undefined, streamingThresholdBytes = 8 MiB)
```

The return value is either `null` on file/open/read failure or a result with:

- `records`
- `tailRecords`
- `malformedRecords`
- `position { fileId, resumeOffset, guardLength, guardHash, state }`
- `resumed`

See `apps/server/src/usage/usageTranscriptReader.ts:41-49` and `:366-515`.

Golden files omit `position.fileId` because inode/device values are host-specific. A portable Rust harness
should either omit it in the same way or compare it only within a host-specific integration test.

### 1.2 Comparison unit

`records` are raw parser outputs for newline-terminated lines. They are **not deduplicated**.
`scanCacheCommittedRecords` in the golden files additionally applies the production in-file dedupe pass.
A Rust implementation should expose both levels so both behaviors are testable.

### 1.3 Numbers

The TypeScript implementation uses JavaScript numbers (IEEE-754 binary64) for timestamps, token counts,
costs, offsets, and hashes exposed as numbers.

- JSON parsing uses JavaScript `JSON.parse` number semantics.
- Token-count arithmetic is ordinary binary64 arithmetic.
- Codex usage validation requires integer-valued numbers, but does not do a bespoke decimal/integer type
  conversion.
- Claude token coercion truncates positive finite numbers toward zero.
- JSON cannot represent NaN or infinities in well-formed input, although nonstandard JavaScript values can
  occur only if the parser is invoked directly rather than through JSON parsing.

For realistic transcript values, `u64`/`i64` are sufficient internally, but exact edge conformance for huge
fractional Claude token values is binary64 truncation, not arbitrary-precision decimal truncation.

### 1.4 Timestamps

`parseTimestampMs` accepts only strings and uses JavaScript `Date.parse`; NaN maps to `null`
(`packages/provider-core/src/server/usage.ts:53-57`).

This is broader than RFC 3339. JavaScript accepts implementation-compatible legacy date forms and a few
ISO-like variants. The fixtures use standard ISO-8601/RFC-3339 forms only. For full semantic compatibility,
a Rust port needs a JavaScript-compatible date parser or must consciously restrict input. This is one of the
largest hidden portability hazards.

---

## 2. Shared `UsageRecord` output shape

Defined at `packages/provider-core/src/server/usage.ts:14-29`.

Required fields:

- `provider`: provider string
- `timestampMs`: number
- `model`: string
- `sessionId`: string
- `totals`: object with exactly:
  - `uncachedInputTokens`
  - `cachedInputTokens`
  - `cacheCreationTokens`
  - `outputTokens`
  - `reasoningTokens`
- `reportedCostUsd`: number or null
- `speed`: `"standard" | "fast" | "ultrafast"`
- `dedupeKey`: string or null

Optional fields:

- `rateModel` (Pi assistant and top-level usage rows)
- `cacheCreation1hTokens`
- `modelCalls` (Grok rows when the oracle emits a count greater than one)
- `unresolvedServiceTierTurnId` (Codex only)

In serialized golden JSON, optional fields are absent when not produced.

`reasoningTokens` is a subset of `outputTokens` and must never be added as an independent sixth channel
(`usage.ts:39-47`).

---

## 3. Byte scanner and transcript reader semantics

### 3.1 File discovery

`listTranscriptFiles(root, sinceMs, options?)` (`usageTranscriptReader.ts:82-150`):

- recursively walks directories;
- includes regular files whose names end in `.jsonl` or `.jsonl.zst`;
- if `options.fileName` is present, requires that exact file name instead;
- filters by `stats.mtimeMs >= sinceMs`;
- ignores non-regular files such as FIFOs/devices;
- returns candidates in first-seen `readdir` traversal order even though sibling directories and stats are
  concurrent internally;
- unreadable directories increment `failedPaths`; missing files during stat do not.

File discovery is not directly exercised by the single-file corpus, but ordering matters to cross-file
first-seen deduplication in production.

### 3.2 Line splitting

The scanner operates on bytes (`usageTranscriptReader.ts:462-480`):

1. Lines are split only on byte `0x0A` (LF).
2. The LF byte is not part of the line.
3. If the final byte before LF is `0x0D` (CR), exactly that one CR is stripped before UTF-8 decoding
   (`:407-413`).
4. A line may span any number of 256 KiB read chunks.
5. `resumeOffset` is the byte offset immediately after each consumed LF. It is updated only for
   newline-terminated lines.
6. Bytes after the final LF are the unterminated tail, even if they form valid JSON.

Physical empty lines are length-zero lines. Whitespace-only lines are ordinary short lines. Neither is
special at the scanner layer.

### 3.3 UTF-8 decoding

Short lines are converted with Node's lossy `Buffer.toString("utf8")`. Streaming lines use Node's
`StringDecoder`, also lossy. Invalid UTF-8 therefore becomes U+FFFD replacement characters rather than a
file-level error. The corpus validator requires valid UTF-8 fixtures, but the production parser does not
reject invalid UTF-8. A byte-exact Rust port should use lossy UTF-8 conversion, not fail the file.

### 3.4 ASCII byte prefilter

Before decoding/parsing a short line, the line bytes must contain at least one format-specific ASCII marker
(`usageTranscriptReader.ts:334-338`, `415-418`). Matching is raw byte substring matching.

Because UTF-8 continuation bytes never equal ASCII bytes, valid UTF-8 cannot create a false ASCII match in
the middle of a multibyte scalar. False positives can still occur when marker text appears inside ordinary
strings or noise; false positives are harmless because JSON/shape validation follows.

Claude markers:

- the six-character JSON string token `"usage"` including quote characters (`claudeUsage.ts:130`)

Codex markers (`codexUsage.ts:510-517`):

- `"token_count"`
- `"token_usage_record"`
- `"turn_context"`
- `"thread_settings_applied"`
- `"session_meta"`

Markers are a required semantic optimization: a short line without a marker is never passed to JSON parsing.
Consequently malformed/noise lines containing no marker are invisible even if they would parse as JSON.

### 3.5 Small-line versus streaming projection

Default threshold: `8 * 1024 * 1024` bytes (`usageTranscriptReader.ts:51-53`).

For each individual line:

- If accumulated line bytes are `<= threshold`, the line remains buffered. On line completion it is decoded
  as a whole string and passed through the marker gate + `format.parseLine`.
- If adding bytes makes accumulated line bytes exceed the threshold, all pending bytes and the rest of the
  line are fed to a streaming JSON tokenizer. At line completion, `format.parseProjected` receives the
  projected object (`:428-460`).

The transition is byte-count based and independent of JSON string length after UTF-8 decoding.

Important edge difference: the raw-byte marker gate is applied in the small-line path. In the streaming
finish path, `parseProjected` is called directly once streaming has begun. Therefore a >8 MiB line with
selected usage-looking fields but no ASCII marker can theoretically be parsed even though the same line
would be rejected when small. Real format inputs are expected to contain markers; the corpus does not rely
on this divergence, but an exact reimplementation should be aware of it.

### 3.6 Projection semantics

`createTranscriptJsonReader` (`apps/server/src/project/AgentSessionJson.ts:49-235`) incrementally parses one
JSON value and assembles only paths accepted by the format's `selectFields` tree.

General behavior:

- object keys are tracked as strings;
- array indexes are tracked numerically;
- once a subtree is selected with `true`, all descendants are retained;
- if selection is a nested object, only named child keys present in that object descend further;
- numeric array indexes do not match named child keys, so intermediate selection trees must be designed
  accordingly;
- usage subtrees in both formats select `usage: true`, so arrays/objects below usage are fully retained;
- malformed or incomplete JSON yields `undefined`, which format parsers ignore;
- maximum depth is `Infinity` in this usage reader (`usageTranscriptReader.ts:437`);
- duplicate JSON keys are intended to behave like `JSON.parse` (last value wins); fixtures do not depend on
  duplicate keys.

Claude projection tree (`claudeUsage.ts:121-129`):

```text
type
timestamp
requestId
sessionId
costUSD
message:
  id
  model
  usage = entire subtree
```

Notably `message.content` is not retained.

Codex projection tree (`codexUsage.ts:491-509`):

```text
type
timestamp
payload:
  type
  id
  session_id
  model_provider
  turn_id
  response_id
  model
  thread_settings:
    service_tier
  forked_from_id
  source:
    subagent:
      thread_spawn:
        parent_thread_id
  info:
    last_token_usage = entire subtree
    total_token_usage = entire subtree
  usage = entire subtree
```

### 3.7 Committed state and speculative tail

At EOF (`usageTranscriptReader.ts:482-487`):

1. The state mutated by committed lines is encoded.
2. That encoded state is decoded into a separate tail-state copy.
3. The remaining unterminated bytes are finished/parsed only against the tail-state copy.
4. Records produced go to `tailRecords`, not `records`.
5. Mutations caused by the tail do not affect `position.state`.
6. Malformed diagnostics are read from the tail-state copy, so `malformedRecords` can include tentative
   tail diagnostics even though committed state does not include them.

Claude is stateless, but the same structural separation applies. Codex correctness depends on it.

A zero-length tail produces no record. A whitespace tail can be passed to JSON parsing and produces no
record. A valid JSON tail still produces speculative `tailRecords`.

### 3.8 Resume positions and guards

At the end of a scan (`usageTranscriptReader.ts:489-505`):

- uncompressed `resumeOffset` is the committed-byte offset;
- compressed `.jsonl.zst` always has `resumeOffset = 0`;
- `guardLength = min(64, resumeOffset)` for uncompressed files, 0 for compressed files;
- the guard window is the last `guardLength` bytes immediately before `resumeOffset`;
- `guardHash` is unsigned FNV-1a 32-bit over those bytes.

FNV-1a 32 exact algorithm (`usageTranscriptReader.ts:73-80`):

```text
hash = 0x811c9dc5
for each byte:
  hash = hash XOR byte
  hash = (hash * 0x01000193) modulo 2^32
return hash as unsigned 32-bit
```

JavaScript implements multiplication with `Math.imul`, then unsigned-shifts the final value.

Resume is accepted only when all conditions hold (`:390-405`):

- file is not `.jsonl.zst`;
- a prior position exists;
- prior `fileId` exactly equals current `dev:ino`;
- prior `resumeOffset > 0`;
- for stateful formats, prior serialized state decodes successfully;
- guard length is in `1..=64`;
- exactly `guardLength` bytes can be read at `resumeOffset - guardLength`;
- their FNV hash equals `guardHash`.

On accepted resume:

- initial state is replaced by decoded prior state for stateful formats;
- byte scanning starts at `resumeOffset`;
- returned `resumed` is `true`;
- returned `records` are only newly parsed committed records; concatenating previously cached committed
  records is the caller's responsibility.

A compressed file is decompressed with zstd for a full parse, but compressed byte offsets cannot represent
decoded positions, so it never resumes (`:317-323`).

### 3.9 Error behavior

- Failure to open/read/stat/decode at the outer reader level returns `null` for the whole file
  (`usageTranscriptReader.ts:366-380`, `510-514`).
- Individual malformed JSON lines are not file errors.
- Provider parsers generally ignore malformed lines silently. Only Codex's structured inconsistent usage
  paths increment malformed diagnostics.

---

## 4. Shared scalar coercion primitives

### 4.1 `tokenCount`

`tokenCount(value)` (`usage.ts:49-51`):

- if `typeof value === "number"`, finite, and `value > 0`, return `trunc(value)`;
- otherwise return 0.

Consequences:

- positive fractions truncate;
- negative values, zero, strings, null, objects, arrays, booleans, NaN, infinities all become zero;
- `-0` is not `> 0`, hence zero;
- no negative token output exists in Claude records.

### 4.2 JavaScript object shape checks

“Object” in both parsers means a non-null JavaScript object. Arrays are objects for generic `typeof` checks
unless explicitly excluded. In practice:

- Claude only requires `message`/`usage` to be non-array-excluding objects; arrays technically satisfy
  `typeof x === "object"` there, though their named properties are absent and the record usually falls out;
- Codex `readCodexTokenUsage` explicitly rejects arrays (`codexUsage.ts:38-40`);
- JSON object properties are looked up by exact string names; prototype pollution/inherited properties are
  irrelevant for JSON.parse-created objects.

---

## 5. Claude parser semantics

Oracle: `apps/server/src/provider/Drivers/claudeUsage.ts:15-133`.

Claude parsing is stateless: every line is independent. `claudeUsageFormat` has no state codec and uses only
marker `"usage"`.

### 5.1 Acceptance gate

A parsed JSON value produces usage only when all of the following hold:

1. root is an object;
2. root `type` is exactly string `"assistant"`;
3. root `message` is an object;
4. `message.usage` is an object;
5. root `timestamp` is a string accepted by JavaScript `Date.parse`;
6. `message.model` is a non-empty string;
7. `message.model` is not exactly `"<synthetic>"`.

Any failure returns zero records. JSON parse failure also returns zero records.

No requirement exists for `message.role`, content shape, cwd, uuid, parent metadata, or nonzero tokens.

### 5.2 Executor record

The first/executor record has:

- `provider = "claude"`
- `timestampMs = Date.parse(root.timestamp)`
- `model = message.model`
- `sessionId = root.sessionId` if it is a string, else empty string
- totals:
  - `uncachedInputTokens = tokenCount(usage.input_tokens)`
  - `cachedInputTokens = tokenCount(usage.cache_read_input_tokens)`
  - `cacheCreationTokens = tokenCount(usage.cache_creation_input_tokens)`
  - `outputTokens = tokenCount(usage.output_tokens)`
  - `reasoningTokens = 0`
- optional `cacheCreation1hTokens` as described below
- `reportedCostUsd = root.costUSD` only if it is a finite number; otherwise null
- `speed = "fast"` iff `usage.speed` is exactly string `"fast"`; otherwise `"standard"`
- dedupe key as described below

Claude's `input_tokens` is emitted directly as **uncached** input. Unlike Codex, cached input is not
subtracted from it.

### 5.3 One-hour cache TTL split

If `usage.cache_creation` is an object, read
`cache_creation.ephemeral_1h_input_tokens` through `tokenCount`. Include optional
`cacheCreation1hTokens` only when the result is greater than zero (`claudeUsage.ts:33-38`).

The total `cacheCreationTokens` remains the full `cache_creation_input_tokens` value; the 1h field is a
breakdown, not an addition.

### 5.4 Dedupe key

- `messageId = message.id` if string, else null
- `requestId = root.requestId` if string, else null
- if both null: `dedupeKey = null`
- otherwise `dedupeKey = messageId-or-empty + ":" + requestId-or-empty`

Thus:

- only message id → `"msgid:"`
- only request id → `":reqid"`
- both → `"msgid:reqid"`

### 5.5 Advisor iteration records

If `usage.iterations` is an array, inspect every element with its original zero-based index
(`claudeUsage.ts:86-116`).

An element emits an additional record iff:

1. element is an object;
2. `element.type === "advisor_message"`;
3. `element.model` is a non-empty string;
4. model is not `<synthetic>`.

For each valid advisor:

- `timestampMs` and `sessionId` are copied from executor;
- model is advisor model;
- token channels come from fields directly on the advisor object, using `tokenCount`;
- `reasoningTokens = 0`;
- cache 1h split is read from the advisor object in the same way as executor;
- `reportedCostUsd = null` always;
- `speed` is inherited from executor;
- dedupe key is executor key plus `":advisor:<originalIndex>"`; if executor key is null, advisor key is null.

Output order is executor first, then valid advisors in ascending original array order. Missing/skipped
elements do not renumber later indexes.

### 5.6 Claude non-goals / silent ignoring

- malformed JSON and non-matching shapes are silent; there is no malformed count;
- assistant records with all-zero token totals are still emitted;
- synthetic executor lines suppress the entire line including any nested advisor iterations because no
  executor context is created;
- content blocks repeated for one message are independent raw records; dedupe/merge is downstream, not in
  `parseClaudeLine`.

---

## 6. In-file and cross-scan dedupe semantics

### 6.1 `dedupeWithinFile`

`dedupeWithinFile` (`apps/server/src/usage/usageScanCache.ts:424-440`) processes committed records in order:

- records with null key are always kept as separate entries;
- first occurrence of a non-null key is kept;
- later records with the same key are merged into that first slot;
- output order is first-key occurrence order plus unkeyed records in their original relative positions.

It is intended only for newline-terminated committed records. Mutable tail records are merged later per scan,
not cached in this representation.

### 6.2 `mergeUsageCopies`

For non-Grok providers including Claude/Codex (`usageAggregation.ts:329-371`):

- keep the first copy's identity fields: timestamp, model, session, speed, provider, key and optional
  unresolved fields unless overwritten only in the fixed ways below;
- each token channel is the componentwise maximum;
- `cacheCreation1hTokens` is maximum, omitted if max is zero/absent;
- `modelCalls` is maximum, omitted unless greater than 1;
- cost merge:
  - if either side is null, use the non-null side if any;
  - if both numeric, use maximum;
- no summing occurs.

The scan-wide `UsageAggregator` applies the same keyed-copy logic across files and counts keyed records once
in `finish()` (`usageAggregation.ts:409-468`). A keyed copy outside the time window can still claim the key,
affecting later copies. This is outside single-file golden outputs but important when porting the scan
pipeline.

---

## 7. Codex usage object validation

Oracle: `apps/server/src/provider/Drivers/codexUsage.ts:18-55`.

A Codex usage object has six canonical numeric fields:

```text
input_tokens
cached_input_tokens
cache_write_input_tokens
output_tokens
reasoning_output_tokens
total_tokens
```

Validation/construction:

1. input must be a number; output must be a number. They are required.
2. cached/write/reasoning default to 0 only when the property is `undefined`.
3. total defaults to `input + output` only when the property is `undefined`.
4. Explicit null does **not** mean undefined; null fails validation.
5. All six final values must be non-negative integer numbers.
6. Invariants:
   - `cached + cache_write <= input`
   - `reasoning <= output`
   - `total >= input + output`
7. Extra fields are ignored. The canonical object contains only the six fields in the fixed order above.

Fractional values are invalid in Codex, unlike Claude's truncating tokenCount.

`total_tokens` is allowed to be greater than input+output at this stage. Stricter equality for the reported
`last` object applies only in `token_count` handling, not in `token_usage_record`.

`advanceCodexUsage(previous,last)` adds all six channels componentwise and revalidates the result
(`codexUsage.ts:70-74`). Null previous means zero baseline.

---

## 8. Codex scan state

Exact initial state (`codexUsage.ts:136-178`):

```text
model: ""
speed: "standard"
sessionId: ""
lastUsageSignature: null
lastCumulativeUsage: null
sequenceStartSignature: absent
latestCumulativeAtMs: absent
unreportedRequests: absent
requestLedgerActive: absent
malformedRecords: 0
malformedRecordTimestamps: absent
sawSessionMeta: false
modelProvider: ""
turnId: ""
sawThreadSettings: false
suppressingForkCopies: false
forkCopyAnchorMs: 0
```

All subsequent parsing is a mutation of this state. The serialized state in golden files is the exact
canonical state at the committed newline boundary.

Attribution snapshot for a request (`codexUsage.ts:78-88`, `436-444`):

- `timestampMs`
- `model`
- `turnId`
- `speed`
- `sawThreadSettings`

Anonymous request-ledger rows capture this attribution when read. That is necessary because later
turn/settings changes must not rewrite the price tier or model of an already-observed request.

### 8.1 Baseline dating and rebasing

`dateCodexBaseline` sets `latestCumulativeAtMs` to the maximum of its existing value and the current
timestamp (`codexUsage.ts:57-60`). It never moves backward.

`rebaseCodexUsage` (`:62-68`):

1. sets `lastCumulativeUsage` to the new cumulative object;
2. dates the baseline;
3. deletes all pending unreported requests;
4. if cumulative input+output is zero, deletes `sequenceStartSignature`.

Rebase often happens before later validation. This is deliberate: a malformed paired request does not
necessarily prevent a structurally valid cumulative snapshot from becoming the next baseline.

### 8.2 Metadata event order

After JSON parse, root and `payload` must be objects. Payload `type` is read once but top-level type also
matters (`codexUsage.ts:220-228`).

#### `session_meta` (top-level type)

Handled before all others (`:229-244`):

- only the first session meta in a file has any effect;
- `sawSessionMeta` becomes true even if the payload lacks ids;
- id is `payload.id` if present, otherwise `payload.session_id`; only strings are used;
- `model_provider` is copied if string;
- if timestamp is valid and the meta is fork/spawn-shaped, fork-copy suppression starts with anchor equal
  to meta timestamp.

Fork/spawn shape means either:

- payload `forked_from_id` is a string; or
- payload `source.subagent.thread_spawn.parent_thread_id` is a string (`:183-192`).

Later session metas are completely ignored. This prevents copied parent metas in forked files from
misidentifying the child session.

#### `turn_context` (top-level type)

Handled at `:246-257`:

- always sets `requestLedgerActive = false`;
- if payload `model` is a string, replaces `state.model` even if empty;
- sets `turnId` to payload `turn_id` only when all are true:
  - `turn_id` is a string;
  - `model` is a string;
  - model length > 0;
- otherwise sets `turnId` to empty string.

Thus a context without a model or with an empty model clears turn attribution. A context without `turn_id`
also clears it.

#### `thread_settings_applied` (payload type)

Handled at `:289-296`, independent of root type once prior branches do not match:

- always sets `sawThreadSettings = true`;
- if `thread_settings` is an object, maps its `service_tier`;
- missing/non-object settings leave current speed unchanged.

Speed mapping (`:484-489`):

- `"priority"` or `"fast"` → fast
- `"ultrafast"` → ultrafast
- everything else, including missing/null/`"default"`/`"standard"`/unknown → standard

#### other payloads

Any payload type other than `token_count` after the above branches is ignored.

---

## 9. Fork-copy suppression

`isForkCopy` (`codexUsage.ts:194-204`) applies only after fork/spawn session meta.

Let `gap = timestampMs - forkCopyAnchorMs`:

- if `gap < 1000` numerically, the line is considered copied:
  - anchor is replaced by this timestamp;
  - usage emits no record;
- otherwise:
  - suppression turns off permanently;
  - `lastUsageSignature` is reset to null;
  - the current line is processed normally.

Important exact details:

- comparison is strict `<`, so exactly 1000 ms ends suppression;
- no absolute value is used. Older timestamps produce negative gaps and are therefore treated as copied;
- the anchor can move backward when copied history is out of order;
- once suppression ends it never reactivates for that file/state.

Copied `token_count` rows still mutate baseline (`:313-323`):

- if valid cumulative exists, baseline rebases to it;
- else if cumulative is absent and valid `last` has a new signature, baseline advances by `last`;
- `lastUsageSignature` is set to the copied row signature (or null for invalid last);
- no usage record or malformed diagnostic is emitted.

Copied `token_usage_record` rows are dropped before ledger/response handling and do not advance cumulative
baseline by themselves.

---

## 10. Codex `token_usage_record` rows

Handled for top-level type `token_usage_record` (`codexUsage.ts:259-287`).

Initial acceptance requires:

- valid timestamp;
- valid usage object;
- current model length > 0.

Then fork-copy suppression may drop it.

### 10.1 Identified rows

If payload `response_id` is a non-empty string:

1. pending anonymous rows are read in order;
2. request-ledger mode becomes active;
3. every pending row is folded into cumulative baseline with `advance`;
4. current identified usage is also folded into baseline;
5. baseline is dated at the current timestamp;
6. pending queue is deleted;
7. output is pending rows first, then current row.

Pending rows retain their original attribution and have dedupe key null. The current identified row has
dedupe key exactly:

```text
JSON.stringify(["codex", state.sessionId, response_id])
```

That means a compact JSON array string, for example `["codex","sess","resp"]`.

### 10.2 Anonymous rows

If no non-empty response id:

- request-ledger mode becomes inactive;
- the usage plus current attribution is appended to `unreportedRequests`;
- no record is emitted immediately.

These rows are billed only when either:

- a later identified row flushes them (section 10.1); or
- a later cumulative `token_count` exactly explains their sum (section 12.4).

### 10.3 Ledger mode and context snapshots

While `requestLedgerActive` is true, `token_count` snapshots are not trusted for billing. If they carry a
valid cumulative object it rebases baseline, then the row returns no records (`codexUsage.ts:325-329`).
Malformed token-count shapes in ledger mode do not create malformed diagnostics.

A later `turn_context` clears ledger mode, after which ordinary token-count logic resumes.

---

## 11. Codex `token_count` acceptance and pre-processing

For payload type `token_count` (`codexUsage.ts:298-323`):

1. payload `info` must be an object;
2. root timestamp must parse;
3. current model must be non-empty;
4. `last = read(info.last_token_usage)`;
5. raw cumulative is `info.total_token_usage`;
6. cumulative counts as present only when raw value is neither undefined nor null;
7. if present, it must independently validate.

Rows before any model context are silently ignored, even if malformed.

Fork suppression is applied before ledger/ordinary logic and can mutate baseline as described above.

Request-ledger active rows are then ignored as described above.

For ordinary rows:

- `previous` baseline, `latestCumulativeAtMs`, and pending queue are captured;
- if cumulative is valid, baseline is immediately rebased and pending queue deleted;
- if `last` is invalid, malformed count increments and no record is emitted;
- if cumulative was present but invalid, malformed count increments and no record is emitted.

Thus a valid cumulative can survive as the new baseline even when the paired request is malformed.

---

## 12. Ordinary `token_count` decision pipeline

The following exact order matters (`codexUsage.ts:331-427`).

### 12.1 Zero-size context markers

If `last.input_tokens + last.output_tokens === 0`:

- `lastUsageSignature = null`;
- no record and no malformed increment;
- return.

This covers `fill_to_context_window` and compaction/context-size markers. Note that a valid cumulative has
already been applied as baseline before this check. A zero cumulative also clears restart identity through
`rebaseCodexUsage`.

### 12.2 Unchanged cumulative shortcut

If cumulative is valid, previous baseline exists, and all six cumulative components equal previous:

- return no record.

This happens before `last.total == input+output` validation and before signature updates. A repeated
cumulative therefore emits nothing even if its paired `last` changed.

### 12.3 Strict `last` total equality

If `last.total_tokens !== last.input_tokens + last.output_tokens`:

- malformed count increments;
- no record.

This equality applies only to token-count `last`, not token-ledger usage or cumulative totals.

### 12.4 Legacy rows without cumulative

If cumulative is absent (or explicit null):

1. canonical signature of `last` is compared with `lastUsageSignature`; exact equality suppresses the row;
2. otherwise baseline advances componentwise by `last` and is dated;
3. if advanced usage fails validation, malformed increments and no record is emitted;
4. otherwise signature is stored and the row emits.

This mechanism supports old Codex versions with only per-request usage. Re-emitted cumulative snapshots
later can be recognized as stale because the baseline was advanced even without explicit cumulative data.

### 12.5 Restart signature

With valid cumulative, compute:

- `restarted`: every cumulative component equals `last`;
- `sequenceStart = JSON.stringify([timestampMs, last])`.

If both `restarted` and sequenceStart equals `state.sequenceStartSignature`:

- restore baseline to captured `previous` (undoing the already-applied rebase);
- if baseline age was absent, keep it absent;
- return no record and no malformed increment.

This suppresses an exact re-emission of the first restart event. It does not suppress a later different
timestamp or usage with the same restart shape.

If restarted and not a replay, `sequenceStartSignature` is updated after reconciliation logic.

### 12.6 Rewind detection

- `lowered`: previous exists and at least one cumulative component is lower than previous.
- `rewound`: lowered, baseline age exists, and current timestamp is strictly newer than baseline age.

An older or same-time lowered counter is not automatically a rewind. Zeroed counters have special replay
exclusions below.

### 12.7 Reconciliation

If previous baseline is absent or this is a real rewind:

- reconciliation requires `cumulative - last` (componentwise) to itself validate as a usage object.

Otherwise:

- reconciliation requires `cumulative - previous == last` exactly in every one of the six components.

Rationale: for a continuation/fork/restart with inherited totals, the unseen prefix is not billable, but it
must be a plausible nonnegative/invariant-preserving usage object. For normal continuity, the delta must be
exactly the reported latest request.

### 12.8 Exact or restart-shaped success

If restarted or reconciled:

- no bridge search is needed;
- pending rows are not separately emitted;
- if restarted, sequenceStartSignature is stored;
- `lastUsageSignature` is stored;
- current `last` emits as a record.

A valid real rewind bills only `last`; the rewound cumulative becomes the new baseline. If pending anonymous
rows were discarded by this rebase, `discardedRequests` computes how many did not correspond exactly to
`last`, and that many malformed timestamps are recorded (`codexUsage.ts:120-130`, `407-409`). Zero is a
no-op.

### 12.9 Bridged interrupted-turn success

If neither restarted nor exactly reconciled, try `unreportedRequests(previous,cumulative,last,pending)`
(`codexUsage.ts:90-118`).

Bridge succeeds only when:

- previous baseline exists;
- pending queue exists;
- for every one of six channels, `cumulative - previous` equals the sum of pending usages exactly;
- final pending usage minus current `last` validates as usage.

If successful, construct adjusted pending rows:

- all pending rows except final unchanged;
- final pending usage is reduced by `last`;
- rows whose adjusted input+output is zero are removed.

Then output consists of those adjusted rows, in original order, followed by the current `last` row.

This exactly bills requests observed during an interrupted turn without double-counting the final request
reported as `last`.

### 12.10 Rejected snapshots: replay versus newer malformed rebase

If bridge fails:

Compute `replayed` when baseline age exists and either:

- current timestamp is older than baseline age; or
- timestamp equals baseline age, cumulative is lowered, and cumulative input+output > 0.

If replayed:

- restore previous cumulative baseline;
- restore pending queue;
- increment malformed count by one;
- emit nothing.

If not replayed:

- keep the already-applied rebase to the new cumulative;
- increment malformed count by one;
- emit nothing.

This asymmetry is crucial. A stale inconsistent snapshot must not drag the baseline backward, but a newer
inconsistent cumulative still becomes the best available baseline to avoid re-billing overlapping history.

### 12.11 Final emission

On success:

- store canonical `lastUsageSignature`;
- emit bridged rows first if any;
- emit current `last` row with current attribution.

Rows are never sorted globally; output order follows line order and the explicit bridged-row ordering.

---

## 13. Codex record mapping and unresolved service tier

`codexRequestRecord` (`codexUsage.ts:446-481`) maps canonical usage as:

```text
uncachedInputTokens = input_tokens - cached_input_tokens - cache_write_input_tokens
cachedInputTokens = cached_input_tokens
cacheCreationTokens = cache_write_input_tokens
outputTokens = output_tokens
reasoningTokens = reasoning_output_tokens
```

Because validation guarantees `cached+write<=input`, uncached cannot be negative.

Other fields:

- provider `"codex"`
- timestamp/model/turn/speed from attribution
- session id from current state at emission
- cost null
- dedupe key null unless overridden by identified response handling
- unresolved service tier turn id only when all hold:
  - attribution `sawThreadSettings` is false;
  - current state provider is exactly `"openai"`;
  - current session id non-empty;
  - attribution turn id non-empty.

The presence of this field means a later history database resolver may upgrade speed. It is not itself a
speed value.

---

## 14. Malformed diagnostics

Codex malformed diagnostics are timestamps, not record objects:

- `malformedRecords` is a count in state;
- `malformedRecordTimestamps` is an array containing one timestamp per counted malformed row;
- `readMalformedRecords` returns the array or empty (`codexUsage.ts:520-522`).

Increment sites:

1. invalid/missing token-count `last`, or invalid explicitly-present cumulative (`:336-339`);
2. token-count `last.total != input+output` (`:356-359`);
3. legacy baseline advance fails validation (`:414-418`);
4. bridge failure (`:399-405`);
5. valid rewind discarding unmatched pending anonymous rows, count possibly greater than one (`:407-409`)
   through `noteMalformedRecord` (`:430-434`).

Not counted:

- raw JSON parse failures;
- malformed `token_usage_record` rows;
- token_count rows before model/timestamp are available;
- ignored duplicate/zero rows;
- malformed snapshots while request-ledger mode is active;
- Claude malformed lines of any kind.

The reader returns diagnostics from the tail-state copy, so tail parsing can append tentative diagnostics
not present in committed `position.state`.

---

## 15. Output determinism and canonical signatures

Codex signatures use `JSON.stringify` of the canonical usage object constructed in fixed field insertion
order (`input`, `cached`, `cache_write`, `output`, `reasoning`, `total`). Input object key order therefore
does not affect signatures. There is no whitespace.

Restart signatures are `JSON.stringify([timestampMs, canonicalLast])`. JavaScript number formatting matters
if fractional millisecond timestamps occur. The corpus uses integral millisecond timestamps.

---

## 16. Scan-cache relevant behavior

The corpus does not attempt to freeze the whole scan-cache file format, but the following production
behavior affects interpretation of parser output:

- committed records are concatenated with cached prior records on resume, then passed through
  `dedupeWithinFile`;
- tail records are appended after that and are not persisted as committed records;
- scan-cache entries serialize parser state through the provider state schema;
- legacy cache versions may be dropped or made non-resumable when their state lacks information required
  by current semantics;
- `sharedSessionsAcrossFiles: true` for Codex (`codexUsage.ts:522-523`) because forked/moved rollouts can
  leave copies of one session in multiple files; cross-file dedupe is therefore enabled. Most ordinary
  token-count records still have null dedupe keys, so this flag mainly matters for identified response rows
  and any keyed copies.

---

## 17. Antigravity status

Antigravity is intentionally out of scope for these JSONL fixtures. Its reader is
`apps/server/src/provider/Drivers/antigravityUsageReader.ts`; it scans SQLite/database-backed protobuf-like
conversation data rather than provider transcript JSONL lines. It has its own protobuf field decoder,
model-id normalization, rate-model mapping, caching, and database traversal. A Rust port of JSONL transcript
usage parsing should not infer any semantics for Antigravity from this corpus.

---

## 18. Known portability hazards and ambiguous edges

These are semantic observations rather than fixture expectations:

1. **JavaScript `Date.parse` compatibility.** Full equivalence requires more than RFC 3339. The fixtures
   pin common ISO forms only.
2. **Lossy UTF-8.** Node replaces invalid sequences; a Rust implementation using strict UTF-8 will diverge
   on damaged transcripts.
3. **Streaming marker bypass.** Once a line crosses 8 MiB, projected parsing bypasses the byte-marker gate.
   This is observable in theory but not exercised by realistic normal inputs.
4. **JavaScript binary64 arithmetic.** Exact huge-number/fraction behavior differs from integer-only Rust
   types. Codex validation requires integer-valued numbers, while Claude truncates positive finite binary64.
5. **Duplicate JSON keys.** The streaming assembler intends last-value-wins `JSON.parse` behavior, but the
   corpus does not pin adversarial duplicates.
6. **Arrays as generic objects.** Some shape checks do not explicitly reject arrays. JSON arrays rarely have
   the required named fields, so this is mostly irrelevant, but exact duck typing is not a schema validation.
7. **Schema.Int exactness.** This spec treats it as integer-valued JavaScript numbers. Extremely large values
   beyond safe integer range are not fixture-covered.
8. **Session/provider mutation for bridged rows.** Pending rows preserve model/turn/speed/timestamp, but
   session/provider used for output and unresolved-tier logic are read from current state at emission time.
   In ordinary single-session files these do not change after first meta.
9. **Rewind/malformed baseline behavior is intentional.** Do not “simplify” it into rejecting all malformed
   cumulative snapshots; newer malformed snapshots can still rebase, while stale replayed snapshots cannot.
10. **Zero cumulative resets restart identity.** Compaction/zero markers can therefore make later snapshots
    billable in ways a naive cumulative-diff implementation would miss.

---

## 19. Minimum Rust conformance harness behavior

A conforming harness should, for every `.jsonl` fixture:

1. read exact bytes;
2. split/scan as specified at byte level;
3. run the relevant state machine;
4. produce committed `records`, speculative `tailRecords`, malformed timestamps, resume offset, guard
   length/hash, and serializable committed state;
5. apply in-file dedupe as a separate operation;
6. compare all of the above to the corresponding golden JSON after removing host-specific `fileId` from
   consideration.

The large realistic fixtures should additionally be used for allocation/throughput measurements, but speed
must not change output ordering or state transitions.

---

## 20. Grok, Pi, and Muse parser semantics

These sections freeze the provider-specific behavior added to the corpus after the original Claude/Codex
port. The shared scanner rules in section 3 still apply unchanged.

### 20.1 Grok

A Grok row is accepted only when the projected object passes the hand-written object checks and
`params.update.sessionUpdate === "turn_completed"`. Marker false positives inside strings therefore parse
but normally fail this gate.

Timestamp precedence is exactly:

1. finite numeric `params._meta.agentTimestampMs`, used unchanged; otherwise
2. finite numeric top-level `timestamp`, multiplied by 1000 when it is not greater than `1e12`.

Rows without either timestamp are dropped. Fractional millisecond values are legal output values.

Top-level usage totals use `tokenCount` truncation. `inputTokens` is inclusive of cache reads and cache
creation. `uncachedInputTokens` is `max(0, input - cachedRead - cacheCreation)`, while the cache buckets
remain unclamped. Reasoning is clamped to output. `costUsdTicks` must be finite to be read; conversion to
USD additionally requires a nonnegative value and divides by `10_000_000_000`. Negative ticks therefore
produce null USD but still count as a ticked per-model entry during cost distribution.

When `modelUsage` has valid entries, models enumerate in JavaScript object order. Array-index-like keys are
sorted numerically first; string keys then retain insertion order, and duplicate keys keep first position
with the final value. Zero-token model rows are dropped. Models with nonnegative or negative finite tick
values consume their own cost; only unticked valid models share remaining top-level cost in token-total
proportion, using the oracle's binary64 operation order. `modelCalls` is the entry count when positive;
otherwise the top-level count when there is exactly one model entry; otherwise one. It is serialized only
when final value is greater than one. If there is no usable `modelUsage`, zero-token rows are dropped and
nonzero rows use model `"grok"`.

`dedupeKey` is null without a nonempty `prompt_id`; otherwise it is
`sessionId:prompt_id:timestampMs:model`, with JavaScript number-to-string interpolation for the timestamp.
This includes the `1e20`/`1e21` and `1e-6`/`1e-7` fixed/scientific notation boundaries.

### 20.2 Pi

Pi is stateful. Committed parser state is exactly `{ "sessionId": string }` and changes only on valid
`{type:"session",id}` entries, which emit no row. Resume requires that schema shape; extra unknown object
keys are stripped by the Effect oracle and do not invalidate decode.

Accepted row-producing variants are assistant or toolResult `message` entries, top-level `usage` entries,
`compaction`, and `branch_summary`. Timestamp is the original string interpreted through JavaScript
`Date.parse`. `id` must be nonempty. Assistant/top-level usage entries require nonempty `provider` and
`model`; assistant rows prefer present nonempty `responseModel` over `model` as `rateModel`, and output
model is `provider + "/" + rateModel`. Tool/summary rows use `Tools/summaries` and omit `rateModel`.

The Pi Effect usage schema is structural rather than a permissive local shape check. `usage` itself may
not be an array or null. If `cost` is present it must be an object containing the required `total` key,
although the value of `total` is unknown-typed until positive finite-number cost extraction. Optional
string fields such as `responseModel` follow Effect optional-key behavior: absence is acceptable, but an
invalid present value (including an empty string for nonempty-string fields) rejects the whole variant.

Token channels are already disjoint in the oracle and are copied through `tokenCount`; only reasoning is
clamped to output. Reported cost is positive finite `usage.cost.total` only. A row is dropped only when all
five channels are zero and no positive cost exists; positive-cost zero-token rows are retained.

`dedupeKey` is `JSON.stringify(["pi", entry.id, entry.timestamp, model])`. The timestamp inside the key is
the original timestamp string, not `timestampMs`.

### 20.3 Muse

Muse accepts only exact runtime session envelopes: schema version 1, record type `"event"`, payload type
`"runtime.session"`, payload schema version 1 or 3, nonempty envelope id, safe nonnegative integer
`recorded_at` in microseconds, session stream kind/id, and `model_completed` or
`automated_review_completed` event kind. Model is either a nonempty string or an object with nonempty
`model_id`. Output timestamp is `trunc(recorded_at / 1000)` milliseconds.

Cached input is selected by nullish fallback in the exact order `cache_read_tokens ?? cached_input_tokens
?? cached_tokens`, then clamped to input. A non-null negative first value therefore wins and coerces to
zero; a null first value falls through. Cache creation is clamped to input minus the selected cached input;
uncached input is the remainder. Reasoning is clamped to output. Zero-token rows are dropped. Cost is never
reported and speed is standard. Session id is `stream.id`.

`dedupeKey` is `JSON.stringify(["muse", source_run_record_id ?? id])`; both candidates must be nonempty
strings when present.
