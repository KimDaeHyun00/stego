# Observability

Server observability has three outputs: pretty stdout logs (not persisted locally, except SSH-managed launches at `~/.stego/ssh-launch/<state>/server.log`), a local NDJSON trace file (always on), and optional OTLP export (traces, metrics, logs).

## Local traces and event-loop stalls

Default trace paths (`server.trace.ndjson`):

- Production / explicit `--home-dir` / `STEGO_HOME`: `<home>/userdata/logs/server.trace.ndjson`
- Linked worktree dev run: `<worktree>/.stego/userdata/logs/server.trace.ndjson`
- Non-worktree dev run: `~/.stego/dev/logs/server.trace.ndjson`

Summarize counts, rates, and latency percentiles offline (even while a server is stalled or stopped):

```sh
t3 trace summary --since 30m --limit 40
# Set STEGO_TRACE_FILE=/path/to/server.trace.ndjson for dev or copied traces
```

Logs emitted inside an active span (`Effect.log*`) attach as span events unless `STEGO_OTLP_LOGS_URL` is configured (which exports all log records directly to avoid duplicates).

Event-loop stalls (>2 s) write `server.eventLoop.stall` spans and append to `event-loop-stalls.ndjson` beside the trace file. SQLite spans carry `db.connection` (`writer`/`reader`) and `db.lock_wait_ms` (queue wait off the event loop—subtract it before blaming query speed). Metrics live only in-process unless OTLP export is enabled.

At trace level Info or above (the default), with timing enabled, the local server file samples routine spans: SQLite, workflow runs (step code, retry schedules, cleanup and the agent threads a run starts are excluded; spans an author adds in the workflow body itself are sampled), and spans marked with `routineSpan` from `@stego-dev/shared/observability` (high-volume lookups and sweeps). A routine span that succeeds in under 10 ms without events is kept only when its own span ID ends in `00` (about one in 256). The key is per span, not per trace or parent, because background fibers share the server's boot trace and recurring ticks reuse one parent span. Counts and averages for these spans in the local file and Settings → Diagnostics are therefore a biased sample. `STEGO_TRACE_MIN_LEVEL=Debug` keeps everything. This sampling does not apply to OTLP export.

## Local OTLP stack (Grafana LGTM)

```sh
docker run --name lgtm -p 3000:3000 -p 4317:4317 -p 4318:4318 --rm -ti grafana/otel-lgtm
```

Open `http://localhost:3000` (`admin`/`admin`), export OTLP URLs in the shell, and restart the server from that same shell (packaged desktop apps launched from Finder/Dock/Start Menu do not inherit shell env vars):

```sh
export STEGO_OTLP_TRACES_URL=http://localhost:4318/v1/traces
export STEGO_OTLP_METRICS_URL=http://localhost:4318/v1/metrics
export STEGO_OTLP_LOGS_URL=http://localhost:4318/v1/logs
export OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=development
vp run dev
```

## OTLP configuration and kill switches

- **Endpoints:** `STEGO_OTLP_{TRACES,METRICS,LOGS}_URL` outrank standard `OTEL_EXPORTER_OTLP_{TRACES,METRICS,LOGS}_ENDPOINT` and `OTEL_EXPORTER_OTLP_ENDPOINT`. `STEGO_OTLP_HEADERS` / `STEGO_OTLP_PROTOCOL` (`http/json` default) apply only to `STEGO_OTLP_*` endpoints; `OTEL_EXPORTER_OTLP_*` endpoints read `OTEL_EXPORTER_OTLP_*` headers/protocol (`http/protobuf` default). See [user telemetry](../user/telemetry.md#export-diagnostics-to-your-own-receiver) for Settings precedence.
- **Service names are fixed:** `stego-server` (backend), `stego-desktop` (Electron main, traces/logs only), and `stego-web` (UI). `OTEL_SERVICE_NAME` is ignored—distinguish installs with `OTEL_RESOURCE_ATTRIBUTES` (e.g. `deployment.environment.name=staging`).
- **Kill switches:** `STEGO_OTEL_SDK_DISABLED` (outranks `OTEL_SDK_DISABLED`, accepts standard boolean spellings; `OTEL_SDK_DISABLED` only accepts `true`) disables all OTLP export in server and desktop while keeping local traces and stdout intact. `OTEL_{TRACES,METRICS,LOGS}_EXPORTER=none` disables a single signal unless overridden by `STEGO_OTLP_*_URL`.
- **Trace tuning:** `STEGO_TRACE_FILE`, `STEGO_TRACE_MAX_BYTES`, `STEGO_TRACE_MAX_FILES`, `STEGO_TRACE_MIN_LEVEL`, `STEGO_TRACE_TIMING_ENABLED`.
- **Instrumentation rules:** Trace operation boundaries via `Effect.fn("Service.operation")` (see [Effect services](../internals/02_effect-services.md)). Put high-cardinality IDs/paths on span attributes, never on metric labels.

## Daemon-front process planes (Claude and codex)

The daemon-front process plane is on by default for both Claude and codex: an unset mode variable and the explicit value `daemon-front` are equivalent. Claude reads `STEGO_PROVCORE_CLAUDE_MODE`; codex reads `STEGO_PROVCORE_MODE`. `shadow` and `mirror` remain exclusive experimental modes. The rollout escape hatches are evaluated at server startup (codex shown; substitute the Claude variable for Claude):

```sh
# Strong kill switch: do not spawn or probe the codex daemon-front plane.
export STEGO_PROVCORE_MODE=off

# Explicitly stay on the legacy local process plane.
export STEGO_PROVCORE_MODE=legacy
```

A custom Claude process spawner still replaces the whole Claude process plane; the daemon never interposes on it. Codex has no per-call custom spawner, so its bypass is structural: a non-standard command shape, an `extendEnv` merge, a shell override, or a non-string env value stays on the legacy spawner because the daemon wire cannot reproduce it faithfully. When the daemon binary or required capabilities are unavailable, the first probe falls back to the legacy local spawn and the negative result is cached for the server process, so later queries do not pay repeated spawn/handshake failures. Restarting the server is also the way to re-probe a daemon that was installed or fixed after startup.

Review uses low-cardinality metrics only:

- `t3_provcore_daemonfront_sessions_total{provider,outcome}`: `opened` versus `legacy_fallback_custom_spawner`, `legacy_fallback_nonportable_command`, `legacy_fallback_unavailable`, and `spawn_failed`. A one-time `legacy_fallback_unavailable` on a host without a usable daemon is expected; a growing or repeated fallback rate needs explanation.
- `t3_provcore_daemonfront_fatal_total{provider,reason}`: should stay at zero in a healthy rollout; `daemon_death` and `protocol_error` are rollback-class signals.
- `t3_provcore_daemonfront_session_duration_ms`: lifetime distribution of daemon-front child sessions.
- `t3_provcore_daemonfront_bytes_total{provider,direction}`: `raw_in` is child stdout fed to the reducer and `reduced_out` is the admitted reduced stream, so their ratio is the real-world reduction measurement.
- `t3_provcore_daemonfront_credit_stall_total`: output-credit stall intervals. Occasional stalls are expected because the initial window is intentionally smaller than large bursts; correlate persistent non-completion with the per-session stall fields in evidence logs.

Per-query evidence is in structured logs, not metric labels: `Provcore Claude daemon-front process opened` / `Provcore codex daemon-front process opened`, the matching `... session evidence` records (terminal bytes, credit stalls, exit/terminate/fatal outcome), `... fell back to legacy local spawn`, and fatal warnings. These records carry provider/daemon session IDs for incident reconstruction.

Rollback is to restart the server with the provider's mode variable set to `legacy` (or `off` for a complete bypass). Already-open daemon-front queries cannot be converted mid-flight; close or restart affected threads. Roll back if fallback behavior is unexplained, fatal sessions recur, byte reduction disappears, or credit stalls produce stuck sessions.

## Heap snapshots

On macOS and Linux (not Windows), send `SIGUSR2` to the server PID from `server-runtime.json` (in the server's state dir beside `logs/`) to write `<logsDir>/server-<pid>-<timestamp>.heapsnapshot` for Chrome DevTools Memory tab:

```sh
pid="$(jq .pid "${STEGO_HOME:-$HOME/.stego}/userdata/server-runtime.json")"
ps -p "$pid" -o command=   # verify it is the T3 server—never signal desktop or launcher
kill -USR2 "$pid"
```

- Writing pauses the server (up to a minute+ on large heaps) and needs roughly as much free RAM as the heap—send once, and avoid on a swapping host.
- Snapshots contain tokens, secrets, and thread content. Never share them publicly, and delete them manually when finished.
