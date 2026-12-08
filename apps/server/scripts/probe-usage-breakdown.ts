#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalConsoleInEffect:off globalDate:off globalJsonInEffect:off effectFnOpportunity:off missingReturnYieldStar:off anyUnknownInErrorContext:off -- a measurement probe driving real files and processes.
// oxlint-disable stego/no-global-process-runtime -- standalone probe orchestration runs before/independent of the Effect runtime.
//
// M4-perf-fix step-0 probe: breaks the warm-query daemon cost into
//   (a) daemon compute inside usagePrepare (prepareDurationMs, self-reported)
//   (b) daemon compute inside usageSummarize (materialize + aggregation, self-reported)
//   (c) wire bytes per response
//   (d) TS-side overhead = production readSummary wall minus daemon wire walls
//
// Method: boot the production UsageService exactly like bench-usage-domain.ts and measure
// per-query readSummary walls; then drive a second, identically hydrated daemon directly
// over the wire with the same command sequence the production path uses.
//
//   node apps/server/scripts/probe-usage-breakdown.ts <corpus-dir> [--provider claude|codex] [--queries N] [--out probe.json]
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
  type UsageSummaryInput,
} from "@stego-dev/contracts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as CursorAccountReader from "@stego-dev/provider-cursor/server/CursorAccountReader";
import * as CursorUsageAccounts from "@stego-dev/provider-cursor/server/CursorUsageAccounts";
import * as MuseSdkHome from "@stego-dev/provider-muse/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../src/config.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import * as Sqlite from "../src/persistence/Sqlite.ts";
import * as ServerSecretStore from "../src/auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../src/background/BackgroundPolicy.ts";
import * as CodexUsageHistory from "../src/usage/CodexUsageHistory.ts";
import * as UsageService from "../src/usage/UsageService.ts";
import * as AntigravityUsage from "../src/provider/Drivers/AntigravityUsage.ts";
import * as ProviderHostLive from "../src/provider/ProviderHostLive.ts";
import * as PooldClient from "../src/pool/PooldClient.ts";
import * as PooldBinary from "../src/pool/PooldBinary.ts";

type Provider = "claude" | "codex";

const CORPUS_MTIME = new Date("2026-08-05T12:00:00.000Z");
const BASE_INPUT: UsageSummaryInput = {
  timeZone: "UTC",
  sinceDay: UsageDay.make("2026-08-01"),
  untilDay: UsageDay.make("2026-08-06"),
};
const HOT_MAX_STALE_MS = 60_000;
const MTIME_SLACK_MS = 36 * 60 * 60 * 1000;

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

const RATES_DOCUMENT = {
  "claude-sonnet-4-6": rate(3e-6, 15e-6),
  "claude-opus-4-5": rate(15e-6, 75e-6),
  "claude-haiku-4-5": rate(1e-6, 5e-6),
  "gpt-6-sol": rate(2e-6, 8e-6),
  "gpt-6-astra": rate(4e-6, 16e-6),
  "gpt-6-luna": rate(1e-6, 4e-6),
} as const;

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

const layerCursorUsageAccounts = <E, R>(
  reader: Layer.Layer<CursorAccountReader.CursorAccountReader, E, R>,
) => Layer.fresh(CursorUsageAccounts.layer).pipe(Layer.provide(reader));

function workerLayer(input: {
  readonly home: string;
  readonly baseDir: string;
  readonly provider: Provider;
  readonly providerHome: string;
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
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), input.baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer)),
    Layer.provideMerge(Layer.succeed(HostProcess.Platform, process.platform)),
    Layer.provideMerge(Layer.succeed(HostProcess.Hostname, "usage-breakdown-probe")),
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
        STEGO_USAGE_ENGINE: "daemon",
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

interface ProbeRow {
  readonly untilDay: string;
  readonly readSummaryWallMs: number;
  readonly bucketCount: number;
  prepareWireMs?: number;
  summarizeWireMs?: number;
  prepareDaemonMs?: number;
  ingestDaemonMs?: number;
  materializeDaemonMs?: number;
  aggregationDaemonMs?: number;
  summarizeResponseBytes?: number;
}

const cli = (() => {
  const argv = process.argv.slice(2);
  const corpusArg = argv.find((arg) => !arg.startsWith("--"));
  const valueOf = (flag: string, fallback: string) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
  };
  if (corpusArg === undefined) {
    console.error(
      "usage: probe-usage-breakdown.ts <corpus-dir> [--provider p] [--queries n] [--out f]",
    );
    process.exit(2);
  }
  return {
    corpusDir: NodePath.resolve(corpusArg),
    provider: valueOf("--provider", corpusArg.includes("codex") ? "codex" : "claude") as Provider,
    queryCount: Number(valueOf("--queries", "12")),
    outPath: valueOf("--out", "probe-usage-breakdown.json"),
  };
})();

const program = Effect.gen(function* () {
  const provider = cli.provider;
  const workRoot = yield* Effect.promise(() =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-probe-")),
  );

  const rows: ProbeRow[] = [];
  yield* Effect.gen(function* () {
    const home = NodePath.join(workRoot, "home");
    const baseDir = NodePath.join(workRoot, "state-base");
    yield* Effect.promise(() => arrangeCorpus(cli.corpusDir, provider, home));
    yield* Effect.promise(() => prepareRates(baseDir));
    const providerHome =
      provider === "claude" ? NodePath.join(home, "claude") : NodePath.join(home, "codex");
    const layer = workerLayer({ home, baseDir, provider, providerHome });
    const service = yield* UsageService.make.pipe(Effect.provide(layer));

    yield* service.readSummary(BASE_INPUT);
    yield* service.awaitPersisted;
    yield* service.readSummary({ ...BASE_INPUT, maxStaleMs: HOT_MAX_STALE_MS });
    yield* service.awaitPersisted;

    for (let index = 0; index < cli.queryCount; index += 1) {
      const untilDay = UsageDay.make(`2026-08-${String(7 + index).padStart(2, "0")}`);
      const input: UsageSummaryInput = { ...BASE_INPUT, untilDay, maxStaleMs: HOT_MAX_STALE_MS };
      const started = performance.now();
      const summary = yield* service.readSummary(input);
      rows.push({
        untilDay,
        readSummaryWallMs: performance.now() - started,
        bucketCount: summary.buckets.length,
      });
    }
  }).pipe(Effect.scoped);

  yield* Effect.gen(function* () {
    const replayHome = NodePath.join(workRoot, "replay-home");
    const replayBase = NodePath.join(workRoot, "replay-state");
    yield* Effect.promise(() => arrangeCorpus(cli.corpusDir, provider, replayHome));
    yield* Effect.promise(() => prepareRates(replayBase));
    const replayStateDir = NodePath.join(replayBase, "userdata");

    const client = yield* PooldClient.make({}).pipe(Effect.orDie);
    const dir = transcriptRoot(replayHome, provider);
    const providerName = provider === "claude" ? "claudeAgent" : "codex";
    const sources = [
      {
        sourceKey: `${providerName} ${dir}`,
        provider: provider as "claude" | "codex",
        dir,
        ordinal: 0,
      },
    ];
    const manifestRevision = NodeCrypto.createHash("sha256")
      .update(JSON.stringify([undefined, sources, []]))
      .digest("base64url");
    const ratesVersion = "probe-1-0";
    const pricing = { ratesVersion };

    yield* client
      .usageOpen({ stateDir: replayStateDir, legacyCacheDir: replayStateDir })
      .pipe(Effect.orDie);
    yield* client
      .usageConfigureSources({ manifestRevision, sources: sources as never })
      .pipe(Effect.orDie);
    yield* client
      .usageSetRates({
        ratesVersion,
        fetchedAtMs: 0,
        documentJson: JSON.stringify(RATES_DOCUMENT),
      })
      .pipe(Effect.orDie);

    const windowStartMs = Date.parse("2026-08-01T00:00:00Z") - MTIME_SLACK_MS;
    const strictTzMarginMs = 15 * 60 * 60 * 1000;
    const strictMin = Date.parse("2026-08-01T00:00:00Z") + strictTzMarginMs;
    const windowInput = (until: string) => ({
      manifestRevision,
      windowStartMs,
      windowEndMs: Date.parse(`${until}T00:00:00Z`) + 86400000 + MTIME_SLACK_MS,
      strictWindowMinMs: strictMin,
      strictWindowMaxMs: Date.parse(`${until}T00:00:00Z`) + 86400000 - strictTzMarginMs,
      retentionCutoffMs: 0,
    });
    const summarizeInput = (until: string) => ({
      sinceDay: "2026-08-01",
      untilDay: until,
      timeZone: "UTC",
      resolution: "day",
      provisional: false,
    });

    // Cold-equivalent hydration pass: reconcile required scans and fills the daemon cache.
    const coldPrepare = yield* client
      .usagePrepare({
        ...windowInput("2026-08-06"),
        reconcile: "required",
        pricing,
      })
      .pipe(Effect.orDie);
    yield* client
      .usageSummarize({
        scanGeneration: coldPrepare.scanGeneration,
        input: summarizeInput("2026-08-06"),
        pricing,
        externalSources: [],
        serviceTierCorrections: [],
      })
      .pipe(Effect.orDie);

    for (let index = 0; index < cli.queryCount; index += 1) {
      const row = rows[index];
      if (row === undefined) continue;
      const until = `2026-08-${String(7 + index).padStart(2, "0")}`;

      const prepareStarted = performance.now();
      const prepare = yield* client
        .usagePrepare({
          ...windowInput(until),
          maxStaleMs: HOT_MAX_STALE_MS,
          reconcile: "allowStale",
          pricing,
        })
        .pipe(Effect.orDie);
      row.prepareWireMs = performance.now() - prepareStarted;

      const summarizeStarted = performance.now();
      const summary = yield* client
        .usageSummarize({
          scanGeneration: prepare.scanGeneration,
          input: summarizeInput(until),
          pricing,
          externalSources: [],
          serviceTierCorrections: [],
        })
        .pipe(Effect.orDie);
      row.summarizeWireMs = performance.now() - summarizeStarted;
      row.prepareDaemonMs = prepare.prepareDurationMs ?? 0;
      row.ingestDaemonMs = summary.ingestDurationMs;
      row.materializeDaemonMs = summary.materializeDurationMs ?? 0;
      row.aggregationDaemonMs = summary.aggregationDurationMs;
      row.summarizeResponseBytes = JSON.stringify(summary).length;
    }
  }).pipe(
    Effect.provide(
      PooldBinary.layer.pipe(
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), NodePath.join(workRoot, "replay-state")),
        ),
      ),
    ),
    Effect.scoped,
  );

  const report = (label: string, values: ReadonlyArray<number | undefined>) => {
    const present = values.filter((value): value is number => value !== undefined);
    const sorted = [...present].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    console.log(
      `${label}: median ${median.toFixed(2)} ms  [${present.map((v) => v.toFixed(1)).join(", ")}]`,
    );
  };

  console.log(
    `\n--- warm distinct-window query breakdown (${provider}, ${cli.queryCount} queries)`,
  );
  report(
    "readSummary wall (production path)",
    rows.map((row) => row.readSummaryWallMs),
  );
  report(
    "usagePrepare wire wall (replay)",
    rows.map((row) => row.prepareWireMs),
  );
  report(
    "usageSummarize wire wall (replay)",
    rows.map((row) => row.summarizeWireMs),
  );
  report(
    "  daemon prepare compute (self-reported)",
    rows.map((row) => row.prepareDaemonMs),
  );
  report(
    "  daemon materialize (self-reported)",
    rows.map((row) => row.materializeDaemonMs),
  );
  report(
    "  daemon aggregate (self-reported)",
    rows.map((row) => row.aggregationDaemonMs),
  );
  const bytes = rows.find(
    (row) => row.summarizeResponseBytes !== undefined,
  )?.summarizeResponseBytes;
  console.log(`summarize response bytes (approx): ~${bytes ?? 0}`);
  report(
    "implied TS-side overhead per query",
    rows.map((row) =>
      row.prepareWireMs !== undefined && row.summarizeWireMs !== undefined
        ? row.readSummaryWallMs - row.prepareWireMs - row.summarizeWireMs
        : undefined,
    ),
  );

  yield* Effect.promise(() =>
    NodeFSP.writeFile(cli.outPath, `${JSON.stringify({ provider, rows }, null, 2)}\n`),
  );
  console.log(`wrote ${cli.outPath}`);
  yield* Effect.promise(() =>
    NodeFSP.rm(workRoot, { recursive: true, force: true }).catch(() => undefined),
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
