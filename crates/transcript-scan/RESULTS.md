# transcript-scan results

## Conformance

- Corpus: `../transcript-corpus`, golden schema `t3-transcript-usage-conformance/v1`
- Result: **36/36 fixtures passed**
- Comparison: parsed JSON values, not object key order or whitespace
- Command:

```text
cargo test --test conformance -- --nocapture
```

The corpus covers Claude assistant/advisor/dedupe behavior and the stateful Codex token ledger,
cumulative snapshots, malformed timestamps, rewind/replay, fork suppression, compaction, tail rows,
resume guards, and scan-cache committed-record deduplication. It also covers Grok multi-model cost
splitting and JavaScript number interpolation, Pi session-state/tool-summary/cost/schema behavior, Muse
runtime-envelope/cache-fallback behavior, and unterminated speculative tails for all three newer
providers.

A compressed-input smoke check also compared one Claude fixture with a zstd-compressed copy. The
records, tail records, and encoded provider state matched; the compressed position was correctly
non-resumable (`resumeOffset=0`, `guardLength=0`, `guardHash=0`).

## Addendum: M4 Slice 1 parser/resume verification

Date: 2026-04-15. The conformance corpus grew from 30 Claude/Codex fixtures to **36/36** total fixtures
with Grok, Pi, and Muse. In addition to golden whole-file conformance:

- Rust deterministic append fuzz: **36 fixtures, 144 scenarios, 252 append steps, 185 resumed scans,
  67 guard/state fallbacks, zero mismatches** against whole-file scans.
- TypeScript-oracle append parity harness: **36 fixtures, 72 scenarios, 108 append steps, 83 resumed
  plus 25 fallback Rust scans, 144 whole-file comparisons, zero diffs**. Compared canonical committed
  records, scan-cache deduped records, tail records, malformed timestamps, positions, parser state, and
  resume/fallback behavior.
- Targeted checks cover FNV-1a operation order, accepted append resume, guard mismatch rewrite,
  truncation, invalid serialized Pi state, compressed `.jsonl.zst` non-resumability, and speculative
  unterminated tails.

Commands:

```text
cargo test --test append_fuzz -- --nocapture
cargo build -p transcript-scan --bin scan_oracle
node tests/append_fuzz_parity.mjs
```

The engine-level resume API is `scan_file_incremental(path, provider, position)`. Host file identity is
not part of the portable position; callers that cache positions must validate it before calling, matching
the TypeScript cache driver boundary.

## Benchmark corpus

`bench/generate_synthetic.py` creates deterministic provider-shaped JSONL sessions with realistic
noise rows, cache fields, advisor iterations, model/settings changes, cumulative Codex counters, and
multi-copy Claude rows:

| provider     |  files |               bytes per pass |
| ------------ | -----: | ---------------------------: |
| Claude       |     32 |                   54,313,567 |
| Codex        |     50 |                   53,569,258 |
| **combined** | **82** | **107,882,825 (102.89 MiB)** |

Each measured invocation scans five passes over one provider corpus. After one warm-up invocation,
three invocations were measured and the median internal scan wall time was used. Both sides counted
the same records and produced the same resume checksums:

- Claude: 151,465 records over five passes; checksum 271,567,835
- Codex: 125,090 records over five passes; checksum 267,846,290

The TypeScript benchmark imports and calls Stego's real `readTranscriptRecords` plus the real
`claudeUsageFormat`/`codexUsageFormat` directly. It does not use a reimplemented oracle.

## Measured results

Environment: Windows 11 10.0.26300, 24 logical CPUs, 31.8 GiB RAM, rustc 1.97.1, Node v22.23.2.
Peak RSS is the child process peak working set observed externally through `psutil`. Internal wall
time starts after runtime/module setup in both harnesses, so it measures scan work rather than
process startup or TypeScript import cost.

| provider | implementation  | threads | median wall |       throughput |  peak RSS |
| -------- | --------------- | ------: | ----------: | ---------------: | --------: |
| Claude   | TypeScript/Node |       1 |   1569.3 ms |      165.0 MiB/s | 188.7 MiB |
| Claude   | Rust            |       1 |    645.9 ms |      401.0 MiB/s |  13.5 MiB |
| Claude   | Rust            |       8 |    138.8 ms | **1865.9 MiB/s** |  26.3 MiB |
| Codex    | TypeScript/Node |       1 |   1227.0 ms |      208.2 MiB/s | 158.6 MiB |
| Codex    | Rust            |       1 |    735.2 ms |      347.4 MiB/s |  12.6 MiB |
| Codex    | Rust            |       8 |    110.5 ms | **2312.6 MiB/s** |  19.3 MiB |

### Speedups

| provider | Rust single-thread vs TS | Rust 8-file parallel vs TS |
| -------- | -----------------------: | -------------------------: |
| Claude   |                **2.43x** |                 **11.31x** |
| Codex    |                **1.67x** |                 **11.11x** |

The requested **at least 3x throughput improvement is achieved by the parallel scanner**: about
11x for both providers on this machine when scanning independent transcript files eight ways. The
single-threaded Rust scanner is also faster, but only 1.67x for Codex in this measured run; it should
not be represented as a universal single-thread 3x win.

Parallelism is across independent transcript files. Provider state within each file remains strictly
sequential, preserving the state machine and record order. This matches the production use case of
scanning many independent sessions.

### Memory

Even with eight concurrent file scans, peak RSS was much lower than the Node baseline:

- Claude: 26.3 MiB versus 188.7 MiB (**7.16x lower**)
- Codex: 19.3 MiB versus 158.6 MiB (**8.21x lower**)

Single-thread Rust peak RSS was 12.6–13.5 MiB. Node's number includes the runtime, module graph,
Effect/schema machinery, and scan allocations. These are process-level measurements, not isolated
allocator measurements.

Full raw measurements are in `bench/benchmark-results.json`.

## Why the Rust implementation is faster

1. A single Aho-Corasick pass finds all byte-level usage markers in the committed input.
2. Line boundaries are recovered locally around marker hits instead of feeding every line through a
   per-line marker test.
3. Plain files are memory-mapped read-only and scanned zero-copy.
4. The custom JSON projector validates ignored syntax but allocates only provider-selected fields.
5. Unescaped strings and keys are borrowed; escaped strings are decoded only when selected.
6. Provider records are produced directly without serde_json's owned `Value` tree in the hot path.
7. Independent files can be scanned concurrently without changing per-file ordering semantics.

## Reproduce

```text
python bench/generate_synthetic.py      # only if bench/data is absent or should be regenerated
python bench/run_benchmarks.py
```

Useful manual commands:

```text
cargo test --test conformance -- --nocapture
cargo run --release --bin transcript-scan -- <file.jsonl> --provider claude
cargo run --release --bin bench_scan -- bench/data/claude --provider claude 5 1
cargo run --release --bin bench_scan -- bench/data/claude --provider claude 5 8
node bench/bench_ts.mjs bench/data/claude --provider claude 5 ../../stego
```

## Interpretation caveats

- The benchmark uses synthetic data modeled after the fixtures, not a dump of private production
  transcripts.
- TS is sequential because the tested upstream API is a per-file async scanner; no extra Node worker
  orchestration was added to the baseline.
- Internal scan wall time excludes process startup for both implementations. External wall time is
  also present in the raw JSON but is not the primary comparison because TypeScript module loading is
  especially expensive.
- Numbers are Windows measurements on one machine and should be treated as directional, not as a
  cross-platform guarantee.

## Addendum: M1 end-to-end usage-scan measurements

Date: 2026-12-08. Commit context: `09a51baaa7` (M1 scan-cache pushdown merge).

The results above are raw scan-engine microbenchmarks: they isolate parsing and scanning throughput
and memory. After the M1 scan-cache pushdown shipped, `apps/server/scripts/bench-usage-scan.ts`
measured the production-shaped usage/transcript scanning path end to end. The comparison covers the
TypeScript reader baseline at production concurrency versus the wired daemon `scanBatch` path. The
daemon-side measurement includes transport, JSON processing, file-identity injection, and post-scan
dedupe or projection decoding. The synthetic provider-shaped corpus was about 52 MiB per provider
corpus; results are the median of three timed runs after warm-up on Windows with an i7-13700.

| provider | TypeScript baseline | scan-cache wired path | end-to-end speedup | result parity |
| -------- | ------------------: | --------------------: | -----------------: | ------------- |
| Claude   |            142.8 ms |               25.1 ms |          **5.68x** | byte-exact    |
| Codex    |            182.0 ms |               31.3 ms |          **5.82x** | byte-exact    |

Additional measurements and interpretation:

- Compact scan-cache rows reduced the wire payload by **82–90%** versus the previous full-object
  daemon response.
- The strict canonical-record comparison was byte-exact against the TypeScript results; the harness
  fails the run when that identity check mismatches.
- These end-to-end numbers are the headline for the usage/transcript scanning path. The earlier
  11.31x/11.11x parallel-scan speedups and 7.16x/8.21x lower peak RSS remain valid raw scan-engine
  microbenchmarks, but they measure a narrower part of the path.
