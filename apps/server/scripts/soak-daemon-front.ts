#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalConsoleInEffect:off globalDate:off globalDateInEffect:off globalJsonInEffect:off effectFnOpportunity:off missingReturnYieldStar:off anyUnknownInErrorContext:off tryCatchInEffectGen:off multipleEffectProvide:off -- measurement orchestration deliberately uses wall-clock timestamps, process errors, and one outer runtime boundary.
// oxlint-disable stego/no-global-process-runtime -- standalone soak orchestration runs outside the server runtime.

// Continuous-operation soak harness for the production Claude adapter plus the
// daemon-front process plane. It intentionally uses wall-clock time, real
// subprocesses, and realistic idle gaps; this is measurement tooling, not a test.
// Example: node apps/server/scripts/soak-daemon-front.ts --duration-minutes 30 --out-dir /tmp/soak
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeV8 from "node:v8";

import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  ClaudeSettings,
  CodexSettings,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderTurn,
} from "@stego-dev/contracts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as IdAllocator from "@stego-dev/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@stego-dev/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@stego-dev/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@stego-dev/provider-core/server/ProviderEventLoggers";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as EffectPath from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import koffi from "koffi";

import * as ServerConfig from "../src/config.ts";
import * as Metrics from "../src/observability/Metrics.ts";
import * as ClaudeAdapterV2 from "../src/orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as CodexAdapterV2 from "../src/orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as PooldBinary from "../src/pool/PooldBinary.ts";
import * as PortScanner from "../src/preview/PortScanner.ts";
import * as ClaudeDaemonFrontProcess from "../src/provider/ClaudeDaemonFrontProcess.ts";
import * as CodexDaemonFrontProcess from "../src/provider/CodexDaemonFrontProcess.ts";
import * as ProviderIngestionMirror from "../src/provider/ProviderIngestionMirror.ts";

type WorkloadKind = "light" | "medium" | "heavy" | "burst";
type ProcessMode = "daemon-front" | "legacy";
type ProviderKind = "claude" | "codex";
type TurnTerminalEvent = Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }>;

interface Cli {
  readonly provider: ProviderKind;
  readonly durationMinutes: number;
  readonly outDir: string;
  readonly maxConcurrency: number;
  readonly seed: number;
  readonly sampleIntervalMs: number;
  readonly processMode: ProcessMode;
  readonly chaosDaemonKill: boolean;
  readonly chaosAtFraction: number;
  readonly interruptRate: number;
  readonly slowConsumerMs: number;
  readonly pooldPath?: string | undefined;
  readonly report: boolean;
  readonly keepWork: boolean;
  readonly forceGcSamples: boolean;
  readonly heapSnapshots: boolean;
  readonly cooldownMs: number;
  readonly minReductionPct: number;
}

function usage(): never {
  console.error(`usage: node apps/server/scripts/soak-daemon-front.ts [options]

options:
  --provider PROVIDER         claude or codex (default claude)
  --duration-minutes N       soak duration (default 120)
  --out-dir PATH             artifact directory (default: a temp directory)
  --max-concurrency N        worker/session ceiling, 1-4 (default 4)
  --seed N                   deterministic workload seed (default 20261210)
  --sample-interval-ms N     process/metric sample cadence (default 5000)
  --process-mode MODE        daemon-front or legacy (default daemon-front)
  --chaos-at-fraction X      daemon kill point in [0.05,0.95] (default 0.82)
  --no-chaos                 disable the one intentional daemon kill
  --interrupt-rate X         probability a medium/heavy turn is interrupted (default 0.04)
  --slow-consumer-ms N       per-event delay for the last worker (default 20; 0 disables)
  --poold PATH               explicit stego-poold binary
  --min-reduction-pct N      report sanity floor for byte reduction (default 30)
  --force-gc-samples         call global.gc before memory samples when exposed
                             (start node with --expose-gc for leak measurement)
  --cooldown-ms N            idle cleanup delay before final memory sample (default 10000)
  --heap-snapshots           write baseline/final V8 heap snapshots for leak diagnosis
  --no-report                do not invoke report-daemon-front-soak.ts at the end
  --keep-work                keep copied fixture/work directories`);
  process.exit(2);
}

const numberOption = (value: string | undefined, fallback: number) => {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};

function parseCli(argv: readonly string[]): Cli {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith("--")) usage();
    if (
      arg === "--no-chaos" ||
      arg === "--no-report" ||
      arg === "--keep-work" ||
      arg === "--force-gc-samples" ||
      arg === "--heap-snapshots"
    ) {
      flags.add(arg);
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) usage();
    values.set(arg, value);
    index += 1;
  }
  const provider = values.get("--provider") ?? "claude";
  if (provider !== "claude" && provider !== "codex") usage();
  const durationMinutes = numberOption(values.get("--duration-minutes"), 120);
  const maxConcurrency = numberOption(values.get("--max-concurrency"), 4);
  const seed = numberOption(values.get("--seed"), 20261210);
  const sampleIntervalMs = numberOption(values.get("--sample-interval-ms"), 5000);
  const chaosAtFraction = numberOption(values.get("--chaos-at-fraction"), 0.82);
  const interruptRate = numberOption(values.get("--interrupt-rate"), 0.04);
  const slowConsumerMs = numberOption(values.get("--slow-consumer-ms"), 20);
  const cooldownMs = numberOption(values.get("--cooldown-ms"), 10_000);
  const minReductionPct = numberOption(values.get("--min-reduction-pct"), 30);
  const processMode = values.get("--process-mode") ?? "daemon-front";
  if (processMode !== "daemon-front" && processMode !== "legacy") usage();
  if (!(durationMinutes >= 1)) usage();
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 4) usage();
  if (!Number.isInteger(seed)) usage();
  if (!(sampleIntervalMs >= 500)) usage();
  if (!(chaosAtFraction >= 0.05 && chaosAtFraction <= 0.95)) usage();
  if (!(interruptRate >= 0 && interruptRate <= 1)) usage();
  if (!(slowConsumerMs >= 0)) usage();
  if (!(cooldownMs >= 0 && cooldownMs <= 120_000)) usage();
  if (!(minReductionPct >= 0 && minReductionPct < 100)) usage();
  return {
    provider,
    durationMinutes,
    outDir:
      values.get("--out-dir") ??
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-soak-")),
    maxConcurrency,
    seed,
    sampleIntervalMs,
    processMode,
    chaosDaemonKill: !flags.has("--no-chaos"),
    chaosAtFraction,
    interruptRate,
    slowConsumerMs,
    pooldPath: values.get("--poold"),
    report: !flags.has("--no-report"),
    keepWork: flags.has("--keep-work"),
    forceGcSamples: flags.has("--force-gc-samples"),
    heapSnapshots: flags.has("--heap-snapshots"),
    cooldownMs,
    minReductionPct,
  };
}

class SoakRandom {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }
  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 0x1_0000_0000;
  }
  int(minInclusive: number, maxInclusive: number): number {
    return minInclusive + Math.floor(this.next() * (maxInclusive - minInclusive + 1));
  }
}

const jsonReplacer = (_key: string, value: unknown) => {
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Error)
    return { name: value.name, message: value.message, stack: value.stack };
  return value;
};

// Tagged adapter errors wrap their cause in an own property that both String()
// and the generic Error replacer drop; M15 lost the interrupt evidence that way.
const serializeErrorChain = (error: unknown, depth = 0): unknown => {
  if (error === null || error === undefined) return error;
  if (depth > 6) return String(error);
  if (typeof error !== "object") return String(error);
  const out: Record<string, unknown> = {};
  if (error instanceof Error) {
    out.name = error.name;
    out.message = error.message;
    if (typeof error.stack === "string") out.stack = error.stack.split("\n").slice(0, 10);
  }
  const keys = new Set(Object.keys(error));
  // Error.cause is a non-enumerable own property on modern tagged errors, and
  // adapter error chains live exactly there.
  if (Reflect.get(error, "cause") !== undefined) keys.add("cause");
  for (const key of keys) {
    if (key === "stack") continue;
    const value = Reflect.get(error, key);
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    } else if (typeof value === "object" && value !== null) {
      out[key] = serializeErrorChain(value, depth + 1);
    }
  }
  return out;
};

const appendJsonl = (path: string, value: unknown) => {
  NodeFS.appendFileSync(path, `${JSON.stringify(value, jsonReplacer)}\n`);
};

const writeJson = (path: string, value: unknown) => {
  NodeFS.writeFileSync(path, `${JSON.stringify(value, jsonReplacer, 2)}\n`);
};

const rmRetry = (path: string) => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      NodeFS.rmSync(path, { recursive: true, force: true });
      return;
    } catch {}
  }
};

// Windows process accounting copied in miniature from bench-usage-domain.ts. The
// daemon PID is always the exact PID handed out by PooldClient; the harness never
// discovers or kills processes by name.
interface ProcessProbe {
  readonly userMs: number;
  readonly systemMs: number;
  readonly workingSetBytes: number;
  readonly peakWorkingSetBytes: number;
}

const windowsProbe = (() => {
  if (process.platform !== "win32") return null;
  try {
    const kernel32 = koffi.load("kernel32.dll");
    const psapi = koffi.load("psapi.dll");
    const FileTime = koffi.struct({ low: "uint32", high: "uint32" });
    const MemoryCounters = koffi.struct({
      cb: "uint32",
      PageFaultCount: "uint32",
      PeakWorkingSetSize: "size_t",
      WorkingSetSize: "size_t",
      QuotaPeakPagedPoolUsage: "size_t",
      QuotaPagedPoolUsage: "size_t",
      QuotaPeakNonPagedPoolUsage: "size_t",
      QuotaNonPagedPoolUsage: "size_t",
      PagefileUsage: "size_t",
      PeakPagefileUsage: "size_t",
    });
    const openProcess = kernel32.func("OpenProcess", "void*", ["uint32", "bool", "uint32"]);
    const closeHandle = kernel32.func("CloseHandle", "bool", ["void*"]);
    const getTimes = kernel32.func("GetProcessTimes", "bool", [
      "void*",
      koffi.out(koffi.pointer(FileTime)),
      koffi.out(koffi.pointer(FileTime)),
      koffi.out(koffi.pointer(FileTime)),
      koffi.out(koffi.pointer(FileTime)),
    ]);
    const getMemory = psapi.func("GetProcessMemoryInfo", "bool", [
      "void*",
      koffi.out(koffi.pointer(MemoryCounters)),
      "uint32",
    ]);
    const fileTimeMs = (value: { low: number; high: number }) =>
      (value.high * 2 ** 32 + value.low) / 10_000;
    return (pid: number): ProcessProbe | null => {
      const handle = openProcess(0x1000, false, pid) as unknown;
      if (!handle) return null;
      try {
        const creation = { low: 0, high: 0 };
        const exit = { low: 0, high: 0 };
        const kernel = { low: 0, high: 0 };
        const user = { low: 0, high: 0 };
        if (!getTimes(handle, creation, exit, kernel, user)) return null;
        const memory: Record<string, number> = {};
        if (!getMemory(handle, memory, 72)) return null;
        return {
          userMs: fileTimeMs(user),
          systemMs: fileTimeMs(kernel),
          workingSetBytes: Number(memory.WorkingSetSize ?? 0),
          peakWorkingSetBytes: Number(memory.PeakWorkingSetSize ?? 0),
        };
      } finally {
        closeHandle(handle);
      }
    };
  } catch {
    return null;
  }
})();

const procProbe = (pid: number): ProcessProbe | null => {
  if (process.platform === "win32") return null;
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    const parts = stat.split(" ");
    const ticks = 100;
    const userMs = (Number(parts[13]) / ticks) * 1000;
    const systemMs = (Number(parts[14]) / ticks) * 1000;
    const statm = NodeFS.readFileSync(`/proc/${pid}/statm`, "utf8").split(" ");
    const page = 4096;
    const rss = Number(statm[1]) * page;
    return { userMs, systemMs, workingSetBytes: rss, peakWorkingSetBytes: rss };
  } catch {
    return null;
  }
};

function probeProcess(pid: number): ProcessProbe | null {
  if (windowsProbe !== null) return windowsProbe(pid);
  const probed = procProbe(pid);
  if (probed !== null) return probed;
  if (pid !== process.pid) return null;
  const rss = process.memoryUsage().rss;
  return { userMs: 0, systemMs: 0, workingSetBytes: rss, peakWorkingSetBytes: rss };
}

const executableName = (base: string) => (process.platform === "win32" ? `${base}.exe` : base);
const scriptPath = NodeURL.fileURLToPath(import.meta.url);
const serverDir = NodePath.dirname(scriptPath).replace(/[\\/]scripts$/, "");
const repoRoot = NodePath.resolve(serverDir, "../..");
const reportScript = NodePath.join(serverDir, "scripts", "report-daemon-front-soak.ts");
const fixtureSourceFor = (provider: ProviderKind) =>
  NodePath.join(
    repoRoot,
    "apps",
    "server",
    "src",
    "provider",
    "fixtures",
    provider === "codex" ? "codex-scripted-app-server.mjs" : "claude-scripted-cli.mjs",
  );

const makeAsciiFixture = (provider: ProviderKind) => {
  const directory = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-soak-fixture-"),
  );
  if (provider === "claude") {
    const cli = NodePath.join(directory, "claude-scripted.mjs");
    NodeFS.copyFileSync(fixtureSourceFor(provider), cli);
    return { directory, cli };
  }
  const peerPath = NodePath.join(directory, "scripted-peer.mjs");
  NodeFS.copyFileSync(fixtureSourceFor(provider), peerPath);
  const cli = NodePath.join(directory, process.platform === "win32" ? "codex.cmd" : "codex");
  NodeFS.writeFileSync(
    cli,
    process.platform === "win32"
      ? `@echo off
"${process.execPath}" "${peerPath}" %*
`
      : `#!/bin/sh
exec "${process.execPath}" "${peerPath}" "$@"
`,
    { mode: 0o755 },
  );
  return { directory, cli };
};

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);
const decodeCodexSettings = Schema.decodeEffect(CodexSettings);
const SESSION_OUTCOMES = [
  "opened",
  "legacy_fallback_custom_spawner",
  "legacy_fallback_nonportable_command",
  "legacy_fallback_unavailable",
  "spawn_failed",
] as const;
const FATAL_REASONS = [
  "daemon_death",
  "protocol_error",
  "spawn_failure",
  "output_overflow",
  "stdin_gap",
  "missing_frame",
  "oversized_frame",
  "sequence_gap",
  "credit_window_exceeded",
  "ingress_before_attach",
  "duplicate_exit",
  "other",
] as const;
const BYTE_DIRECTIONS = ["raw_in", "reduced_out"] as const;

const counterCount = (
  metric: typeof Metrics.provcoreDaemonfrontBytesTotal,
  attributes: Readonly<Record<string, unknown>>,
) =>
  Metric.value(Metric.withAttributes(metric, Metrics.metricAttributes(attributes))).pipe(
    Effect.map((state) => state.count),
    Effect.orElseSucceed(() => 0),
  );

const providerProcessEnvironment = (
  provider: ProviderKind,
  pooldPath: string,
  processMode: ProcessMode,
) => ({
  ...process.env,
  STEGO_POOLD_PATH: pooldPath,
  ...(provider === "claude"
    ? {
        STEGO_PROVCORE_CLAUDE_MODE: processMode === "daemon-front" ? "daemon-front" : "off",
        STEGO_SCRIPTED_CLAUDE_SCENARIO: "soak",
      }
    : {
        STEGO_PROVCORE_MODE: processMode === "daemon-front" ? "daemon-front" : "off",
        STEGO_SCRIPTED_PEER_SCENARIO: "soak",
      }),
});

const layerDaemonFront = (environment: NodeJS.ProcessEnv) =>
  ClaudeDaemonFrontProcess.layer.pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "claude-daemon-front-soak-" }),
    ),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.Environment, environment)),
  );

const runnerLayer = (environment: NodeJS.ProcessEnv) =>
  ClaudeAdapterV2.layerQueryRunner.pipe(
    Layer.provideMerge(layerDaemonFront(environment)),
    Layer.provide(PortScanner.layerTest),
    Layer.provide(
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer)),
  );

const codexMirrorStack = (environment: NodeJS.ProcessEnv) =>
  Layer.mergeAll(ProviderIngestionMirror.layer, CodexDaemonFrontProcess.layer).pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "codex-daemon-front-soak-" }),
    ),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.Environment, environment)),
  );

const codexRunnerLayer = (environment: NodeJS.ProcessEnv) =>
  CodexAdapterV2.layerAppServerClientFactory.pipe(
    Layer.provideMerge(codexMirrorStack(environment)),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(PortScanner.layerTest),
    Layer.provideMerge(
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
  );

const chooseWorkload = (rng: SoakRandom, localTurnIndex: number): WorkloadKind => {
  // Weighted randomness alone can miss the rare shapes in a 20-30 minute proof.
  // The deterministic slots guarantee them; the remaining slots stay stochastic.
  if (localTurnIndex > 0 && localTurnIndex % 11 === 7) return "heavy";
  if (localTurnIndex > 0 && localTurnIndex % 17 === 5) return "burst";
  const roll = rng.next();
  if (roll < 0.58) return "light";
  if (roll < 0.9) return "medium";
  if (roll < 0.975) return "heavy";
  return "burst";
};

const turnReserveMs = (workload: WorkloadKind) => {
  if (workload === "heavy") return 35_000;
  if (workload === "burst") return 20_000;
  if (workload === "medium") return 15_000;
  return 8_000;
};

const turnTimeoutMs = (workload: WorkloadKind, slowConsumer: boolean) => {
  const base =
    workload === "heavy"
      ? 75_000
      : workload === "burst"
        ? 45_000
        : workload === "medium"
          ? 35_000
          : 20_000;
  return slowConsumer ? base * 2 : base;
};

const pauseAfterTurnMs = (rng: SoakRandom, workload: WorkloadKind) => {
  const base =
    workload === "heavy"
      ? rng.int(12_000, 45_000)
      : workload === "burst"
        ? rng.int(5_000, 20_000)
        : workload === "medium"
          ? rng.int(4_000, 18_000)
          : rng.int(2_000, 9_000);
  // Humans sometimes stop to read or switch tasks. These pauses keep the soak
  // continuous without making it a saturation benchmark.
  return rng.next() < 0.08 ? base + rng.int(12_000, 35_000) : base;
};

async function runSoak(cli: Cli): Promise<void> {
  const outDir = NodePath.resolve(cli.outDir);
  NodeFS.mkdirSync(outDir, { recursive: true });
  const effectLogPath = NodePath.join(outDir, "effect-log.ndjson");
  const harnessEventsPath = NodePath.join(outDir, "harness-events.ndjson");
  const processSamplesPath = NodePath.join(outDir, "process-samples.ndjson");
  const metricSamplesPath = NodePath.join(outDir, "metric-samples.ndjson");
  const summaryPath = NodePath.join(outDir, "summary.json");
  for (const path of [effectLogPath, harnessEventsPath, processSamplesPath, metricSamplesPath]) {
    NodeFS.writeFileSync(path, "");
  }

  const pooldPath =
    cli.pooldPath ??
    [
      NodePath.join(repoRoot, "crates", "target", "release", executableName("stego-poold")),
      NodePath.join(repoRoot, "crates", "target", "debug", executableName("stego-poold")),
    ].find((candidate) => NodeFS.existsSync(candidate));
  if (pooldPath === undefined || !NodeFS.existsSync(pooldPath)) {
    throw new Error(`missing stego-poold binary; build crates or pass --poold`);
  }
  const fixtureSource = fixtureSourceFor(cli.provider);
  if (!NodeFS.existsSync(fixtureSource))
    throw new Error(`missing scripted fixture: ${fixtureSource}`);
  if (!NodeFS.existsSync(reportScript))
    throw new Error(`missing report generator: ${reportScript}`);

  const fixture = makeAsciiFixture(cli.provider);
  const attachmentsDir = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-soak-attachments-"),
  );
  const workRoot = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-soak-work-"),
  );
  const environment = providerProcessEnvironment(cli.provider, pooldPath, cli.processMode);
  const startedAt = new Date();
  const startedPerf = performance.now();
  const durationMs = cli.durationMinutes * 60_000;
  const deadlinePerf = startedPerf + durationMs;
  let activeTurns = 0;
  let daemonKillInjectedAt: string | undefined;
  const totals = {
    turnsStarted: 0,
    turnsCompleted: 0,
    turnsInterrupted: 0,
    turnsCancelled: 0,
    turnsFailed: 0,
    turnsTimedOut: 0,
    turnStreamErrors: 0,
    interruptsRequested: 0,
    sessionGenerations: 0,
    workerErrors: 0,
  };

  const recordHarnessEvent = (type: string, fields: Readonly<Record<string, unknown>> = {}) => {
    appendJsonl(harnessEventsPath, {
      type,
      at: new Date().toISOString(),
      elapsedMs: Math.max(0, performance.now() - startedPerf),
      ...fields,
    });
  };
  const captureHeapSnapshot = (kind: string) => {
    if (!cli.heapSnapshots) return;
    NodeV8.writeHeapSnapshot(NodePath.join(outDir, `heap-${kind}.heapsnapshot`));
  };

  const evidenceLogger = Logger.make<unknown, void>((options) => {
    appendJsonl(effectLogPath, Logger.formatStructured.log(options));
  });
  const evidenceLoggerLayer = Logger.layer([evidenceLogger], { mergeWithExisting: false });

  writeJson(NodePath.join(outDir, "run-config.json"), {
    schema: "stego-daemon-front-soak-config/v1",
    cli,
    outDir,
    repoRoot,
    pooldPath,
    fixtureSource,
    fixtureCopy: fixture.cli,
    startedAt: startedAt.toISOString(),
    workloadModel: {
      kinds: ["light", "medium", "heavy", "burst"],
      note: "Realistic provider stream shapes include final completion duplication, hot text/reasoning/output deltas, paced output, idle gaps, 1-4 concurrent workers, bidirectional control roundtrips, random interrupts, one slow event consumer, and one exact-PID daemon kill.",
    },
  });
  recordHarnessEvent("run-start", { pid: process.pid, pooldPath });

  const outerLayer = Layer.mergeAll(
    PlatformNodeCrypto.layer,
    IdAllocator.layer,
    McpProviderSessions.layer,
    ServerConfig.layerTest(process.cwd(), { prefix: "daemon-front-soak-outer-" }),
  ).pipe(Layer.provideMerge(NodeServices.layer));

  const program = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* EffectPath.Path;
    const secureRandom = yield* SecureRandom.SecureRandom;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    let daemonPidEffect: Effect.Effect<Option.Option<number>, never, never>;
    if (cli.provider === "codex") {
      const service = yield* Effect.serviceOption(CodexDaemonFrontProcess.CodexDaemonFrontProcess);
      if (Option.isNone(service))
        return yield* Effect.die(new Error("missing codex daemon-front service"));
      daemonPidEffect = service.value.daemonPid;
    } else {
      const service = yield* Effect.serviceOption(
        ClaudeDaemonFrontProcess.ClaudeDaemonFrontProcess,
      );
      if (Option.isNone(service))
        return yield* Effect.die(new Error("missing claude daemon-front service"));
      daemonPidEffect = service.value.daemonPid;
    }

    const readMetricsSnapshot = Effect.gen(function* () {
      const sessions: Record<string, number> = {};
      for (const outcome of SESSION_OUTCOMES) {
        sessions[outcome] = yield* counterCount(Metrics.provcoreDaemonfrontSessionsTotal, {
          provider: cli.provider,
          outcome,
        });
      }
      const fatal: Record<string, number> = {};
      for (const reason of FATAL_REASONS) {
        fatal[reason] = yield* counterCount(Metrics.provcoreDaemonfrontFatalTotal, {
          provider: cli.provider,
          reason,
        });
      }
      const bytes: Record<string, number> = {};
      for (const direction of BYTE_DIRECTIONS) {
        bytes[direction] = yield* counterCount(Metrics.provcoreDaemonfrontBytesTotal, {
          provider: cli.provider,
          direction,
        });
      }
      const daemonAggregate =
        cli.provider === "codex"
          ? yield* Effect.serviceOption(CodexDaemonFrontProcess.CodexDaemonFrontProcess).pipe(
              Effect.flatMap((service) =>
                Option.isSome(service)
                  ? service.value.provStats().pipe(Effect.map((stats) => stats.aggregate))
                  : Effect.undefined,
              ),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
      return {
        sessions,
        fatal,
        bytes,
        daemonAggregate,
        creditStalls: yield* counterCount(Metrics.provcoreDaemonfrontCreditStallTotal, {
          provider: cli.provider,
        }),
        duration: yield* Metric.value(
          Metric.withAttributes(
            Metrics.provcoreDaemonfrontSessionDurationMs,
            Metrics.metricAttributes({ provider: cli.provider }),
          ),
        ),
      };
    });

    const captureMetricsSample = Effect.fn("DaemonFrontSoak.captureMetricsSample")(function* (
      kind: string,
    ) {
      const metrics = yield* readMetricsSnapshot;
      appendJsonl(metricSamplesPath, {
        type: "metric-sample",
        kind,
        at: new Date().toISOString(),
        elapsedMs: Math.max(0, performance.now() - startedPerf),
        metrics,
      });
    });

    const captureProcessSample = Effect.fn("DaemonFrontSoak.captureProcessSample")(function* (
      kind: string,
    ) {
      if (cli.forceGcSamples) (globalThis as { gc?: () => void }).gc?.();
      const daemonPidOption = yield* daemonPidEffect;
      const daemonPid = Option.isSome(daemonPidOption) ? daemonPidOption.value : undefined;
      const daemon = daemonPid === undefined ? null : probeProcess(daemonPid);
      const memory = process.memoryUsage();
      const cpu = process.cpuUsage();
      appendJsonl(processSamplesPath, {
        type: "process-sample",
        kind,
        at: new Date().toISOString(),
        elapsedMs: Math.max(0, performance.now() - startedPerf),
        main: {
          pid: process.pid,
          rssBytes: memory.rss,
          heapUsedBytes: memory.heapUsed,
          heapTotalBytes: memory.heapTotal,
          externalBytes: memory.external,
          arrayBufferBytes: memory.arrayBuffers,
          userCpuMs: cpu.user / 1000,
          systemCpuMs: cpu.system / 1000,
        },
        daemon:
          daemonPid === undefined
            ? null
            : {
                pid: daemonPid,
                ...(daemon === null
                  ? { probeAvailable: false }
                  : {
                      probeAvailable: true,
                      rssBytes: daemon.workingSetBytes,
                      peakRssBytes: daemon.peakWorkingSetBytes,
                      userCpuMs: daemon.userMs,
                      systemCpuMs: daemon.systemMs,
                    }),
              },
      });
    });

    yield* captureMetricsSample("baseline");
    yield* captureProcessSample("baseline");
    yield* Effect.sync(() => captureHeapSnapshot("baseline"));
    yield* Effect.suspend(() => captureProcessSample("interval")).pipe(
      Effect.andThen(Effect.sleep(cli.sampleIntervalMs)),
      Effect.forever,
      Effect.forkScoped,
    );
    yield* Effect.suspend(() => captureMetricsSample("interval")).pipe(
      Effect.andThen(Effect.sleep(cli.sampleIntervalMs)),
      Effect.forever,
      Effect.forkScoped,
    );

    if (cli.chaosDaemonKill) {
      yield* Effect.sleep(durationMs * cli.chaosAtFraction).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            // The point of the injection is fatal behavior in an active query. Wait
            // briefly for one if all workers happen to be in a human pause.
            const waitStart = performance.now();
            // oxlint-disable-next-line no-unmodified-loop-condition -- worker fibers mutate activeTurns while this chaos fiber waits.
            while (activeTurns === 0 && performance.now() - waitStart < 30_000) {
              yield* Effect.sleep(250);
            }
            const pidOption = yield* daemonPidEffect;
            if (Option.isNone(pidOption)) {
              recordHarnessEvent("chaos-daemon-kill-skipped", {
                reason: "daemon-pid-unavailable",
                activeTurns,
              });
              return;
            }
            const pid = pidOption.value;
            // A point-in-time metric sample makes the report's normal-phase
            // rates independent of the intentional post-kill fallback storm.
            yield* captureMetricsSample("pre-chaos");
            yield* captureProcessSample("pre-chaos");
            recordHarnessEvent("chaos-daemon-kill-intent", { pid, activeTurns });
            try {
              process.kill(pid);
              daemonKillInjectedAt = new Date().toISOString();
              recordHarnessEvent("chaos-daemon-kill", { pid, activeTurns });
            } catch (error) {
              recordHarnessEvent("chaos-daemon-kill-failed", {
                pid,
                activeTurns,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }),
        ),
        Effect.forkScoped,
      );
    }

    type SoakAdapter = {
      readonly openSession: (
        input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
      ) => Effect.Effect<
        ProviderAdapter.ProviderAdapterV2SessionRuntime,
        ProviderAdapter.ProviderAdapterV2Error
      >;
    };
    let adapter: SoakAdapter;
    if (cli.provider === "codex") {
      const settings = yield* decodeCodexSettings({ binaryPath: fixture.cli }).pipe(Effect.orDie);
      adapter = (yield* CodexAdapterV2.makeCodexAdapterV2({
        instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
        settings,
        environment,
        clientFactory: yield* Effect.serviceOption(CodexAdapterV2.CodexAppServerClientFactory).pipe(
          Effect.flatMap((service) =>
            Option.isSome(service)
              ? Effect.succeed(service.value)
              : Effect.die(new Error("missing codex app-server client factory")),
          ),
        ),
        digest: yield* Digest.Digest,
        fileSystem,
        idAllocator,
        serverConfig: yield* ServerConfig.ServerConfig,
      })) as unknown as SoakAdapter;
    } else {
      const settings = yield* decodeClaudeSettings({ binaryPath: fixture.cli }).pipe(Effect.orDie);
      adapter = (yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings,
        environment,
        attachmentsDir,
        fileSystem,
        path: pathService,
        random: secureRandom,
        idAllocator,
        queryRunner: yield* Effect.serviceOption(ClaudeAdapterV2.ClaudeAgentSdkQueryRunner).pipe(
          Effect.flatMap((service) =>
            Option.isSome(service)
              ? Effect.succeed(service.value)
              : Effect.die(new Error("missing claude query runner")),
          ),
        ),
      })) as unknown as SoakAdapter;
    }
    const providerDriver =
      cli.provider === "codex" ? CodexAdapterV2.CODEX_DRIVER_KIND : ClaudeAdapterV2.CLAUDE_PROVIDER;
    const providerInstanceId =
      cli.provider === "codex"
        ? CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID
        : ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID;

    const runSessionGeneration = (
      workerIndex: number,
      generation: number,
      workerDeadlinePerf: number,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          totals.sessionGenerations += 1;
          const workerId = `w${workerIndex}`;
          const generationId = `${workerId}-g${generation}`;
          const slowConsumer =
            cli.slowConsumerMs > 0 &&
            workerIndex === cli.maxConcurrency - 1 &&
            cli.maxConcurrency > 1;
          const rng = new SoakRandom(cli.seed + workerIndex * 1009 + generation * 9176);
          const threadId = ThreadId.make(`thread-soak-${process.pid}-${generationId}`);
          const providerSessionId = ProviderSessionId.make(
            `provider-session-soak-${process.pid}-${generationId}`,
          );
          const cwd = NodeFS.mkdtempSync(NodePath.join(workRoot, `${generationId}-`));
          const modelSelection = {
            instanceId: providerInstanceId,
            model: cli.provider === "codex" ? "gpt-5.4" : "claude-sonnet-4-6",
          } satisfies ModelSelection;
          const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd,
          });
          recordHarnessEvent("session-generation-start", {
            workerId,
            generation,
            providerSessionId,
            slowConsumer,
          });
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection,
            runtimePolicy,
          });
          const terminalWaiters = new Map<number, Deferred.Deferred<TurnTerminalEvent, unknown>>();
          const providerTurnIdWaiters = new Map<
            number,
            Deferred.Deferred<OrchestrationV2ProviderTurn["id"], never>
          >();
          const answeredControlRequests = new Set<string>();
          let controlRequestsObserved = 0;
          let controlResponsesObserved = 0;
          let eventsObserved = 0;
          let streamFailure: string | undefined;
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.gen(function* () {
                eventsObserved += 1;
                if (
                  cli.provider === "codex" &&
                  event.type === "runtime_request.updated" &&
                  event.runtimeRequest.kind === "user_input" &&
                  event.runtimeRequest.status === "pending"
                ) {
                  const requestId = String(event.runtimeRequest.id);
                  if (!answeredControlRequests.has(requestId)) {
                    answeredControlRequests.add(requestId);
                    controlRequestsObserved += 1;
                    const responseStartedPerf = performance.now();
                    recordHarnessEvent("control-roundtrip-request", {
                      workerId,
                      generation,
                      providerSessionId,
                      requestId,
                    });
                    yield* runtime
                      .respondToRuntimeRequest({
                        requestId: event.runtimeRequest.id,
                        answers: { "soak-control": ["yes"] },
                      })
                      .pipe(
                        Effect.tap(() =>
                          Effect.sync(() => {
                            controlResponsesObserved += 1;
                            recordHarnessEvent("control-roundtrip-response", {
                              workerId,
                              generation,
                              providerSessionId,
                              requestId,
                              responseMs: performance.now() - responseStartedPerf,
                            });
                          }),
                        ),
                        Effect.catch((error) =>
                          Effect.sync(() => {
                            recordHarnessEvent("control-roundtrip-error", {
                              workerId,
                              generation,
                              providerSessionId,
                              requestId,
                              error: String(error),
                            });
                          }),
                        ),
                      );
                  }
                }
                if (event.type === "provider_turn.updated") {
                  const waiter = providerTurnIdWaiters.get(event.providerTurn.ordinal);
                  if (waiter !== undefined) {
                    providerTurnIdWaiters.delete(event.providerTurn.ordinal);
                    yield* Deferred.succeed(waiter, event.providerTurn.id);
                  }
                }
                if (event.type === "turn.terminal") {
                  const waiter = terminalWaiters.get(event.runOrdinal);
                  if (waiter !== undefined) {
                    terminalWaiters.delete(event.runOrdinal);
                    yield* Deferred.succeed(waiter, event);
                  }
                }
                if (slowConsumer) yield* Effect.sleep(cli.slowConsumerMs);
              }),
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.gen(function* () {
                    streamFailure = Cause.pretty(cause);
                    yield* Effect.forEach(
                      [...terminalWaiters.values()],
                      (waiter) => Deferred.fail(waiter, Cause.squash(cause)),
                      { discard: true },
                    );
                  }),
            ),
            Effect.forkScoped,
          );

          // Codex provider sessions are long-lived across many turns; claude spawns query-scoped
          // processes, so its shorter generation target already exercises process churn.
          const generationTurnTarget = cli.provider === "codex" ? rng.int(18, 32) : rng.int(4, 8);
          let providerTurnOrdinal = 0;
          for (let localTurn = 1; localTurn <= generationTurnTarget; localTurn += 1) {
            const remainingMs = workerDeadlinePerf - performance.now();
            if (remainingMs < 8_000) break;
            let workload =
              generation === 1 && localTurn === 4
                ? "heavy"
                : generation === 1 && localTurn === 6
                  ? "burst"
                  : chooseWorkload(rng, generation * 100 + localTurn);
            if (remainingMs < turnReserveMs(workload)) {
              workload = remainingMs < 12_000 ? "light" : "medium";
            }
            if (remainingMs < turnReserveMs(workload)) break;
            providerTurnOrdinal += 1;
            totals.turnsStarted += 1;
            activeTurns += 1;
            const turnTag = `${generationId}-t${providerTurnOrdinal}-${Date.now().toString(36)}`;
            const attemptId = RunAttemptId.make(`attempt-${turnTag}`);
            const runId = RunId.make(`run-${turnTag}`);
            const rootNodeId = NodeId.make(`node-${turnTag}`);
            const messageId = MessageId.make(`message-${turnTag}`);
            // Claude reveals its native id deterministically before start; codex assigns one in
            // turn/start. The harness therefore waits by runOrdinal and learns the canonical
            // providerTurnId from provider_turn.updated before sending an interrupt.
            const providerTurnId = idAllocator.derive.providerTurn({
              driver: providerDriver,
              nativeTurnId: `turn:${attemptId}`,
            });
            const terminalWaiter = yield* Deferred.make<TurnTerminalEvent, unknown>();
            terminalWaiters.set(providerTurnOrdinal, terminalWaiter);
            const providerTurnIdWaiter = yield* Deferred.make<
              OrchestrationV2ProviderTurn["id"],
              never
            >();
            providerTurnIdWaiters.set(providerTurnOrdinal, providerTurnIdWaiter);
            const now = yield* DateTime.now;
            const appThread: OrchestrationV2AppThread = {
              createdBy: "user",
              creationSource: "web",
              id: threadId,
              projectId: ProjectId.make(`project-${generationId}`),
              title: `daemon-front soak ${generationId}`,
              providerInstanceId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: providerThread.id,
              lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            };
            // Medium and burst turns can finish inside the SDK's internal pipe
            // drain delay; interrupting only heavy turns avoids measuring a
            // harness race instead of abrupt mid-output cancellation.
            const interruptRequested =
              (cli.interruptRate > 0 && workerIndex === 0 && generation === 1 && localTurn === 4) ||
              (workload === "heavy" && rng.next() < cli.interruptRate);
            const eventsAtStart = eventsObserved;
            const controlRequestsAtStart = controlRequestsObserved;
            const controlRoundtrip = cli.provider === "codex" && localTurn % 5 === 3;
            const turnStartedPerf = performance.now();
            recordHarnessEvent("turn-start", {
              workerId,
              generation,
              turnOrdinal: providerTurnOrdinal,
              workload,
              providerSessionId,
              providerTurnIdHint: providerTurnId,
              interruptRequested,
              controlRoundtrip,
              slowConsumer,
            });
            yield* runtime.startTurn({
              appThread,
              threadId,
              runId,
              runOrdinal: providerTurnOrdinal,
              providerTurnOrdinal,
              attemptId,
              rootNodeId,
              providerThread,
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId,
                text: `daemon-front soak workload token: soak-workload=${workload}; soak-control=${controlRoundtrip ? 1 : 0}; turn ${turnTag}`,
                attachments: [],
              },
              modelSelection,
              runtimePolicy,
            });
            let interruptFiber: Fiber.Fiber<void, never> | undefined;
            if (interruptRequested) {
              totals.interruptsRequested += 1;
              const interruptDelayMs =
                workload === "heavy" ? rng.int(500, 1400) : rng.int(180, 800);
              interruptFiber = yield* Effect.sleep(interruptDelayMs).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    recordHarnessEvent("turn-interrupt-sent", {
                      workerId,
                      generation,
                      turnOrdinal: providerTurnOrdinal,
                      providerTurnId,
                    });
                  }),
                ),
                Effect.andThen(
                  Effect.gen(function* () {
                    const resolved = yield* Deferred.await(providerTurnIdWaiter).pipe(
                      Effect.timeoutOption(2_000),
                    );
                    if (Option.isNone(resolved)) {
                      recordHarnessEvent("turn-interrupt-error", {
                        workerId,
                        generation,
                        turnOrdinal: providerTurnOrdinal,
                        providerTurnId,
                        error: "providerTurnId was not observed before interrupt",
                      });
                      return;
                    }
                    const interruptInvokedPerf = performance.now();
                    yield* runtime
                      .interruptTurn({ providerThread, providerTurnId: resolved.value })
                      .pipe(
                        Effect.tap(() =>
                          Effect.sync(() => {
                            recordHarnessEvent("turn-interrupt-settled", {
                              workerId,
                              generation,
                              turnOrdinal: providerTurnOrdinal,
                              providerTurnId,
                              settleMs: performance.now() - interruptInvokedPerf,
                            });
                          }),
                        ),
                        Effect.catch((error) =>
                          Effect.sync(() => {
                            recordHarnessEvent("turn-interrupt-error", {
                              workerId,
                              generation,
                              turnOrdinal: providerTurnOrdinal,
                              providerTurnId,
                              error: error instanceof Error ? error.message : String(error),
                              errorDetail: serializeErrorChain(error),
                              failMs: performance.now() - interruptInvokedPerf,
                            });
                          }),
                        ),
                      );
                  }),
                ),
                Effect.forkScoped,
              );
            }
            const terminalExit = yield* Deferred.await(terminalWaiter).pipe(
              Effect.timeoutOption(turnTimeoutMs(workload, slowConsumer)),
              Effect.exit,
            );
            if (interruptFiber !== undefined) yield* Fiber.interrupt(interruptFiber);
            activeTurns = Math.max(0, activeTurns - 1);
            terminalWaiters.delete(providerTurnOrdinal);
            providerTurnIdWaiters.delete(providerTurnOrdinal);
            const turnDurationMs = performance.now() - turnStartedPerf;
            const terminal =
              Exit.isSuccess(terminalExit) && Option.isSome(terminalExit.value)
                ? terminalExit.value.value
                : undefined;
            const timedOut = Exit.isSuccess(terminalExit) && Option.isNone(terminalExit.value);
            const streamError = Exit.isFailure(terminalExit)
              ? Cause.pretty(terminalExit.cause)
              : streamFailure;
            const status = terminal?.status ?? (timedOut ? "timeout" : "stream-error");
            if (status === "completed") totals.turnsCompleted += 1;
            else if (status === "interrupted") totals.turnsInterrupted += 1;
            else if (status === "cancelled") totals.turnsCancelled += 1;
            else if (status === "timeout") totals.turnsTimedOut += 1;
            else if (status === "stream-error") totals.turnStreamErrors += 1;
            else totals.turnsFailed += 1;
            recordHarnessEvent("turn-end", {
              workerId,
              generation,
              turnOrdinal: providerTurnOrdinal,
              workload,
              providerSessionId,
              providerTurnIdHint: providerTurnId,
              ...(terminal === undefined ? {} : { providerTurnId: terminal.providerTurnId }),
              status,
              interruptRequested,
              slowConsumer,
              durationMs: turnDurationMs,
              eventsObserved: Math.max(0, eventsObserved - eventsAtStart),
              controlRoundtrips: Math.max(0, controlRequestsObserved - controlRequestsAtStart),
              controlResponses: controlResponsesObserved,
              ...(terminal?.failure == null ? {} : { failure: terminal.failure }),
              ...(streamError === undefined ? {} : { streamError }),
              chaosPhase: daemonKillInjectedAt !== undefined,
            });
            if (
              timedOut ||
              terminal === undefined ||
              terminal.status === "failed" ||
              terminal.status === "cancelled"
            ) {
              break;
            }
            const pauseMs = pauseAfterTurnMs(rng, workload);
            if (workerDeadlinePerf - performance.now() - pauseMs < 8_000) break;
            yield* Effect.sleep(pauseMs);
          }
          recordHarnessEvent("session-generation-end", {
            workerId,
            generation,
            providerSessionId,
            eventsObserved,
            controlRequestsObserved,
            controlResponsesObserved,
            streamFailure,
          });
        }),
      );

    const runWorkerLoop = Effect.fn("DaemonFrontSoak.runWorkerLoop")(function* (
      workerIndex: number,
    ) {
      const activationDelayMs = durationMs * workerIndex * 0.08;
      if (activationDelayMs > 0) yield* Effect.sleep(activationDelayMs);
      let generation = 0;
      while (performance.now() < deadlinePerf - 8_000) {
        generation += 1;
        yield* runSessionGeneration(workerIndex, generation, deadlinePerf).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              recordHarnessEvent("session-generation-error", {
                workerId: `w${workerIndex}`,
                generation,
                cause: Cause.pretty(cause),
              });
            }),
          ),
        );
        // A new thread/session is itself part of the workload. Leave a short
        // realistic gap even when the previous generation ended abruptly.
        yield* Effect.sleep(500 + ((workerIndex + generation) % 3) * 400);
      }
    });
    const runWorker = (workerIndex: number) =>
      runWorkerLoop(workerIndex).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            totals.workerErrors += 1;
            recordHarnessEvent("worker-error", {
              workerId: `w${workerIndex}`,
              cause: Cause.pretty(cause),
            });
          }),
        ),
      );

    yield* Effect.all(
      Array.from({ length: cli.maxConcurrency }, (_, workerIndex) => runWorker(workerIndex)),
      { concurrency: "unbounded", discard: true },
    );
    // Worker scopes close before this point, but query/process teardown and GC
    // are asynchronous. A short idle cooldown keeps the final memory sample from
    // measuring shutdown noise as if it were steady-state retained memory.
    if (cli.cooldownMs > 0) yield* Effect.sleep(cli.cooldownMs);
    yield* captureMetricsSample("final");
    yield* captureProcessSample("final");
    yield* Effect.sync(() => captureHeapSnapshot("final"));
  });

  let runError: string | undefined;
  try {
    // The whole soak is one Effect scope: scoped runtime/event/sampler/chaos
    // fibers are interrupted in reverse order when the workers finish.
    const providerProgram =
      cli.provider === "codex"
        ? program.pipe(Effect.provide(codexRunnerLayer(environment)))
        : program.pipe(Effect.provide(runnerLayer(environment)));
    await Effect.runPromise(
      providerProgram.pipe(
        Effect.provide(outerLayer),
        Effect.provide(evidenceLoggerLayer),
        Effect.scoped,
      ),
    );
  } catch (error) {
    runError = error instanceof Error ? (error.stack ?? error.message) : String(error);
    recordHarnessEvent("run-error", { error: runError });
  }

  const endedAt = new Date();
  recordHarnessEvent("run-end", { error: runError });
  writeJson(summaryPath, {
    schema: "stego-daemon-front-soak-summary/v1",
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationMs: endedAt.getTime() - startedAt.getTime(),
    configuredDurationMs: durationMs,
    outDir,
    pooldPath,
    runError,
    daemonKillInjectedAt,
    totals,
    artifacts: {
      runConfig: "run-config.json",
      harnessEvents: "harness-events.ndjson",
      effectLog: "effect-log.ndjson",
      processSamples: "process-samples.ndjson",
      metricSamples: "metric-samples.ndjson",
    },
  });

  if (!cli.keepWork) {
    rmRetry(fixture.directory);
    rmRetry(attachmentsDir);
    rmRetry(workRoot);
  }

  if (cli.report) {
    const report = NodeChildProcess.spawnSync(
      process.execPath,
      [reportScript, "--out-dir", outDir],
      {
        encoding: "utf8",
      },
    );
    if (report.stdout) process.stdout.write(report.stdout);
    if (report.stderr) process.stderr.write(report.stderr);
    if (report.status !== 0) {
      runError = `${runError ?? ""}\nreport generator exited ${report.status}`.trim();
    }
  }

  console.log(`daemon-front soak artifacts: ${outDir}`);
  if (runError !== undefined) throw new Error(runError);
}

const cli = parseCli(process.argv.slice(2));
await runSoak(cli);
