#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalConsoleInEffect:off globalDate:off globalJsonInEffect:off effectFnOpportunity:off missingReturnYieldStar:off anyUnknownInErrorContext:off -- a measurement script driving real files and processes.
// oxlint-disable stego/no-global-process-runtime -- standalone benchmark orchestration runs before/independent of the Effect runtime.
// Measures the production UsageService pipeline end to end in legacy TypeScript mode and
// daemon mode. The parent process prepares byte-identical corpus copies and each measured
// run is a fresh child process, so process CPU and peak memory are not shared across modes.
//
//   node apps/server/scripts/bench-usage-domain.ts <corpus-dir> [--provider claude|codex]
//     [--iterations N] [--queries N] [--out results.json] [--keep-work]
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  UsageDay,
  type UsageSummary,
  type UsageSummaryInput,
} from "@stego-dev/contracts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as CursorAccountReader from "@stego-dev/provider-cursor/server/CursorAccountReader";
import * as CursorUsageAccounts from "@stego-dev/provider-cursor/server/CursorUsageAccounts";
import * as MuseSdkHome from "@stego-dev/provider-muse/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import koffi from "koffi";

import * as ServerConfig from "../src/config.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import * as Sqlite from "../src/persistence/Sqlite.ts";
import * as ServerSecretStore from "../src/auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../src/background/BackgroundPolicy.ts";
import * as CodexUsageHistory from "../src/usage/CodexUsageHistory.ts";
import * as UsageService from "../src/usage/UsageService.ts";
import * as AntigravityUsage from "../src/provider/Drivers/AntigravityUsage.ts";
import * as ProviderHostLive from "../src/provider/ProviderHostLive.ts";

type Provider = "claude" | "codex";
type Mode = "legacy" | "daemon";

const CORPUS_MTIME = new Date("2026-08-05T12:00:00.000Z");
const DELTA_MTIME = new Date("2026-08-06T12:00:00.000Z");
const BASE_INPUT: UsageSummaryInput = {
  timeZone: "UTC",
  sinceDay: UsageDay.make("2026-08-01"),
  untilDay: UsageDay.make("2026-08-06"),
};
const HOT_MAX_STALE_MS = 60_000;
const QUERY_WARMUP_UNTIL = UsageDay.make("2026-08-05");
const QUERY_FIRST_UNTIL_DAY = 7;
const USAGE_WORKER_SCHEMA = "stego-usage-domain-bench-worker/v1";
const PARENT_SCHEMA = "stego-usage-domain-bench/v1";

const rate = (input: number, output: number) => ({
  input_cost_per_token: input,
  output_cost_per_token: output,
  cache_read_input_token_cost: input / 10,
  cache_creation_input_token_cost: input * 1.25,
  cache_creation_input_token_cost_above_1hr: input * 2,
  input_cost_per_token_priority: input * 2,
  output_cost_per_token_priority: output * 2,
  cache_read_input_token_cost_priority: input / 5,
  cache_creation_input_token_cost_priority: input * 2.5,
  input_cost_per_token_ultrafast: input * 4,
  output_cost_per_token_ultrafast: output * 4,
  cache_read_input_token_cost_ultrafast: input / 2,
  cache_creation_input_token_cost_ultrafast: input * 5,
});

// Small, deterministic LiteLLM-shaped rates. Keeping this table tiny isolates the transcript
// pipeline from network fetch and from the multi-megabyte real pricing document.
const RATES_DOCUMENT = {
  "claude-sonnet-4-6": rate(3e-6, 15e-6),
  "claude-opus-4-5": rate(15e-6, 75e-6),
  "claude-haiku-4-5": rate(1e-6, 5e-6),
  "gpt-6-sol": rate(2e-6, 8e-6),
  "gpt-6-astra": rate(4e-6, 16e-6),
  "gpt-6-luna": rate(1e-6, 4e-6),
} as const;

interface Cli {
  readonly corpusDir?: string | undefined;
  readonly provider: Provider;
  readonly iterations: number;
  readonly queries: number;
  readonly cachedQueries: number;
  readonly out: string;
  readonly keepWork: boolean;
  readonly worker: boolean;
  readonly mode?: Mode | undefined;
  readonly home?: string | undefined;
  readonly baseDir?: string | undefined;
  readonly deltaDir?: string | undefined;
  readonly resultOut?: string | undefined;
}

function usage(): never {
  console.error(
    "usage: node apps/server/scripts/bench-usage-domain.ts <corpus-dir> [--provider claude|codex] [--iterations N] [--queries N] [--out results.json] [--keep-work]",
  );
  process.exit(2);
}

function parseCli(argv: readonly string[]): Cli {
  const positional: string[] = [];
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    if (arg === "--worker" || arg === "--keep-work") {
      flags.add(arg);
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) usage();
    values.set(arg, value);
    index += 1;
  }
  const providerValue =
    values.get("--provider") ?? (positional[0]?.includes("codex") ? "codex" : "claude");
  if (providerValue !== "claude" && providerValue !== "codex") usage();
  const mode = values.get("--mode");
  if (mode !== undefined && mode !== "legacy" && mode !== "daemon") usage();
  const iterations = Number(values.get("--iterations") ?? "3");
  const queries = Number(values.get("--queries") ?? "24");
  const cachedQueries = Number(values.get("--cached-queries") ?? "10");
  if (!Number.isInteger(iterations) || iterations < 1) usage();
  if (!Number.isInteger(queries) || queries < 1) usage();
  if (!Number.isInteger(cachedQueries) || cachedQueries < 1) usage();
  return {
    corpusDir: positional[0],
    provider: providerValue,
    iterations,
    queries,
    cachedQueries,
    out: values.get("--out") ?? "bench-usage-domain-results.json",
    keepWork: flags.has("--keep-work"),
    worker: flags.has("--worker"),
    mode,
    home: values.get("--home"),
    baseDir: values.get("--base-dir"),
    deltaDir: values.get("--delta-dir"),
    resultOut: values.get("--result-out"),
  };
}

const cli = parseCli(process.argv.slice(2));

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

const mib = (bytes: number) => bytes / (1024 * 1024);
const ms = (microseconds: number) => microseconds / 1000;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

const sha256 = (value: string | Buffer) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

async function hashCorpus(files: readonly string[]): Promise<string> {
  const hash = NodeCrypto.createHash("sha256");
  for (const file of files) {
    hash.update(NodePath.basename(file));
    hash.update("\0");
    hash.update(await NodeFSP.readFile(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

// Windows process accounting. Koffi is already a server dependency; using it here avoids
// sampling shells or killing/querying processes by name. Null means unsupported or the
// process is absent, never zero-filled silently.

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
      // PROCESS_QUERY_LIMITED_INFORMATION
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

function probeProcess(pid: number): ProcessProbe | null {
  if (windowsProbe !== null) return windowsProbe(pid);
  if (pid !== process.pid) return null;
  const rss = process.memoryUsage().rss;
  return { userMs: 0, systemMs: 0, workingSetBytes: rss, peakWorkingSetBytes: rss };
}

interface MeasurementEnd {
  readonly wallMs: number;
  readonly serverUserCpuMs: number;
  readonly serverSystemCpuMs: number;
  readonly serverCpuMs: number;
  readonly daemonUserCpuMs: number | null;
  readonly daemonSystemCpuMs: number | null;
  readonly daemonCpuMs: number | null;
  readonly totalCpuMs: number | null;
  readonly serverWorkingSetBytes: number;
  readonly serverPeakWorkingSetBytes: number;
  readonly daemonPid?: number;
  readonly daemonWorkingSetBytes?: number;
  readonly daemonPeakWorkingSetBytes?: number;
}

interface MeasurementStart {
  readonly wall: number;
  readonly cpu: NodeJS.CpuUsage;
  readonly daemonPid?: number | undefined;
  readonly daemon: ProcessProbe | null;
}

const spawnedPooldPids: number[] = [];
interface SpawnedPooldHandle {
  readonly kill: () => Effect.Effect<unknown, unknown>;
}
const spawnedPooldHandles: SpawnedPooldHandle[] = [];
const latestDaemonPid = () => spawnedPooldPids.at(-1);

function beginMeasurement(): MeasurementStart {
  const daemonPid = latestDaemonPid();
  return {
    wall: performance.now(),
    cpu: process.cpuUsage(),
    daemonPid,
    daemon: daemonPid === undefined ? null : probeProcess(daemonPid),
  };
}

function endMeasurement(start: MeasurementStart): MeasurementEnd {
  const wallMs = performance.now() - start.wall;
  const cpu = process.cpuUsage(start.cpu);
  const serverUserCpuMs = ms(cpu.user);
  const serverSystemCpuMs = ms(cpu.system);
  const serverCpuMs = serverUserCpuMs + serverSystemCpuMs;
  const daemonPid = latestDaemonPid();
  const daemonEnd = daemonPid === undefined ? null : probeProcess(daemonPid);
  const daemonStart =
    daemonPid !== undefined && daemonPid === start.daemonPid ? start.daemon : null;
  const daemonUserCpuMs = daemonEnd === null ? null : daemonEnd.userMs - (daemonStart?.userMs ?? 0);
  const daemonSystemCpuMs =
    daemonEnd === null ? null : daemonEnd.systemMs - (daemonStart?.systemMs ?? 0);
  const daemonCpuMs =
    daemonUserCpuMs === null || daemonSystemCpuMs === null
      ? null
      : daemonUserCpuMs + daemonSystemCpuMs;
  const self = probeProcess(process.pid) ?? {
    userMs: 0,
    systemMs: 0,
    workingSetBytes: process.memoryUsage().rss,
    peakWorkingSetBytes: process.memoryUsage().rss,
  };
  return {
    wallMs,
    serverUserCpuMs,
    serverSystemCpuMs,
    serverCpuMs,
    daemonUserCpuMs,
    daemonSystemCpuMs,
    daemonCpuMs,
    totalCpuMs: daemonCpuMs === null ? null : serverCpuMs + daemonCpuMs,
    serverWorkingSetBytes: self.workingSetBytes,
    serverPeakWorkingSetBytes: self.peakWorkingSetBytes,
    ...(daemonPid === undefined ? {} : { daemonPid }),
    ...(daemonEnd === null
      ? {}
      : {
          daemonWorkingSetBytes: daemonEnd.workingSetBytes,
          daemonPeakWorkingSetBytes: daemonEnd.peakWorkingSetBytes,
        }),
  };
}

// Deterministic incremental input generation

let randomState = 0x5eed;
function randomInt(limit: number): number {
  randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
  return randomState % limit;
}

const WORDS =
  "usage transcript cache parser tokens session model ledger request response streaming mutation snapshot vector billing provider".split(
    " ",
  );
function words(count: number): string {
  return Array.from({ length: count }, () => WORDS[randomInt(WORDS.length)]).join(" ");
}

function iso(msSinceEpoch: number): string {
  return new Date(msSinceEpoch).toISOString();
}

const compact = (value: unknown) => `${JSON.stringify(value)}\n`;
const DELTA_BASE_MS = Date.parse("2026-08-03T12:00:00.000Z");

function claudeAssistant(options: {
  readonly session: string;
  readonly id: string;
  readonly output: number;
  readonly timestampMs: number;
  readonly copy: number;
}): string {
  const usage = {
    input_tokens: 20 + randomInt(60),
    cache_read_input_tokens: 10_000 + randomInt(70_000),
    cache_creation_input_tokens: 100 + randomInt(1000),
    output_tokens: options.output,
  };
  return compact({
    type: "assistant",
    timestamp: iso(options.timestampMs + options.copy * 90),
    sessionId: options.session,
    requestId: `req_${options.id}`,
    cwd: "/workspaces/bench",
    uuid: `uuid-${options.id}-${options.copy}`,
    costUSD: 0.01 + randomInt(500) / 10_000,
    message: {
      id: `msg_${options.id}`,
      type: "message",
      role: "assistant",
      model: ["claude-sonnet-4-6", "claude-opus-4-5", "claude-haiku-4-5"][randomInt(3)],
      content: [{ type: "text", text: words(55 + randomInt(80)) }],
      stop_reason: options.copy === 1 ? "end_turn" : null,
      usage,
    },
  });
}

function claudeDeltaLines(session: string, turns: number, startIndex: number): string {
  let output = "";
  for (let turn = 0; turn < turns; turn += 1) {
    const at = DELTA_BASE_MS + (startIndex + turn) * 5000;
    output += compact({
      type: "user",
      timestamp: iso(at),
      sessionId: session,
      message: { role: "user", content: words(45 + randomInt(60)) },
    });
    const finalOutput = 50 + randomInt(300);
    for (let copy = 0; copy < 2; copy += 1) {
      output += claudeAssistant({
        session,
        id: `delta_${startIndex}_${turn}`,
        output: Math.max(1, Math.round((finalOutput * (copy + 1)) / 2)),
        timestampMs: at + 100,
        copy,
      });
    }
  }
  return output;
}

function codexUsage(
  input: number,
  cached: number,
  write: number,
  output: number,
  reasoning: number,
) {
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    cache_write_input_tokens: write,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
    total_tokens: input + output,
  };
}

function codexTokenLine(
  timestampMs: number,
  last: Record<string, number>,
  total: Record<string, number>,
) {
  return compact({
    type: "event_msg",
    timestamp: iso(timestampMs),
    payload: { type: "token_count", info: { last_token_usage: last, total_token_usage: total } },
  });
}

function emptyCodexUsage() {
  return codexUsage(0, 0, 0, 0, 0);
}

function addCodexUsage(left: Record<string, number>, right: Record<string, number>) {
  return Object.fromEntries(Object.keys(left).map((key) => [key, left[key]! + right[key]!]));
}

function lastCodexCumulative(contents: string): {
  total: Record<string, number>;
  timestampMs: number;
} {
  let total = emptyCodexUsage() as Record<string, number>;
  let timestampMs = DELTA_BASE_MS;
  for (const line of contents.split("\n")) {
    if (!line.includes('"token_count"')) continue;
    try {
      const row = JSON.parse(line) as {
        timestamp?: string;
        payload?: { info?: { total_token_usage?: Record<string, number> } };
      };
      const candidate = row.payload?.info?.total_token_usage;
      if (candidate !== undefined) total = { ...candidate };
      if (row.timestamp !== undefined)
        timestampMs = Math.max(timestampMs, Date.parse(row.timestamp));
    } catch {
      // The corpus itself is valid; malformed noise would simply leave the previous snapshot.
    }
  }
  return { total, timestampMs };
}

function codexAppendDelta(existingContents: string): string {
  const { total: initial, timestampMs } = lastCodexCumulative(existingContents);
  let total = initial;
  let output = compact({
    type: "turn_context",
    timestamp: iso(timestampMs + 500),
    payload: { type: "turn_context", model: "gpt-6-sol", turn_id: "turn-delta-append" },
  });
  for (let index = 0; index < 12; index += 1) {
    const input = 50 + randomInt(150);
    const cached = randomInt(Math.floor(input / 2));
    const write = randomInt(input - cached);
    const out = 10 + randomInt(70);
    const last = codexUsage(input, cached, write, out, randomInt(Math.floor(out / 2)));
    total = addCodexUsage(total, last as Record<string, number>);
    output += codexTokenLine(
      timestampMs + 1000 + index * 500,
      last as Record<string, number>,
      total,
    );
  }
  return output;
}

function codexNewSessionDelta(): string {
  const session = "bench-codex-incremental-new";
  let total = emptyCodexUsage() as Record<string, number>;
  let output = compact({
    type: "session_meta",
    timestamp: iso(DELTA_BASE_MS),
    payload: { type: "session_meta", id: session, model_provider: "openai" },
  });
  output += compact({
    type: "turn_context",
    timestamp: iso(DELTA_BASE_MS + 100),
    payload: { type: "turn_context", model: "gpt-6-astra", turn_id: "turn-delta-new" },
  });
  for (let index = 0; index < 120; index += 1) {
    const at = DELTA_BASE_MS + 1000 + index * 1000;
    output += compact({
      type: "response_item",
      timestamp: iso(at),
      payload: { type: "message", role: "assistant", content: words(70 + randomInt(100)) },
    });
    const input = 40 + randomInt(180);
    const cached = randomInt(Math.floor(input / 2));
    const write = randomInt(input - cached);
    const out = 8 + randomInt(80);
    const last = codexUsage(input, cached, write, out, randomInt(Math.floor(out / 2)));
    total = addCodexUsage(total, last as Record<string, number>);
    output += codexTokenLine(at + 100, last as Record<string, number>, total);
  }
  return output;
}

async function writeDelta(corpusDir: string, provider: Provider, deltaDir: string): Promise<void> {
  await NodeFSP.mkdir(deltaDir, { recursive: true });
  const firstFile = NodePath.join(corpusDir, "session_0000.jsonl");
  const append =
    provider === "claude"
      ? claudeDeltaLines("bench-claude-0000", 8, 0)
      : codexAppendDelta(await NodeFSP.readFile(firstFile, "utf8"));
  const newSession =
    provider === "claude"
      ? claudeDeltaLines("bench-claude-incremental-new", 48, 100)
      : codexNewSessionDelta();
  await NodeFSP.writeFile(NodePath.join(deltaDir, "append.txt"), append);
  await NodeFSP.writeFile(NodePath.join(deltaDir, "new-session.jsonl"), newSession);
  await NodeFSP.writeFile(
    NodePath.join(deltaDir, "metadata.json"),
    JSON.stringify(
      {
        provider,
        appendTarget: "session_0000.jsonl",
        appendBytes: Buffer.byteLength(append),
        newSessionBytes: Buffer.byteLength(newSession),
      },
      null,
      2,
    ),
  );
}

// Parent-side corpus arrangement and process orchestration

function corpusFiles(corpusDir: string): string[] {
  return NodeFS.readdirSync(corpusDir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .map((name) => NodePath.join(corpusDir, name));
}

function transcriptRoot(home: string, provider: Provider): string {
  return provider === "claude"
    ? NodePath.join(home, "claude", "projects", "bench")
    : NodePath.join(home, "codex", "sessions");
}

async function arrangeCorpus(corpusDir: string, provider: Provider, home: string): Promise<void> {
  const target = transcriptRoot(home, provider);
  await NodeFSP.mkdir(target, { recursive: true });
  await Promise.all(
    corpusFiles(corpusDir).map(async (file) => {
      const destination = NodePath.join(target, NodePath.basename(file));
      await NodeFSP.copyFile(file, destination);
      await NodeFSP.utimes(destination, CORPUS_MTIME, CORPUS_MTIME);
    }),
  );
}

async function prepareRates(baseDir: string): Promise<void> {
  const stateDir = NodePath.join(baseDir, "userdata");
  await NodeFSP.mkdir(stateDir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(stateDir, "usage-model-rates.json"),
    JSON.stringify({ fetchedAtMs: Date.now(), document: RATES_DOCUMENT }),
  );
}

interface WorkerRunResult {
  readonly schema: string;
  readonly provider: Provider;
  readonly mode: Mode;
  readonly warmup: boolean;
  readonly daemonSpawnCount: number;
  readonly cold: PhaseResult;
  readonly incremental: PhaseResult;
  readonly queryCached: QueryPhaseResult;
  readonly queryAggregate: QueryPhaseResult;
  readonly finalServerProbe: ProcessProbe | null;
  readonly finalDaemonProbe: ProcessProbe | null;
}

interface PhaseResult {
  readonly result: MeasurementEnd;
  readonly settled: MeasurementEnd;
  readonly summaryScanDurationMs: number;
  readonly fingerprint: string;
  readonly revision?: string;
  readonly facts: unknown;
}

interface QueryPhaseResult {
  readonly count: number;
  readonly perQueryWallMs: readonly number[];
  readonly scanDurationMs: readonly number[];
  readonly fingerprints: readonly string[];
  readonly revisions: readonly string[];
  readonly total: MeasurementEnd;
  readonly settled: MeasurementEnd;
}

async function runWorkerProcess(input: {
  readonly scriptPath: string;
  readonly serverCwd: string;
  readonly provider: Provider;
  readonly mode: Mode;
  readonly iteration: number;
  readonly warmup: boolean;
  readonly runDir: string;
  readonly corpusDir: string;
  readonly deltaDir: string;
  readonly queries: number;
  readonly cachedQueries: number;
}): Promise<WorkerRunResult> {
  const home = NodePath.join(input.runDir, "home");
  const baseDir = NodePath.join(input.runDir, "state-base");
  const resultOut = NodePath.join(input.runDir, "worker-result.json");
  await NodeFSP.mkdir(input.runDir, { recursive: true });
  await arrangeCorpus(input.corpusDir, input.provider, home);
  await prepareRates(baseDir);
  const args = [
    input.scriptPath,
    "--worker",
    "--provider",
    input.provider,
    "--mode",
    input.mode,
    "--home",
    home,
    "--base-dir",
    baseDir,
    "--delta-dir",
    input.deltaDir,
    "--result-out",
    resultOut,
    "--queries",
    String(input.queries),
    "--cached-queries",
    String(input.cachedQueries),
  ];
  const child = NodeChildProcess.spawn(process.execPath, args, {
    cwd: input.serverCwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NO_COLOR: "1" },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const status = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });
  if (status !== 0) {
    throw new Error(
      `${input.mode} worker ${input.iteration} exited ${status}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
    );
  }
  const result = JSON.parse(await NodeFSP.readFile(resultOut, "utf8")) as WorkerRunResult;
  return { ...result, warmup: input.warmup };
}

interface Stats {
  readonly median: number;
  readonly min: number;
  readonly max: number;
  readonly values: readonly number[];
}

function stats(values: readonly number[]): Stats {
  return { median: median(values), min: Math.min(...values), max: Math.max(...values), values };
}

function nullableStats(values: readonly (number | null)[]): Stats | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length === values.length && present.length > 0 ? stats(present) : null;
}

function queryPerQuery(
  result: QueryPhaseResult,
  field: "wallMs" | "serverCpuMs" | "daemonCpuMs" | "totalCpuMs",
) {
  const total = result.total[field];
  return total === null ? null : total / result.count;
}

function summarizePhase(runs: readonly WorkerRunResult[], phase: "cold" | "incremental") {
  const rows = runs.map((run) => run[phase].result);
  const settledRows = runs.map((run) => run[phase].settled);
  return {
    wallMs: stats(rows.map((row) => row.wallMs)),
    serverCpuMs: stats(rows.map((row) => row.serverCpuMs)),
    daemonCpuMs: nullableStats(rows.map((row) => row.daemonCpuMs)),
    totalCpuMs: nullableStats(rows.map((row) => row.totalCpuMs)),
    settledServerCpuMs: stats(settledRows.map((row) => row.serverCpuMs)),
    settledDaemonCpuMs: nullableStats(settledRows.map((row) => row.daemonCpuMs)),
    settledTotalCpuMs: nullableStats(settledRows.map((row) => row.totalCpuMs)),
    serverPeakWorkingSetBytes: stats(rows.map((row) => row.serverPeakWorkingSetBytes)),
    daemonPeakWorkingSetBytes: stats(
      rows.flatMap((row) =>
        row.daemonPeakWorkingSetBytes === undefined ? [] : [row.daemonPeakWorkingSetBytes],
      ),
    ),
  };
}

function summarizeQuery(runs: readonly WorkerRunResult[], phase: "queryCached" | "queryAggregate") {
  const rows = runs.map((run) => run[phase]);
  const values = (field: "wallMs" | "serverCpuMs" | "daemonCpuMs" | "totalCpuMs") =>
    rows.map((row) => queryPerQuery(row, field));
  return {
    wallMs: stats(values("wallMs").filter((value): value is number => value !== null)),
    serverCpuMs: stats(values("serverCpuMs").filter((value): value is number => value !== null)),
    daemonCpuMs: nullableStats(values("daemonCpuMs")),
    totalCpuMs: nullableStats(values("totalCpuMs")),
    queryCount: rows[0]?.count ?? 0,
  };
}

const formatStats = (value: Stats | null, digits = 1) =>
  value === null
    ? "n/a"
    : `${value.median.toFixed(digits)} [${value.values.map((item) => item.toFixed(digits)).join(", ")}]`;

async function runParent(cli: Cli): Promise<void> {
  if (cli.corpusDir === undefined || !NodeFS.existsSync(cli.corpusDir)) usage();
  const corpusDir = NodePath.resolve(cli.corpusDir);
  const files = corpusFiles(corpusDir);
  if (files.length === 0) throw new Error(`no .jsonl files in ${corpusDir}`);
  const scriptPath = NodeURL.fileURLToPath(import.meta.url);
  const serverCwd = NodePath.dirname(scriptPath).replace(/[\\/]scripts$/, "");
  const repoRoot = NodePath.resolve(serverCwd, "../..");
  const outPath = NodePath.resolve(cli.out);
  const artifactRoot = NodePath.dirname(outPath);
  const workRoot = NodePath.join(artifactRoot, `work-${cli.provider}-${process.pid}`);
  const deltaDir = NodePath.join(workRoot, "delta");
  await NodeFSP.mkdir(artifactRoot, { recursive: true });
  await writeDelta(corpusDir, cli.provider, deltaDir);
  const deltaMetadata = JSON.parse(
    await NodeFSP.readFile(NodePath.join(deltaDir, "metadata.json"), "utf8"),
  );

  const corpusBytes = files.reduce((sum, file) => sum + NodeFS.statSync(file).size, 0);
  const corpusHash = await hashCorpus(files);
  const commit = NodeChildProcess.execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const dirty = NodeChildProcess.execFileSync("git", ["-C", repoRoot, "status", "--short"], {
    encoding: "utf8",
  }).trim();
  const commandLine = [
    "node",
    NodePath.relative(process.cwd(), scriptPath) || scriptPath,
    corpusDir,
    "--provider",
    cli.provider,
    "--iterations",
    String(cli.iterations),
    "--queries",
    String(cli.queries),
    "--out",
    outPath,
  ].join(" ");

  const runs: WorkerRunResult[] = [];
  const warmups: WorkerRunResult[] = [];
  const startedAt = new Date().toISOString();
  try {
    for (const mode of ["legacy", "daemon"] as const) {
      warmups.push(
        await runWorkerProcess({
          scriptPath,
          serverCwd,
          provider: cli.provider,
          mode,
          iteration: -1,
          warmup: true,
          runDir: NodePath.join(workRoot, `warmup-${mode}`),
          corpusDir,
          deltaDir,
          queries: cli.queries,
          cachedQueries: cli.cachedQueries,
        }),
      );
    }
    for (let iteration = 0; iteration < cli.iterations; iteration += 1) {
      for (const mode of ["legacy", "daemon"] as const) {
        const run = await runWorkerProcess({
          scriptPath,
          serverCwd,
          provider: cli.provider,
          mode,
          iteration,
          warmup: false,
          runDir: NodePath.join(workRoot, `run-${iteration}-${mode}`),
          corpusDir,
          deltaDir,
          queries: cli.queries,
          cachedQueries: cli.cachedQueries,
        });
        runs.push(run);
        console.log(
          `${cli.provider} ${mode} ${iteration + 1}/${cli.iterations}: cold ${run.cold.result.wallMs.toFixed(1)} ms, incremental ${run.incremental.result.wallMs.toFixed(1)} ms, aggregate/query ${(run.queryAggregate.total.wallMs / run.queryAggregate.count).toFixed(2)} ms`,
        );
      }
    }
  } finally {
    if (!cli.keepWork) {
      await NodeFSP.rm(workRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  const timedLegacy = runs.filter((run) => run.mode === "legacy");
  const timedDaemon = runs.filter((run) => run.mode === "daemon");
  const compareFingerprints = (phase: "cold" | "incremental") =>
    timedLegacy.length === timedDaemon.length &&
    timedLegacy.every(
      (run, index) => run[phase].fingerprint === timedDaemon[index]?.[phase].fingerprint,
    );
  const compareQueries = timedLegacy.every(
    (run, index) =>
      canonicalJson(run.queryAggregate.fingerprints) ===
        canonicalJson(timedDaemon[index]?.queryAggregate.fingerprints) &&
      canonicalJson(run.queryCached.fingerprints) ===
        canonicalJson(timedDaemon[index]?.queryCached.fingerprints),
  );
  const parity =
    compareFingerprints("cold") && compareFingerprints("incremental") && compareQueries;

  const summary = {
    legacy: {
      cold: summarizePhase(timedLegacy, "cold"),
      incremental: summarizePhase(timedLegacy, "incremental"),
      queryCached: summarizeQuery(timedLegacy, "queryCached"),
      queryAggregate: summarizeQuery(timedLegacy, "queryAggregate"),
    },
    daemon: {
      cold: summarizePhase(timedDaemon, "cold"),
      incremental: summarizePhase(timedDaemon, "incremental"),
      queryCached: summarizeQuery(timedDaemon, "queryCached"),
      queryAggregate: summarizeQuery(timedDaemon, "queryAggregate"),
    },
    speedup: {
      coldWall:
        summarizePhase(timedLegacy, "cold").wallMs.median /
        summarizePhase(timedDaemon, "cold").wallMs.median,
      incrementalWall:
        summarizePhase(timedLegacy, "incremental").wallMs.median /
        summarizePhase(timedDaemon, "incremental").wallMs.median,
      queryAggregateWall:
        summarizeQuery(timedLegacy, "queryAggregate").wallMs.median /
        summarizeQuery(timedDaemon, "queryAggregate").wallMs.median,
      coldTotalCpu:
        (summarizePhase(timedLegacy, "cold").totalCpuMs?.median ?? NaN) /
        (summarizePhase(timedDaemon, "cold").totalCpuMs?.median ?? NaN),
      incrementalTotalCpu:
        (summarizePhase(timedLegacy, "incremental").totalCpuMs?.median ?? NaN) /
        (summarizePhase(timedDaemon, "incremental").totalCpuMs?.median ?? NaN),
      queryAggregateTotalCpu:
        (summarizeQuery(timedLegacy, "queryAggregate").totalCpuMs?.median ?? NaN) /
        (summarizeQuery(timedDaemon, "queryAggregate").totalCpuMs?.median ?? NaN),
    },
  };

  const machineCpus = NodeOS.cpus();
  const output = {
    schema: PARENT_SCHEMA,
    startedAt,
    finishedAt: new Date().toISOString(),
    commandLine,
    commit,
    gitDirtyAtStart: dirty,
    provider: cli.provider,
    iterations: cli.iterations,
    warmupRunsPerMode: 1,
    corpus: {
      dir: corpusDir,
      fileCount: files.length,
      bytes: corpusBytes,
      sha256: corpusHash,
      fixedMtime: CORPUS_MTIME.toISOString(),
      delta: deltaMetadata,
    },
    machine: {
      platform: process.platform,
      arch: process.arch,
      osRelease: NodeOS.release(),
      node: process.version,
      cpuModel: machineCpus[0]?.model ?? "unknown",
      logicalCpus: machineCpus.length,
      totalMemoryBytes: NodeOS.totalmem(),
    },
    methodology: {
      processIsolation:
        "each run is a fresh Node child process and fresh state directory; no server socket is started",
      corpusIsolation:
        "the same corpus bytes are copied per run; copied file mtimes are pinned before scanning",
      rates:
        "a small deterministic LiteLLM-shaped rates cache is preseeded; the HTTP client is stubbed to the same document",
      queryAggregate:
        "distinct untilDay values prevent summary-cache hits while maxStaleMs allows the warm ingestion cache to be reused",
      parity:
        "canonical fingerprints of exact bucket identity/integer totals, aggregate nanodollar cost, and source row counts; per-bucket f64 cost addition order is reported separately; raw revisions are retained but are path-sensitive",
    },
    parity,
    summary,
    warmups,
    runs,
  };
  await NodeFSP.mkdir(NodePath.dirname(outPath), { recursive: true });
  await NodeFSP.writeFile(outPath, `${JSON.stringify(output, null, 2)}\n`);

  console.log("");
  console.log(
    `corpus: ${files.length} files, ${mib(corpusBytes).toFixed(2)} MiB, sha256 ${corpusHash.slice(0, 16)}…, provider ${cli.provider}`,
  );
  console.log(`identity/parity legacy vs daemon: ${parity ? "exact match" : "MISMATCH"}`);
  for (const phase of ["cold", "incremental"] as const) {
    console.log(
      `${phase}: wall legacy ${formatStats(summary.legacy[phase].wallMs)} ms | daemon ${formatStats(summary.daemon[phase].wallMs)} ms | speedup ${(summary.legacy[phase].wallMs.median / summary.daemon[phase].wallMs.median).toFixed(2)}x`,
    );
    console.log(
      `${phase}: total CPU legacy ${formatStats(summary.legacy[phase].totalCpuMs)} ms | daemon ${formatStats(summary.daemon[phase].totalCpuMs)} ms`,
    );
  }
  console.log(
    `query aggregate: wall/query legacy ${formatStats(summary.legacy.queryAggregate.wallMs, 2)} ms | daemon ${formatStats(summary.daemon.queryAggregate.wallMs, 2)} ms | speedup ${summary.speedup.queryAggregateWall.toFixed(2)}x`,
  );
  console.log(
    `query aggregate: total CPU/query legacy ${formatStats(summary.legacy.queryAggregate.totalCpuMs, 2)} ms | daemon ${formatStats(summary.daemon.queryAggregate.totalCpuMs, 2)} ms`,
  );
  console.log(
    `query cached-hit control: wall/query legacy ${formatStats(summary.legacy.queryCached.wallMs, 2)} ms | daemon ${formatStats(summary.daemon.queryCached.wallMs, 2)} ms`,
  );
  console.log(`wrote ${outPath}`);
  if (!parity) process.exitCode = 1;
}

// Worker: production UsageService wired exactly as in the integration tests, with only
// external secrets/background policy mocked away. The spawner wrapper only records the PID
// of the daemon process it already delegates to; it does not alter process behavior.

const recordingSpawnerLayer = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.gen(function* () {
    const base = yield* ChildProcessSpawner.ChildProcessSpawner;
    return {
      spawn: (command) =>
        base.spawn(command).pipe(
          Effect.tap((handle) =>
            Effect.sync(() => {
              const standard = command as { readonly _tag?: string; readonly command?: unknown };
              if (
                standard._tag === "StandardCommand" &&
                typeof standard.command === "string" &&
                NodePath.basename(standard.command).toLowerCase().startsWith("stego-poold")
              ) {
                spawnedPooldPids.push(Number(handle.pid));
                spawnedPooldHandles.push(handle as unknown as SpawnedPooldHandle);
              }
            }),
          ),
        ),
      exitCode: (command) => base.exitCode(command),
      streamString: (command, options) => base.streamString(command, options),
      streamLines: (command, options) => base.streamLines(command, options),
      lines: (command, options) => base.lines(command, options),
      string: (command, options) => base.string(command, options),
    };
  }),
);

const layerCursorUsageAccounts = <E, R>(
  reader: Layer.Layer<CursorAccountReader.CursorAccountReader, E, R>,
) => Layer.fresh(CursorUsageAccounts.layer).pipe(Layer.provide(reader));

function workerLayer(input: {
  readonly home: string;
  readonly baseDir: string;
  readonly provider: Provider;
  readonly providerHome: string;
  readonly mode: Mode;
}) {
  const activeDriver = ProviderDriverKind.make(
    input.provider === "claude" ? "claudeAgent" : "codex",
  );
  const inactiveDrivers = ["pi", "opencode", "muse", "antigravity", "cursor"].map((driver) =>
    ProviderDriverKind.make(driver),
  );
  const providerInstances: Record<string, ProviderInstanceConfig> = {};
  for (const driver of inactiveDrivers) {
    providerInstances[defaultInstanceIdForDriver(driver)] = {
      driver,
      enabled: false,
      usageAccess: "denied",
    };
  }
  providerInstances[defaultInstanceIdForDriver(activeDriver)] = {
    driver: activeDriver,
    enabled: true,
    usageAccess: "allowed",
    config: { homePath: input.providerHome },
  };
  const settings = {
    usageHistoryRetentionDays: "unlimited" as const,
    providerInstances,
  } as Parameters<typeof ServerSettings.layerTest>[0];

  const pooldPath = NodePath.join(
    NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../../.."),
    "crates",
    "target",
    "release",
    process.platform === "win32" ? "stego-poold.exe" : "stego-poold",
  );

  return layerCursorUsageAccounts(CursorAccountReader.layer).pipe(
    Layer.provideMerge(AntigravityUsage.layer),
    Layer.provideMerge(MuseSdkHome.MuseUsageHome.layer),
    Layer.provideMerge(ProviderHostLive.layer),
    Layer.provideMerge(CodexUsageHistory.layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
    Layer.provideMerge(Layer.mock(BackgroundPolicy.BackgroundPolicy)({})),
    Layer.provideMerge(
      Layer.mock(ServerSecretStore.ServerSecretStore)({
        get: () => Effect.succeedNone,
      }),
    ),
    Layer.provideMerge(recordingSpawnerLayer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), input.baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer)),
    Layer.provideMerge(Layer.succeed(HostProcess.Platform, process.platform)),
    Layer.provideMerge(Layer.succeed(HostProcess.Hostname, "usage-domain-bench")),
    Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, input.home)),
    Layer.provideMerge(ServerSettings.layerTest(settings)),
    Layer.provideMerge(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(RATES_DOCUMENT, {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            ),
          ),
        ),
      ),
    ),
    Layer.provideMerge(
      Layer.succeed(HostProcess.Environment, {
        HOME: input.home,
        USERPROFILE: input.home,
        STEGO_USAGE_ENGINE: input.mode,
        STEGO_POOLD_PATH: pooldPath,
        GROK_HOME: NodePath.join(input.home, "grok"),
        PI_CODING_AGENT_DIR: NodePath.join(input.home, "pi"),
        OPENCODE_DATA_DIR: NodePath.join(input.home, "opencode"),
        ANTIGRAVITY_DATA_DIR: NodePath.join(input.home, "antigravity"),
        XDG_CONFIG_HOME: NodePath.join(input.home, "config"),
        APPDATA: NodePath.join(input.home, "config"),
      }),
    ),
  );
}

function summaryFacts(summary: UsageSummary) {
  const totals = summary.buckets.reduce(
    (sum, bucket) => ({
      uncachedInputTokens: sum.uncachedInputTokens + bucket.totals.uncachedInputTokens,
      cachedInputTokens: sum.cachedInputTokens + bucket.totals.cachedInputTokens,
      cacheCreationTokens: sum.cacheCreationTokens + bucket.totals.cacheCreationTokens,
      outputTokens: sum.outputTokens + bucket.totals.outputTokens,
      reasoningTokens: sum.reasoningTokens + bucket.totals.reasoningTokens,
      records: sum.records + bucket.records,
      sessions: sum.sessions + bucket.sessions,
      costNanos: sum.costNanos + Math.round(bucket.costUsd * 1_000_000_000),
    }),
    {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      records: 0,
      sessions: 0,
      costNanos: 0,
    },
  );
  const normalizeForParity = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalizeForParity);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, item]) => [
          key,
          normalizeForParity(item),
        ]),
      );
    }
    // Money is f64 in both implementations. Addition order can differ by a fraction of a
    // microdollar across independently hydrated processes; integer token counts remain exact.
    return typeof value === "number" && !Number.isInteger(value)
      ? Math.round(value * 1_000_000) / 1_000_000
      : value;
  };
  const normalizedBuckets = summary.buckets
    .map((bucket) => {
      const copy = { ...bucket } as Record<string, unknown>;
      // sourcePath intentionally embeds the per-run temporary home. It is an identity detail,
      // not an aggregate value, so cross-process parity compares every other bucket field.
      delete copy.sourcePath;
      return normalizeForParity(copy) as Record<string, unknown>;
    })
    .sort((left, right) => canonicalJson(left).localeCompare(canonicalJson(right)));
  const bucketIdentity = normalizedBuckets.map((bucket) => ({
    day: bucket.day,
    hourStart: bucket.hourStart,
    provider: bucket.provider,
    model: bucket.model,
    totals: bucket.totals,
    costSource: bucket.costSource,
    records: bucket.records,
    unpricedRecords: bucket.unpricedRecords,
    unpricedTokens: bucket.unpricedTokens,
    sessions: bucket.sessions,
  }));
  return {
    revision: summary.revision ?? null,
    bucketCount: summary.buckets.length,
    bucketDigest: sha256(canonicalJson(normalizedBuckets)),
    bucketIdentityDigest: sha256(canonicalJson(bucketIdentity)),
    normalizedBuckets,
    totals,
    sources: summary.sources.map((source) => ({
      provider: source.fingerprint.provider,
      status: source.status,
      scannedFiles: source.scannedFiles,
      skippedFiles: source.skippedFiles,
      malformedRecords: source.malformedRecords,
      distinctSessions: source.distinctSessions,
      refreshing: source.refreshing === true,
    })),
  };
}

function summaryFingerprint(summary: UsageSummary): string {
  const facts = summaryFacts(summary);
  return sha256(
    canonicalJson({
      bucketIdentityDigest: facts.bucketIdentityDigest,
      totals: facts.totals,
      sources: facts.sources,
    }),
  );
}

const measureRead = Effect.fnUntraced(function* (
  service: Effect.Success<typeof UsageService.make>,
  input: UsageSummaryInput,
) {
  const started = beginMeasurement();
  const summary = yield* service.readSummary(input);
  const result = endMeasurement(started);
  yield* service.awaitPersisted;
  const settled = endMeasurement(started);
  return {
    result,
    settled,
    summaryScanDurationMs: summary.scanDurationMs,
    fingerprint: summaryFingerprint(summary),
    ...(summary.revision === undefined ? {} : { revision: summary.revision }),
    facts: summaryFacts(summary),
  } satisfies PhaseResult;
});

const measureQuerySet = Effect.fnUntraced(function* (
  service: Effect.Success<typeof UsageService.make>,
  inputs: readonly UsageSummaryInput[],
) {
  const started = beginMeasurement();
  const perQueryWallMs: number[] = [];
  const scanDurationMs: number[] = [];
  const fingerprints: string[] = [];
  const revisions: string[] = [];
  for (const input of inputs) {
    const queryStarted = performance.now();
    const summary = yield* service.readSummary(input);
    perQueryWallMs.push(performance.now() - queryStarted);
    scanDurationMs.push(summary.scanDurationMs);
    fingerprints.push(summaryFingerprint(summary));
    revisions.push(summary.revision ?? "");
  }
  const total = endMeasurement(started);
  yield* service.awaitPersisted;
  const settled = endMeasurement(started);
  return {
    count: inputs.length,
    perQueryWallMs,
    scanDurationMs,
    fingerprints,
    revisions,
    total,
    settled,
  } satisfies QueryPhaseResult;
});

async function applyDelta(home: string, provider: Provider, deltaDir: string): Promise<void> {
  const metadata = JSON.parse(
    await NodeFSP.readFile(NodePath.join(deltaDir, "metadata.json"), "utf8"),
  ) as { readonly appendTarget: string };
  const root = transcriptRoot(home, provider);
  const target = NodePath.join(root, metadata.appendTarget);
  await NodeFSP.appendFile(target, await NodeFSP.readFile(NodePath.join(deltaDir, "append.txt")));
  const newSession = NodePath.join(root, "session_incremental_new.jsonl");
  await NodeFSP.copyFile(NodePath.join(deltaDir, "new-session.jsonl"), newSession);
  await NodeFSP.utimes(target, DELTA_MTIME, DELTA_MTIME);
  await NodeFSP.utimes(newSession, DELTA_MTIME, DELTA_MTIME);
}

// oxlint-disable-next-line stego/prefer-effect-fn -- the benchmark worker entry point intentionally stays a plain function boundary.
function workerProgram(options: {
  readonly provider: Provider;
  readonly mode: Mode;
  readonly home: string;
  readonly baseDir: string;
  readonly deltaDir: string;
  readonly resultOut: string;
  readonly queries: number;
  readonly cachedQueries: number;
}) {
  return Effect.gen(function* () {
    const providerHome =
      options.provider === "claude"
        ? NodePath.join(options.home, "claude")
        : NodePath.join(options.home, "codex");
    const layer = workerLayer({
      home: options.home,
      baseDir: options.baseDir,
      provider: options.provider,
      providerHome,
      mode: options.mode,
    });
    const service = yield* UsageService.make.pipe(Effect.provide(layer));

    const cold = yield* measureRead(service, BASE_INPUT);
    yield* Effect.promise(() => applyDelta(options.home, options.provider, options.deltaDir));
    const incremental = yield* measureRead(service, BASE_INPUT);

    const cachedInputs = Array.from({ length: options.cachedQueries }, () => ({
      ...BASE_INPUT,
      maxStaleMs: HOT_MAX_STALE_MS,
    }));
    const queryCached = yield* measureQuerySet(service, cachedInputs);

    // Build the legacy per-file rollup cache once outside the timed query set. The timed
    // inputs share this rollup context but have distinct untilDay keys, so they miss the
    // 16-entry finished-summary cache while reusing the already-hydrated ingestion cache.
    yield* service.readSummary({
      ...BASE_INPUT,
      untilDay: QUERY_WARMUP_UNTIL,
      maxStaleMs: HOT_MAX_STALE_MS,
    });
    yield* service.awaitPersisted;

    const aggregateInputs = Array.from({ length: options.queries }, (_, index) => ({
      ...BASE_INPUT,
      untilDay: UsageDay.make(`2026-08-${String(QUERY_FIRST_UNTIL_DAY + index).padStart(2, "0")}`),
      maxStaleMs: HOT_MAX_STALE_MS,
    }));
    const queryAggregate = yield* measureQuerySet(service, aggregateInputs);

    const finalDaemonPid = latestDaemonPid();
    const result: WorkerRunResult = {
      schema: USAGE_WORKER_SCHEMA,
      provider: options.provider,
      mode: options.mode,
      warmup: false,
      daemonSpawnCount: spawnedPooldPids.length,
      cold,
      incremental,
      queryCached,
      queryAggregate,
      finalServerProbe: probeProcess(process.pid),
      finalDaemonProbe: finalDaemonPid === undefined ? null : probeProcess(finalDaemonPid),
    };
    yield* Effect.promise(() =>
      NodeFSP.writeFile(options.resultOut, `${JSON.stringify(result, null, 2)}\n`),
    );
    // The worker is a single-purpose measured process. All scan/summary persistence was
    // flushed before this point; terminate only the daemon handles captured at spawn so a
    // long-lived wire subscription cannot keep the measurement child alive after reporting.
    yield* Effect.forEach(spawnedPooldHandles, (handle) => handle.kill().pipe(Effect.ignore), {
      discard: true,
    });
    yield* Effect.sync(() => process.exit(0));
  });
}

function runWorker(cli: Cli): void {
  if (
    cli.mode === undefined ||
    cli.home === undefined ||
    cli.baseDir === undefined ||
    cli.deltaDir === undefined ||
    cli.resultOut === undefined
  ) {
    usage();
  }
  const program = workerProgram({
    provider: cli.provider,
    mode: cli.mode,
    home: cli.home,
    baseDir: cli.baseDir,
    deltaDir: cli.deltaDir,
    resultOut: cli.resultOut,
    queries: cli.queries,
    cachedQueries: cli.cachedQueries,
  });
  NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)));
}

if (cli.worker) {
  runWorker(cli);
} else {
  await runParent(cli);
}
