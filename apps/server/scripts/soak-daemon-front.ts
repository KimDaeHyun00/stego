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
  type ModelSelection,
  type OrchestrationV2AppThread,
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
import * as SecureRandom from "effect/crypto/SecureRandom";
import koffi from "koffi";

import * as ServerConfig from "../src/config.ts";
import * as Metrics from "../src/observability/Metrics.ts";
import * as ClaudeAdapterV2 from "../src/orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as PooldBinary from "../src/pool/PooldBinary.ts";
import * as PortScanner from "../src/preview/PortScanner.ts";
import * as ClaudeDaemonFrontProcess from "../src/provider/ClaudeDaemonFrontProcess.ts";

type WorkloadKind = "light" | "medium" | "heavy" | "burst";
type ProcessMode = "daemon-front" | "legacy";
type TurnTerminalEvent = Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }>;

interface Cli {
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
const fixtureSource = NodePath.join(
  repoRoot,
  "apps",
  "server",
  "src",
  "provider",
  "fixtures",
  "claude-scripted-cli.mjs",
);

const makeAsciiFixture = () => {
  const directory = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-soak-fixture-"),
  );
  const cli = NodePath.join(directory, "claude-scripted.mjs");
  NodeFS.copyFileSync(fixtureSource, cli);
  return { directory, cli };
};

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);
const SESSION_OUTCOMES = [
  "opened",
  "legacy_fallback_custom_spawner",
  "legacy_fallback_unavailable",
  "spawn_failed",
] as const;
const FATAL_REASONS = [
  "daemon_death",
  "protocol_error",
  "spawn_failure",
  "output_overflow",
  "stdin_gap",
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

const claudeProcessEnvironment = (pooldPath: string, processMode: ProcessMode) => ({
  ...process.env,
  STEGO_PROVCORE_CLAUDE_MODE: processMode === "daemon-front" ? "daemon-front" : "off",
  STEGO_POOLD_PATH: pooldPath,
  STEGO_SCRIPTED_CLAUDE_SCENARIO: "soak",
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
  if (!NodeFS.existsSync(fixtureSource))
    throw new Error(`missing scripted fixture: ${fixtureSource}`);
  if (!NodeFS.existsSync(reportScript))
    throw new Error(`missing report generator: ${reportScript}`);

  const fixture = makeAsciiFixture();
  const attachmentsDir = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-soak-attachments-"),
  );
  const workRoot = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-soak-work-"),
  );
  const environment = claudeProcessEnvironment(pooldPath, cli.processMode);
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
      note: "Realistic stream-json shapes include final assistant/result duplication, hot text/thinking deltas, dropped input_json/signature deltas, paced output, idle gaps, 1-4 concurrent workers, random interrupts, one slow event consumer, and one exact-PID daemon kill.",
    },
  });
  recordHarnessEvent("run-start", { pid: process.pid, pooldPath });

  const outerLayer = Layer.mergeAll(
    NodeServices.layer,
    PlatformNodeCrypto.layer,
    IdAllocator.layer,
    McpProviderSessions.layer,
  );

  const program = Effect.gen(function* () {
    const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner;
    const daemonFront = yield* ClaudeDaemonFrontProcess.ClaudeDaemonFrontProcess;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* EffectPath.Path;
    const secureRandom = yield* SecureRandom.SecureRandom;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;

    const readMetricsSnapshot = Effect.gen(function* () {
      const sessions: Record<string, number> = {};
      for (const outcome of SESSION_OUTCOMES) {
        sessions[outcome] = yield* counterCount(Metrics.provcoreDaemonfrontSessionsTotal, {
          outcome,
        });
      }
      const fatal: Record<string, number> = {};
      for (const reason of FATAL_REASONS) {
        fatal[reason] = yield* counterCount(Metrics.provcoreDaemonfrontFatalTotal, { reason });
      }
      const bytes: Record<string, number> = {};
      for (const direction of BYTE_DIRECTIONS) {
        bytes[direction] = yield* counterCount(Metrics.provcoreDaemonfrontBytesTotal, {
          direction,
        });
      }
      return {
        sessions,
        fatal,
        bytes,
        creditStalls: yield* counterCount(Metrics.provcoreDaemonfrontCreditStallTotal, {}),
        duration: yield* Metric.value(Metrics.provcoreDaemonfrontSessionDurationMs),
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
      const daemonPidOption = yield* daemonFront.daemonPid;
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
            const pidOption = yield* daemonFront.daemonPid;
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

    const settings = yield* decodeClaudeSettings({ binaryPath: fixture.cli }).pipe(Effect.orDie);
    const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
      instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      settings,
      environment,
      attachmentsDir,
      fileSystem,
      path: pathService,
      random: secureRandom,
      idAllocator,
      queryRunner: runner,
    });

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
            instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
            model: "claude-sonnet-4-6",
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
          const terminalWaiters = new Map<string, Deferred.Deferred<TurnTerminalEvent, unknown>>();
          let eventsObserved = 0;
          let streamFailure: string | undefined;
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.gen(function* () {
                eventsObserved += 1;
                if (event.type === "turn.terminal") {
                  const waiter = terminalWaiters.get(event.providerTurnId);
                  if (waiter !== undefined) {
                    terminalWaiters.delete(event.providerTurnId);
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

          const generationTurnTarget = rng.int(4, 8);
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
            const providerTurnId = idAllocator.derive.providerTurn({
              driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
              nativeTurnId: `turn:${attemptId}`,
            });
            const terminalWaiter = yield* Deferred.make<TurnTerminalEvent, unknown>();
            terminalWaiters.set(providerTurnId, terminalWaiter);
            const now = yield* DateTime.now;
            const appThread: OrchestrationV2AppThread = {
              createdBy: "user",
              creationSource: "web",
              id: threadId,
              projectId: ProjectId.make(`project-${generationId}`),
              title: `daemon-front soak ${generationId}`,
              providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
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
            const turnStartedPerf = performance.now();
            recordHarnessEvent("turn-start", {
              workerId,
              generation,
              turnOrdinal: providerTurnOrdinal,
              workload,
              providerSessionId,
              providerTurnId,
              interruptRequested,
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
                text: `daemon-front soak workload token: soak-workload=${workload}; turn ${turnTag}`,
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
                  runtime.interruptTurn({ providerThread, providerTurnId }).pipe(
                    Effect.catch((error) =>
                      Effect.sync(() => {
                        recordHarnessEvent("turn-interrupt-error", {
                          workerId,
                          generation,
                          turnOrdinal: providerTurnOrdinal,
                          providerTurnId,
                          error: String(error),
                        });
                      }),
                    ),
                  ),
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
            terminalWaiters.delete(providerTurnId);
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
              providerTurnId,
              status,
              interruptRequested,
              slowConsumer,
              durationMs: turnDurationMs,
              eventsObserved: Math.max(0, eventsObserved - eventsAtStart),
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
  }).pipe(Effect.provide(runnerLayer(environment)));

  let runError: string | undefined;
  try {
    // The whole soak is one Effect scope: scoped runtime/event/sampler/chaos
    // fibers are interrupted in reverse order when the workers finish.
    await Effect.runPromise(
      program.pipe(Effect.provide(outerLayer), Effect.provide(evidenceLoggerLayer), Effect.scoped),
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
