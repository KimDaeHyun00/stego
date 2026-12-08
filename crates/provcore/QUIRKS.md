# provcore quirks and byte-exactness notes (M5-S1)

Replication targets: `packages/effect-codex-app-server/src/protocol.ts` (framing,
routing, termination), client.ts schema validation drops, and
`apps/server/src/orchestration-v2/Adapters/ProviderTextDeltaCoalescer.ts`.

## Framing / decode

- LF scanning happens in byte space. UTF-8 is self-synchronizing and 0x0A never
  appears inside a multi-byte sequence, so byte-space LF splitting is equivalent to
  the TypeScript decode-then-split; per-line `String::from_utf8_lossy` is identical
  to streaming WHATWG decode for the same reason (verified by probes).
- Newline-terminated lines strip exactly one trailing `\r` after decode; the EOF
  trailing remainder is processed WITHOUT the strip. JSON whitespace tolerance means
  the difference is unobservable for valid frames but visible in passthrough bytes.
- The byte cap counts the DECODED line length (`Buffer.byteLength` of decoded
  fragments in production). Lossy replacement never shrinks byte count, so exceeding
  the cap in raw bytes guarantees termination and is used as an early abort; the
  exact decoded check runs at line completion. Both termination points are
  observably equivalent because a terminated line is never processed in either world.
- Whitespace-only line skipping uses JavaScript `trim()` semantics (WhiteSpace ∪
  LineTerminator), which unlike Unicode White_Space includes U+FEFF and excludes
  U+0085. Probed and replicated in `js_trim_empty`.

## JSON

- Custom parser: `serde_json` rejects inputs `JSON.parse` accepts — lone `\uXXXX`
  surrogate escapes and numbers overflowing binary64 to ±Infinity (`1e999`). Parse
  acceptance decides protocol termination, so acceptance must be exact.
- Numbers are binary64 with correct rounding; Rust's parser is bit-identical to V8
  (probe-verified, see `rounding_matches_v8` test).
- Duplicate keys: last wins, like JavaScript object construction.
- Frames containing any lone-surrogate string never take the hot path (Rust strings
  cannot represent lone surrogates); they pass through verbatim. Byte fidelity is
  preserved because passthrough splices the original line text, never a reserialization.

## Classification / validation

- Request/notification/response/unroutable classification replicates
  `isIncomingRequest`/`isIncomingNotification`/`isIncomingResponse` exactly,
  including: `{"method": <non-string>, "id": <valid>}` is a RESPONSE (response
  detection never inspects `method`); a method-bearing frame with `"id": null` is
  unroutable (the `in` check is key presence, not type).
- Response envelope validation: `error` when present must be an object with numeric
  `code` and string `message`; excess keys ignored (open structs, probe-verified).
- Hot validation is positive-match-only: any deviation (missing/wrong-typed keys,
  non-safe-integer index, non-object params, lone surrogates) falls through to raw
  passthrough. The daemon never drops a frame; drop authority stays in TypeScript.
- `summaryIndex`/`contentIndex` use `Number.isSafeInteger` semantics: `-0` and
  ±2^53−1 pass, 2^53 and fractions fail. Index is emitted as i64; `-0` collapses
  to `0`, matching production key derivation where `JSON.stringify(-0)` is `"0"`.

## Coalescing

- Keys never leave the accumulation map: the daemon is completion-agnostic
  (SPEC §5.4.5); memory is bounded by turn-shaped lifetimes.
- Empty deltas are complete no-ops (no key creation, no scheduling) — exact
  production `append` behavior.
- Insertion order is first-append order and never changes on re-append (JS Map
  semantics), which determines flush emission order within a stream.
- Cross-type emission ordering (text vs output, and across the three production
  per-stream coalescers) is timing-dependent in production and therefore NOT
  semantic; the daemon emits output increments before text increments within a
  batch as a deterministic fusion rule. The parity harness compares ordering only
  within each stream.
- `item/fileChange/outputDelta` is NOT hot-path coalesced in S1: production does
  not merge it into command output state (CodexAdapterV2 never routes it to the
  output hub), so there is nothing to merge. Passes through raw.

## Wire (daemon NDJSON)

- `provInBytes.bytes` is base64 (NDJSON cannot carry raw bytes; SPEC §10.1 decision).
- Raw passthrough events splice the original frame bytes verbatim into the batch
  JSON — never reserialized — so key order, whitespace, escapes and number
  formatting are byte-exact.
- `provEvents` is uncorrelated (no request id); `batchSeq` is per-session.
- `provInEof` ends the session: trailing remainder processed, increments drained,
  terminal event emitted — increments always precede the terminated event.
- Terminated sessions ignore all further input, exactly like the production
  protocol's post-termination behavior.

## Claude stream-json reduction (M6-S1)

- Claude framing is NOT the codex LF-only framing. The vendor SDK uses Node
  `readline`, whose line terminators are LF, CR, and CRLF. CR terminates a line
  immediately; one following LF is swallowed even when it arrives in the next
  chunk. Byte-space scanning is still exact because neither 0x0A nor 0x0D occurs
  inside a multi-byte UTF-8 sequence. Empty/whitespace-only lines are omitted
  because the SDK skips them before `JSON.parse`; this is semantic preservation,
  not frame passthrough preservation.
- Malformed JSON is passthrough, never termination. Claude has no codex-style
  128MiB message cap or unroutable termination semantics. `maxMessageBytes` is
  deliberately ignored for `claude-stream-json` sessions.
- Raw passthrough writes the original line body bytes verbatim and terminates the
  output line with LF. Terminator spelling is not preserved because it is not
  semantic after readline; the emitted line sequence is.
- Reduction is positive-match-only for root `stream_event` `content_block_delta`
  frames. `parent_tool_use_id` values other than absent/null, wrong index/payload
  types, unknown delta types, pre-existing `stego_provcore` marker fields, and
  unrepresentable surrogate templates all pass through raw.
- `input_json_delta` and `signature_delta` are dropped only after that positive
  match. Empty text/thinking deltas are also omitted because production
  `ProviderTextDeltaCoalescer.append` treats them as complete no-ops.
- Synthetic text/thinking frames use the first delta frame as the template and
  mutate only the payload plus the top-level `stego_provcore` marker. Unlike a
  JSON.stringify oracle, numeric overflow is serialized back as `1e999`/`-1e999`
  so `JSON.parse` in the SDK observes the same binary64 ±Infinity as the original
  wire. Finite numbers are round-trip numeric values, not lexeme preservation;
  synthetic frames are not byte-identical by design.
- A lone surrogate in a text/thinking payload flushes the safe prefix, passes the
  offending frame raw, and disables coalescing for that block until its stop/start
  boundary. A lone surrogate elsewhere in an otherwise hot frame only forces that
  one frame raw: the payload itself remains representable.
- `flush_tick` can return multiple capped wire batches in Claude mode. Returning
  only the first batch would be byte-stream loss; batching caps are a performance
  shaping mechanism, never a drop authority.

## Known fidelity gaps (documented, non-realistic-path)

- JS `String(number)` for numeric request ids in unroutable diagnostics is
  approximated; exponent-notation edge formatting can differ from V8. Diagnostics
  only — never affects acceptance or routing.
- Pathological nesting depth (~10k+) is accepted here but RangeErrors in V8.
- Empty output deltas merge away in the daemon while production emits empty-chunk
  events; downstream append-only state is identical (SPEC §5.6 open question,
  kill-switch criterion).

## Harness notes

- The TS oracle drives production protocol+client+coalescers. Handler registration
  ordering requires delaying input (~60ms) because the read fiber starts at make
  time. Validated payloads are fresh objects, so wire-line correlation is
  sequential per-method rather than object identity.
- `client.make` does not forward `maxIncomingMessageBytes`; small-cap parity is
  covered by provcore unit tests instead of the shadow harness.
- End-of-stream teardown in both worlds runs `flushTurn` for every active turn
  (adapter teardown semantics) so lifecycle segments close deterministically.

## Harness divergence resolutions (full-suite audit)

All four initial full-suite divergences were harness bugs, not implementation bugs;
the Rust core was correct in every case:

1. `fixture:thread_fork_native_prior_turn` — the fixture's `item/completed` frames
   are schema-stale (missing required `completedAtMs`), so production validation
   drops them and no completion ever fires in the oracle; the completed text there
   is accumulated deltas (which in this fixture legitimately differ from the
   authoritative `item.text` — finalText-override semantics). The mirror was driving
   completion logic off any passthrough frame WITHOUT replicating validation. Fixed:
   the mirror now validates `item/completed`/`turn/completed` params with the
   production schemas (`Schema.decodeUnknownExit` against
   `SERVER_NOTIFICATION_PARAMS`) before acting on them — exactly the drop authority
   the S3 TypeScript consumer will exercise. The daemon's raw passthrough of these
   frames was correct all along.
2. `adverse-invalid-delta-shapes` — oracle correlation bug: the original sequential
   per-method claim marked invalid frames as coalesced when a later valid frame of
   the same method fired its handler (handlers fire only for valid frames). Fixed:
   content-based correlation on the schema identity fields (turnId/itemId/delta).
3. Incidental find: production derives the turn id for `turn/completed` from the
   nested `turn.id` (CodexAdapterV2.ts:8159), not a top-level `turnId` — the oracle
   now mirrors that.

Mutation check record: removing the `threadId` requirement from hot-delta
validation (invalid frames wrongly coalesced) made `adverse-invalid-delta-shapes`
FAIL in both chunkings, as required. Reverted.
