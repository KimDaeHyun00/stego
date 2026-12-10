# `provcore` measurement notes

These notes record the local ingestion and terminal-latency measurements that informed the daemon-native provider-ingestion migration.
They are workload evidence, not universal throughput guarantees. Absolute times depend on the machine, provider output shape, model behavior, and terminal workload.

## Harnesses and workloads

Measurements used the checked-in harnesses under `bench/`:

- `compare-ingest.mjs` compares main-thread work before and after moving provider child-process output into the local Rust daemon.
- `compare-ingest-frames.mjs` counts hot provider frames reaching the orchestration host.
- `compare-ingest-terminal.mjs` measures when a terminal surface first becomes visible during provider startup and output.

The heavy synthetic turn contained 64,000 stream deltas split across 256 chunks. The realistic paragraph-burst turn contained 64 paragraphs split across 512 chunks. Cross-process byte measurements came from daemon-front soak runs that injected abrupt exits, restarts, malformed lines, duplicate replay, and oversized stream segments.

## Main-thread CPU and hot frames

`bench/artifacts/daemon-ingestion-comparison-20260408T052223Z/` reports the paired comparison for Claude-style and Codex-style streams. In those runs, moving ingestion in front of the TypeScript host reduced main-thread CPU by **63.7–79.0%** on heavy streaming turns.

Frame accounting in the same artifacts showed **95.17% fewer SDK frames** for Claude-style output and **99.18% fewer hot deltas** for the harness's heaviest turn. These percentages describe frames that no longer needed to reach the orchestration core; they do not mean the provider stream lost content.

## Terminal visibility

`bench/artifacts/daemon-ingestion-terminal-20260408T060916Z/` compares terminal visibility for the same paragraph-burst workload. The median time before output became visible fell from **398.8 ms to 91.0 ms** across the paired runs (about **4.38× faster** in that harness).

The medians are the headline values because startup timing had a noisy tail. The artifact keeps the per-run measurements for inspection.

## Cross-process byte reduction

Two approximately 150-minute daemon-front soak runs measured bytes crossing the ingestion boundary:

- Claude-style traffic: raw input **891.5 MiB**, reduced output **524.4 MiB**, a **41.18%** reduction over **150.0 minutes**.
- Codex-style traffic: raw input **1,331.9 MiB**, reduced output **655.6 MiB**, a **50.78%** reduction over **150.1 minutes**.

The soak fixtures encode semantic stream events rather than arbitrary byte noise. Reduction therefore comes mostly from coalescing and dropping transport repetition before the orchestration host. Model-specific output shape can move these numbers substantially.

## Cursor/OpenCode adapter coalescing

`bench/artifacts/rust-opencode-coalescing-20260409T002635Z/` contains paired coalescing measurements for the Cursor/OpenCode2 adapter path. The marginal per-frame CPU cost was reduced by **85.75%** for Cursor-shaped traffic and **85.59%** for OpenCode2-shaped traffic in that harness.

## Correctness and rollout caveats

The migration gate required byte-exact or semantic parity appropriate to each path, deterministic cleanup after abrupt provider exits, and zero fatal failures during the chaos soak before default enablement. These measurements do not prove equal performance on every machine or model workload. They support the narrower claim that daemon-native ingestion is the measured default for the covered Claude and Codex hot paths.
