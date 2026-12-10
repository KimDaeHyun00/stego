#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalJsonInEffect:off -- standalone report generator for soak artifacts.
/**
 * Renders the daemon-front soak artifact set into the evidence format used by
 * docs/operations/04_observability.md. The report is deterministic: every value
 * is derived from the NDJSON/JSON artifacts in --out-dir.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

interface Cli {
  readonly outDir: string;
  readonly outputPath?: string | undefined;
  readonly strict: boolean;
}

function usage(): never {
  console.error(
    `usage: node apps/server/scripts/report-daemon-front-soak.ts --out-dir PATH [--output PATH] [--strict]`,
  );
  process.exit(2);
}

function parseCli(argv: readonly string[]): Cli {
  let outDir: string | undefined;
  let outputPath: string | undefined;
  let strict = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "--out-dir") {
      outDir = argv[++index];
      continue;
    }
    if (arg === "--output") {
      outputPath = argv[++index];
      continue;
    }
    usage();
  }
  if (outDir === undefined) usage();
  return { outDir: NodePath.resolve(outDir), outputPath, strict };
}

type Row = Record<string, unknown>;

const isRecord = (value: unknown): value is Row => typeof value === "object" && value !== null;
const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const numberOrZero = (value: unknown): number => numberOrNull(value) ?? 0;
const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);
const mib = (bytes: number) => bytes / (1024 * 1024);
const pct = (part: number, whole: number) => (whole === 0 ? 0 : (part / whole) * 100);
const fmtPct = (value: number) => `${value.toFixed(2)}%`;
const fmtMb = (bytes: number) => `${mib(bytes).toFixed(1)} MiB`;
const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(0)}ms`);

interface NdjsonRead {
  readonly rows: Array<Row>;
  readonly malformedLines: number;
}

const readNdjson = (path: string): NdjsonRead => {
  if (!NodeFS.existsSync(path)) return { rows: [], malformedLines: 0 };
  const rows: Array<Row> = [];
  let malformedLines = 0;
  for (const line of NodeFS.readFileSync(path, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isRecord(parsed)) rows.push(parsed);
      else malformedLines += 1;
    } catch {
      malformedLines += 1;
    }
  }
  return { rows, malformedLines };
};

const readJson = (path: string): Row => {
  if (!NodeFS.existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(path, "utf8"));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const messagePartsOf = (row: Row): ReadonlyArray<unknown> => {
  const message = row.message;
  return Array.isArray(message) ? message : [message];
};

const messageOf = (row: Row): string => {
  const first = messagePartsOf(row)[0];
  return typeof first === "string" ? first : JSON.stringify(first);
};

const annotationsOf = (row: Row): Row => {
  const annotations = isRecord(row.annotations) ? row.annotations : {};
  if (Object.keys(annotations).length > 0) return annotations;
  // Effect.logInfo("message", { structured: "fields" }) is represented in
  // formatStructured as a message array whose second element carries the fields;
  // the annotations object itself stays empty.
  const structured = messagePartsOf(row).find((part) => isRecord(part));
  return isRecord(structured) ? structured : {};
};

const elapsedOf = (row: Row): number => numberOrZero(row.elapsedMs);

const deltaRecord = (finalValue: unknown, baselineValue: unknown): Record<string, number> => {
  const finalRecord = isRecord(finalValue) ? finalValue : {};
  const baselineRecord = isRecord(baselineValue) ? baselineValue : {};
  const keys = new Set([...Object.keys(finalRecord), ...Object.keys(baselineRecord)]);
  const result: Record<string, number> = {};
  for (const key of keys)
    result[key] = numberOrZero(finalRecord[key]) - numberOrZero(baselineRecord[key]);
  return result;
};

const findBaselineAndFinal = (samples: ReadonlyArray<Row>) => {
  const baseline = samples.find((row) => row.kind === "baseline") ?? samples[0];
  const final =
    [...samples].reverse().find((row) => row.kind === "final") ?? samples[samples.length - 1];
  return { baseline, final };
};

const linearSlopePerHour = (
  points: ReadonlyArray<{ readonly elapsedMs: number; readonly value: number }>,
) => {
  if (points.length < 3) return 0;
  const xs = points.map((point) => point.elapsedMs / 3_600_000);
  const ys = points.map((point) => point.value / (1024 * 1024));
  const meanX = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  const meanY = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  let numerator = 0;
  let denominator = 0;
  for (let index = 0; index < xs.length; index += 1) {
    numerator += (xs[index]! - meanX) * (ys[index]! - meanY);
    denominator += (xs[index]! - meanX) ** 2;
  }
  return denominator === 0 ? 0 : numerator / denominator;
};

function renderReport(outDir: string) {
  const paths = {
    runConfig: NodePath.join(outDir, "run-config.json"),
    summary: NodePath.join(outDir, "summary.json"),
    harnessEvents: NodePath.join(outDir, "harness-events.ndjson"),
    effectLog: NodePath.join(outDir, "effect-log.ndjson"),
    processSamples: NodePath.join(outDir, "process-samples.ndjson"),
    metricSamples: NodePath.join(outDir, "metric-samples.ndjson"),
  };
  const missingArtifacts = Object.entries(paths)
    .filter(([, path]) => !NodeFS.existsSync(path))
    .map(([name]) => name);
  const runConfig = readJson(paths.runConfig);
  const provider = (() => {
    const cliConfig = isRecord(runConfig.cli) ? runConfig.cli : {};
    return cliConfig.provider === "codex" ? "codex" : "claude";
  })();
  const providerLogName = provider === "codex" ? "codex" : "Claude";
  const summary = readJson(paths.summary);
  const harness = readNdjson(paths.harnessEvents);
  const effectLog = readNdjson(paths.effectLog);
  const processSamples = readNdjson(paths.processSamples);
  const metricSamples = readNdjson(paths.metricSamples);
  const malformedLines =
    harness.malformedLines +
    effectLog.malformedLines +
    processSamples.malformedLines +
    metricSamples.malformedLines;

  const { baseline: baselineMetricSample, final: finalMetricSample } = findBaselineAndFinal(
    metricSamples.rows,
  );
  const chaosKillEvent = harness.rows.find((row) => row.type === "chaos-daemon-kill");
  const preChaosMetricSample = (() => {
    if (chaosKillEvent === undefined) return undefined;
    const explicit = metricSamples.rows.find((row) => row.kind === "pre-chaos");
    if (explicit !== undefined) return explicit;
    const killElapsed = elapsedOf(chaosKillEvent);
    return [...metricSamples.rows].reverse().find((row) => elapsedOf(row) <= killElapsed);
  })();
  const normalMetricSample =
    chaosKillEvent === undefined ? finalMetricSample : preChaosMetricSample;
  const metricsOf = (sample: Row | undefined) => (isRecord(sample?.metrics) ? sample.metrics : {});
  const baselineMetrics = metricsOf(baselineMetricSample);
  const finalMetrics = metricsOf(finalMetricSample);
  const normalMetrics = metricsOf(normalMetricSample);
  // Readiness rates are normal-phase rates. A deliberate exact-PID daemon kill
  // is expected to invalidate daemon-front for this host process and produce
  // explained legacy fallback afterwards; mixing that storm into the normal
  // rates would hide the pre-chaos default-on evidence.
  const sessionsDelta = deltaRecord(normalMetrics.sessions, baselineMetrics.sessions);
  const fatalDelta = deltaRecord(normalMetrics.fatal, baselineMetrics.fatal);
  const bytesDelta = deltaRecord(normalMetrics.bytes, baselineMetrics.bytes);
  const creditStallDelta =
    numberOrZero(normalMetrics.creditStalls) - numberOrZero(baselineMetrics.creditStalls);
  const overallSessionsDelta = deltaRecord(finalMetrics.sessions, baselineMetrics.sessions);
  const overallFatalDelta = deltaRecord(finalMetrics.fatal, baselineMetrics.fatal);
  const overallBytesDelta = deltaRecord(finalMetrics.bytes, baselineMetrics.bytes);
  const postChaosSessionsDelta = deltaRecord(finalMetrics.sessions, normalMetrics.sessions);
  const postChaosFatalDelta = deltaRecord(finalMetrics.fatal, normalMetrics.fatal);
  const durationFinal = isRecord(normalMetrics.duration) ? normalMetrics.duration : {};
  const durationBaseline = isRecord(baselineMetrics.duration) ? baselineMetrics.duration : {};
  const durationCount = numberOrZero(durationFinal.count) - numberOrZero(durationBaseline.count);
  const durationSum = numberOrZero(durationFinal.sum) - numberOrZero(durationBaseline.sum);
  const durationMean = durationCount === 0 ? 0 : durationSum / durationCount;

  const aggregateBytesOf = (metrics: Row) => {
    const aggregate = isRecord(metrics.daemonAggregate) ? metrics.daemonAggregate : undefined;
    return aggregate === undefined
      ? undefined
      : {
          raw: numberOrZero(aggregate.reducerInputBytes),
          reduced: numberOrZero(aggregate.reducerOutputBytes),
          stalls: numberOrZero(aggregate.creditStallCount),
        };
  };
  const normalAggregateBytes = aggregateBytesOf(normalMetrics);
  const baselineAggregateBytes = aggregateBytesOf(baselineMetrics);
  const aggregateBytesDelta =
    normalAggregateBytes === undefined || baselineAggregateBytes === undefined
      ? undefined
      : {
          raw: Math.max(0, normalAggregateBytes.raw - baselineAggregateBytes.raw),
          reduced: Math.max(0, normalAggregateBytes.reduced - baselineAggregateBytes.reduced),
          stalls: Math.max(0, normalAggregateBytes.stalls - baselineAggregateBytes.stalls),
        };
  const rawIn = aggregateBytesDelta?.raw ?? bytesDelta.raw_in ?? 0;
  const reducedOut = aggregateBytesDelta?.reduced ?? bytesDelta.reduced_out ?? 0;
  const reductionBytes = rawIn - reducedOut;
  const reductionPct = rawIn <= 0 ? 0 : (reductionBytes / rawIn) * 100;
  const overallRawIn = overallBytesDelta.raw_in ?? 0;
  const overallReducedOut = overallBytesDelta.reduced_out ?? 0;
  const sessionOutcomeTotal = Object.values(sessionsDelta).reduce((sum, value) => sum + value, 0);
  const overallSessionOutcomeTotal = Object.values(overallSessionsDelta).reduce(
    (sum, value) => sum + value,
    0,
  );
  const opened = sessionsDelta.opened ?? 0;
  const fallbackCustom = sessionsDelta.legacy_fallback_custom_spawner ?? 0;
  const fallbackUnavailable = sessionsDelta.legacy_fallback_unavailable ?? 0;
  const fallbackNonPortable = sessionsDelta.legacy_fallback_nonportable_command ?? 0;
  const fallbackTotal = fallbackCustom + fallbackNonPortable + fallbackUnavailable;
  const fatalTotal = Object.values(fatalDelta).reduce((sum, value) => sum + value, 0);
  const rollbackFatal = (fatalDelta.daemon_death ?? 0) + (fatalDelta.protocol_error ?? 0);
  const overallFatalTotal = Object.values(overallFatalDelta).reduce((sum, value) => sum + value, 0);
  const postChaosFatalTotal = Object.values(postChaosFatalDelta).reduce(
    (sum, value) => sum + value,
    0,
  );
  const postChaosFallbackTotal =
    (postChaosSessionsDelta.legacy_fallback_custom_spawner ?? 0) +
    (postChaosSessionsDelta.legacy_fallback_nonportable_command ?? 0) +
    (postChaosSessionsDelta.legacy_fallback_unavailable ?? 0);

  const turnStarts = harness.rows.filter((row) => row.type === "turn-start");
  const turnEnds = harness.rows.filter((row) => row.type === "turn-end");
  const statusCounts: Record<string, number> = {};
  const workloadCounts: Record<string, number> = {};
  for (const row of turnEnds) {
    const status = stringOrNull(row.status) ?? "unknown";
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
  }
  for (const row of turnStarts) {
    const workload = stringOrNull(row.workload) ?? "unknown";
    workloadCounts[workload] = (workloadCounts[workload] ?? 0) + 1;
  }
  const concurrencyEvents = [
    ...turnStarts.map((row) => ({ elapsedMs: elapsedOf(row), delta: 1 })),
    ...turnEnds.map((row) => ({ elapsedMs: elapsedOf(row), delta: -1 })),
  ].sort((a, b) => a.elapsedMs - b.elapsedMs || b.delta - a.delta);
  let activeNow = 0;
  let maxConcurrentTurns = 0;
  for (const event of concurrencyEvents) {
    activeNow += event.delta;
    maxConcurrentTurns = Math.max(maxConcurrentTurns, activeNow);
  }
  const turnEndKeys = new Set(
    turnEnds.map(
      (row) => `${String(row.workerId)}:${String(row.generation)}:${String(row.turnOrdinal)}`,
    ),
  );
  const generationErrorKeys = new Set(
    harness.rows
      .filter((row) => row.type === "session-generation-error")
      .map((row) => `${String(row.workerId)}:${String(row.generation)}`),
  );
  const unmatchedTurnStartRows = turnStarts.filter(
    (row) =>
      !turnEndKeys.has(
        `${String(row.workerId)}:${String(row.generation)}:${String(row.turnOrdinal)}`,
      ),
  );
  const unmatchedChaosStartFailures = unmatchedTurnStartRows.filter(
    (row) =>
      chaosKillEvent !== undefined &&
      elapsedOf(row) >= elapsedOf(chaosKillEvent) - 5_000 &&
      generationErrorKeys.has(`${String(row.workerId)}:${String(row.generation)}`),
  ).length;
  const unmatchedTurnStarts = unmatchedTurnStartRows.length - unmatchedChaosStartFailures;
  const interruptsRequested = turnStarts.filter((row) => row.interruptRequested === true).length;
  const interruptsSent = harness.rows.filter((row) => row.type === "turn-interrupt-sent").length;
  const interruptErrors = harness.rows.filter((row) => row.type === "turn-interrupt-error").length;
  const controlRequests = harness.rows.filter((row) => row.type === "control-roundtrip-request");
  const controlResponses = harness.rows.filter((row) => row.type === "control-roundtrip-response");
  const controlErrors = harness.rows.filter((row) => row.type === "control-roundtrip-error").length;
  const controlResponseLatencies = controlResponses
    .map((row) => numberOrNull(row.responseMs))
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);
  const controlP95Ms =
    controlResponseLatencies.length === 0
      ? 0
      : controlResponseLatencies[
          Math.min(
            controlResponseLatencies.length - 1,
            Math.ceil(controlResponseLatencies.length * 0.95) - 1,
          )
        ]!;
  const interrupted = statusCounts.interrupted ?? 0;
  const timeouts = statusCounts.timeout ?? 0;
  const streamErrors = statusCounts["stream-error"] ?? 0;
  const failed = statusCounts.failed ?? 0;
  const cancelled = statusCounts.cancelled ?? 0;
  const completedAfterChaos =
    chaosKillEvent === undefined
      ? 0
      : turnEnds.filter(
          (row) => elapsedOf(row) > elapsedOf(chaosKillEvent) && row.status === "completed",
        ).length;
  const failedAfterChaos =
    chaosKillEvent === undefined
      ? 0
      : turnEnds.filter(
          (row) => elapsedOf(row) > elapsedOf(chaosKillEvent) && row.status === "failed",
        ).length;

  const logRows = effectLog.rows.map((row) => ({
    row,
    message: messageOf(row),
    annotations: annotationsOf(row),
  }));
  const openedLogs = logRows.filter(
    ({ message }) => message === `Provcore ${providerLogName} daemon-front process opened`,
  );
  const evidenceLogs = logRows.filter(
    ({ message }) => message === `Provcore ${providerLogName} daemon-front session evidence`,
  );
  const fallbackLogs = logRows.filter(
    ({ message }) =>
      message === `Provcore ${providerLogName} daemon-front fell back to legacy local spawn`,
  );
  const fatalWarningLogs = logRows.filter(
    ({ message }) =>
      message === `Provcore ${providerLogName} daemon-front session failed; session is fatal`,
  );
  const chaosAtTime = (() => {
    const at = chaosKillEvent === undefined ? null : stringOrNull(chaosKillEvent.at);
    const parsed = at === null ? Number.NaN : Date.parse(at);
    return Number.isFinite(parsed) ? parsed : null;
  })();
  const logIsAfterChaos = (row: Row) => {
    if (chaosAtTime === null) return false;
    const timestamp = stringOrNull(row.timestamp);
    const parsed = timestamp === null ? Number.NaN : Date.parse(timestamp);
    return Number.isFinite(parsed) && parsed >= chaosAtTime;
  };
  const fallbackLogsAfterChaos = fallbackLogs.filter(({ row }) => logIsAfterChaos(row));
  const fatalWarningsAfterChaos = fatalWarningLogs.filter(({ row }) => logIsAfterChaos(row));
  const fatalWarningsBeforeChaos = fatalWarningLogs.length - fatalWarningsAfterChaos.length;
  const fatalEvidenceAfterChaos = evidenceLogs.filter(
    ({ row, annotations }) => logIsAfterChaos(row) && annotations.outcome === "fatal",
  );
  const openedLogsAfterChaos = openedLogs.filter(({ row }) => logIsAfterChaos(row));
  const evidenceOutcomeCounts: Record<string, number> = {};
  let evidenceBytesRaw = 0;
  let evidenceBytesReduced = 0;
  let evidenceCreditStallCount = 0;
  let evidenceCreditStallMs = 0;
  let sessionsOver2MiBReduced = 0;
  let sessionsWithCreditStalls = 0;
  for (const { annotations } of evidenceLogs) {
    const outcome = stringOrNull(annotations.outcome) ?? "unknown";
    evidenceOutcomeCounts[outcome] = (evidenceOutcomeCounts[outcome] ?? 0) + 1;
    const raw = numberOrZero(annotations.reducerInputBytes);
    const reduced = numberOrZero(annotations.reducerOutputBytes);
    evidenceBytesRaw += raw;
    evidenceBytesReduced += reduced;
    const stalls = numberOrZero(annotations.creditStallCount);
    evidenceCreditStallCount += stalls;
    evidenceCreditStallMs += numberOrZero(annotations.creditStallMs);
    if (stalls > 0) sessionsWithCreditStalls += 1;
    if (reduced > 2 * 1024 * 1024) sessionsOver2MiBReduced += 1;
  }
  const evidenceCoverage = opened === 0 ? 0 : (evidenceLogs.length / opened) * 100;
  const fallbackLogRowsBeforeChaos = fallbackLogs.filter(({ row }) => !logIsAfterChaos(row));
  const fallbackLogsWithReason = fallbackLogs.filter(
    ({ annotations }) => typeof annotations.reason === "string",
  ).length;
  const fallbackLogsBeforeChaosWithReason = fallbackLogRowsBeforeChaos.filter(
    ({ annotations }) => typeof annotations.reason === "string",
  ).length;
  const fallbackLogsAfterChaosWithReason = fallbackLogsAfterChaos.filter(
    ({ annotations }) => typeof annotations.reason === "string",
  ).length;
  const fatalOutputOverflow = fatalDelta.output_overflow ?? 0;
  const creditStallStuckSessions =
    fatalOutputOverflow + (timeouts > 0 && sessionsWithCreditStalls > 0 ? timeouts : 0);

  const processRows = processSamples.rows;
  const firstProcess = processRows[0];
  const lastProcess = processRows[processRows.length - 1];
  const daemonRowsAll = processRows.filter(
    (row) => isRecord(row.daemon) && row.daemon.probeAvailable === true,
  );
  const chaosElapsed =
    chaosKillEvent === undefined ? Number.POSITIVE_INFINITY : elapsedOf(chaosKillEvent);
  const daemonRows = daemonRowsAll.filter((row) => elapsedOf(row) <= chaosElapsed);
  const daemonPids = [
    ...new Set(
      daemonRowsAll
        .map((row) => numberOrZero(isRecord(row.daemon) ? row.daemon.pid : 0))
        .filter((pid) => pid > 0),
    ),
  ];
  // The memory/leak verdict is a normal-phase measurement too. Post-kill turn
  // traffic intentionally uses the unreduced legacy process plane, so including
  // it would measure chaos fallback rather than daemon-front steady state.
  const memoryProcessRows = processRows.filter((row) => elapsedOf(row) <= chaosElapsed);
  const mainPoints = memoryProcessRows
    .map((row) => {
      const main = isRecord(row.main) ? row.main : {};
      return { elapsedMs: elapsedOf(row), value: numberOrZero(main.heapUsedBytes) };
    })
    .filter((point) => point.value > 0);
  const daemonPoints = daemonRows
    .map((row) => {
      const daemon = isRecord(row.daemon) ? row.daemon : {};
      return {
        elapsedMs: elapsedOf(row),
        value: numberOrZero(daemon.rssBytes),
        pid: numberOrZero(daemon.pid),
      };
    })
    .filter((point) => point.value > 0);
  const mainHeapSlope = linearSlopePerHour(mainPoints);
  // A daemon PID replacement after chaos creates a discontinuity. Use only the
  // longest same-PID suffix for the slope so the intentional restart is not
  // mistaken for either growth or shrinkage.
  const finalDaemonPid = daemonPoints[daemonPoints.length - 1]?.pid;
  const finalDaemonEpoch =
    finalDaemonPid === undefined
      ? []
      : daemonPoints.filter((point) => point.pid === finalDaemonPid);
  const daemonRssSlope = linearSlopePerHour(finalDaemonEpoch);
  const firstMainHeap = mainPoints[0]?.value ?? 0;
  const lastMainHeap = mainPoints[mainPoints.length - 1]?.value ?? 0;
  const firstDaemonRss = finalDaemonEpoch[0]?.value ?? 0;
  const lastDaemonRss = finalDaemonEpoch[finalDaemonEpoch.length - 1]?.value ?? 0;
  const peakDaemonRss = daemonRows.reduce((peak, row) => {
    const daemon = isRecord(row.daemon) ? row.daemon : {};
    return Math.max(peak, numberOrZero(daemon.peakRssBytes), numberOrZero(daemon.rssBytes));
  }, 0);
  const cpuPercent = (
    start: Row | undefined,
    end: Row | undefined,
    selector: (row: Row) => Row,
  ) => {
    if (start === undefined || end === undefined) return 0;
    const elapsed = Math.max(1, elapsedOf(end) - elapsedOf(start));
    const first = selector(start);
    const last = selector(end);
    const cpuMs =
      numberOrZero(last.userCpuMs) +
      numberOrZero(last.systemCpuMs) -
      numberOrZero(first.userCpuMs) -
      numberOrZero(first.systemCpuMs);
    return (cpuMs / elapsed) * 100;
  };
  const mainCpuPct = cpuPercent(firstProcess, lastProcess, (row) =>
    isRecord(row.main) ? row.main : {},
  );
  const firstDaemonRow = daemonRows[0];
  const lastDaemonRow = daemonRows[daemonRows.length - 1];
  const daemonCpuPct = cpuPercent(firstDaemonRow, lastDaemonRow, (row) =>
    isRecord(row.daemon) ? row.daemon : {},
  );

  const durationMinutes = numberOrZero(summary.durationMs) / 60_000;
  const minReductionPct = (() => {
    const cliConfig = isRecord(runConfig.cli) ? runConfig.cli : {};
    return numberOrNull(cliConfig.minReductionPct) ?? 30;
  })();
  const chaosInjected = harness.rows.some((row) => row.type === "chaos-daemon-kill");
  const chaosRequested = (() => {
    const cliConfig = isRecord(runConfig.cli) ? runConfig.cli : {};
    return cliConfig.chaosDaemonKill !== false;
  })();

  // Process heaps normally step up while caches and compiler artifacts warm. A
  // leak signal therefore emphasizes the second half of the measured run,
  // falling back to all samples only when a short run has too few later points.
  const memoryWindowMs = mainPoints[mainPoints.length - 1]?.elapsedMs ?? durationMinutes * 60_000;
  const secondHalfStartMs = memoryWindowMs / 2;
  const secondHalfPoints = <T extends { readonly elapsedMs: number }>(points: ReadonlyArray<T>) => {
    const pointsInSecondHalf = points.filter((point) => point.elapsedMs >= secondHalfStartMs);
    return pointsInSecondHalf.length >= 3 ? pointsInSecondHalf : [...points];
  };
  const mainHeapSecondHalfSlope = linearSlopePerHour(secondHalfPoints(mainPoints));
  const daemonRssSecondHalfSlope = linearSlopePerHour(secondHalfPoints(finalDaemonEpoch));

  const leakStatus = (() => {
    if (durationMinutes < 20) return "WARN — run too short for a leak conclusion";
    const mainGrowth = lastMainHeap - firstMainHeap;
    const daemonGrowth = lastDaemonRss - firstDaemonRss;
    if (
      (mainHeapSecondHalfSlope > 50 && mainGrowth > 100 * 1024 * 1024) ||
      (daemonRssSecondHalfSlope > 50 && daemonGrowth > 100 * 1024 * 1024)
    ) {
      return "FAIL — sustained large positive memory slope in the second half";
    }
    if (mainHeapSecondHalfSlope > 20 || daemonRssSecondHalfSlope > 20)
      return "WARN — positive second-half slope needs a longer run";
    if (mainHeapSlope > 20 || daemonRssSlope > 20)
      return "PASS — positive full-run slope is explained by warm-up; second half is flat";
    return "PASS — no sustained leak-sized memory slope";
  })();

  const chaosContinuityValidated =
    chaosInjected &&
    fatalEvidenceAfterChaos.length > 0 &&
    completedAfterChaos > 0 &&
    (openedLogsAfterChaos.length > 0 ||
      (postChaosFallbackTotal > 0 &&
        fallbackLogsAfterChaosWithReason === fallbackLogsAfterChaos.length));
  const checks = [
    {
      name: "Normal-phase fatal rate stays at zero",
      pass: fatalTotal === 0,
      value: `${fatalTotal} normal-phase fatals (${rollbackFatal} rollback-class daemon/protocol); ${postChaosFatalTotal} after deliberate daemon kill`,
    },
    {
      name: "Normal-phase fallbacks are absent or explained",
      pass: fallbackTotal === 0 || fallbackLogsBeforeChaosWithReason === fallbackTotal,
      value: `${fallbackTotal}/${Math.max(1, sessionOutcomeTotal)} normal-phase sessions (${fmtPct(pct(fallbackTotal, Math.max(1, sessionOutcomeTotal)))}); ${postChaosFallbackTotal} explained post-chaos fallback outcomes`,
    },
    {
      name: "Expected normal-phase byte reduction is present",
      pass: rawIn > 0 && reductionPct >= minReductionPct,
      value: `${fmtPct(reductionPct)} (${fmtMb(reducedOut)} reduced out / ${fmtMb(rawIn)} raw in); floor ${minReductionPct}%`,
    },
    {
      name: "No credit-stall-driven stuck sessions",
      pass: creditStallStuckSessions === 0,
      value: `${creditStallDelta} normal-phase stalls, ${sessionsWithCreditStalls} stalled sessions, ${timeouts} harness timeouts, ${fatalOutputOverflow} output-overflow fatals`,
    },
    {
      name: "Session evidence coverage",
      pass: opened === 0 || evidenceCoverage >= 95,
      value: `${evidenceLogs.length}/${opened} opened sessions (${fmtPct(evidenceCoverage)})`,
    },
    {
      name: "Memory growth / leak screen",
      pass: !leakStatus.startsWith("FAIL"),
      value: leakStatus,
    },
    {
      name: "Daemon-kill fatal handling and user continuity",
      pass: !chaosRequested || chaosContinuityValidated,
      value: chaosInjected
        ? `${fatalEvidenceAfterChaos.length} fatal daemon-front sessions after kill; ${failedAfterChaos} failed and ${completedAfterChaos} completed turns after kill; ${postChaosFallbackTotal} explained legacy fallbacks; ${openedLogsAfterChaos.length} daemon-front reopens`
        : chaosRequested
          ? "kill requested but not injected"
          : "disabled",
    },
    {
      name: "Large-output credit path exercised",
      pass: sessionsOver2MiBReduced > 0,
      value: `${sessionsOver2MiBReduced} sessions emitted >2 MiB reduced output`,
    },
  ];

  const failures = checks.filter((check) => !check.pass);
  const warnings = [
    ...(durationMinutes < 20
      ? ["run shorter than 20 minutes; memory evidence is preliminary"]
      : []),
    ...(unmatchedTurnStarts > 0
      ? [`${unmatchedTurnStarts} turn starts had no turn-end event`]
      : []),
    ...(malformedLines > 0 ? [`${malformedLines} malformed NDJSON lines were ignored`] : []),
    ...(missingArtifacts.length > 0 ? [`missing artifacts: ${missingArtifacts.join(", ")}`] : []),
    ...((statusCounts.completed ?? 0) === 0 ? ["no completed turns"] : []),
    ...(interruptsSent > 0 && interrupted === 0
      ? ["no sent interrupt produced an interrupted terminal turn"]
      : []),
    ...(interruptErrors > 0 ? [`${interruptErrors} interrupt calls returned adapter errors`] : []),
    ...(sessionsOver2MiBReduced > 0 && evidenceCreditStallCount === 0
      ? [
          `${sessionsOver2MiBReduced} sessions crossed the initial output-credit window without a measured stall; credit replenishment was fast enough or semantic slow-consumer backpressure did not reach the daemon`,
        ]
      : []),
  ];

  const verdict =
    failures.length === 0 ? (warnings.length === 0 ? "PASS" : "PASS WITH WARNINGS") : "FAIL";
  const generatedAt = new Date().toISOString();
  const lines: Array<string> = [];
  lines.push(`# ${providerLogName} daemon-front soak evidence report`);
  lines.push("");
  lines.push(`Generated: \`${generatedAt}\``);
  lines.push(`Artifact directory: \`${outDir}\``);
  lines.push(
    `Run window: \`${stringOrNull(summary.startedAt) ?? "unknown"}\` → \`${stringOrNull(summary.endedAt) ?? "unknown"}\` (${durationMinutes.toFixed(1)} min)`,
  );
  lines.push(`Verdict: **${verdict}**`);
  lines.push("");
  lines.push("## Default-on readiness checks");
  lines.push("");
  lines.push("| Check | Result | Evidence |");
  lines.push("| --- | --- | --- |");
  for (const check of checks)
    lines.push(`| ${check.name} | ${check.pass ? "PASS" : "FAIL"} | ${check.value} |`);
  lines.push("");
  if (warnings.length > 0) {
    lines.push("### Warnings");
    lines.push("");
    for (const warning of warnings) lines.push(`- ${warning}`);
    lines.push("");
  }
  lines.push("## Workload realism");
  lines.push("");
  lines.push("| Signal | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Turn starts / ends | ${turnStarts.length} / ${turnEnds.length} |`);
  lines.push(
    `| Workload mix | ${
      Object.entries(workloadCounts)
        .map(([key, value]) => `${key}: ${value}`)
        .join(", ") || "none"
    } |`,
  );
  lines.push(
    `| Terminal statuses | ${
      Object.entries(statusCounts)
        .map(([key, value]) => `${key}: ${value}`)
        .join(", ") || "none"
    } |`,
  );
  lines.push(`| Max concurrent active turns | ${maxConcurrentTurns} |`);
  lines.push(
    `| Interrupts requested / sent / terminal interrupted | ${interruptsRequested} / ${interruptsSent} / ${interrupted} |`,
  );
  lines.push(
    `| Bidirectional control roundtrips requested / answered / errors | ${controlRequests.length} / ${controlResponses.length} / ${controlErrors} |`,
  );
  lines.push(`| Control-roundtrip local response p95 | ${fmtMs(controlP95Ms)} |`);
  lines.push(
    `| Session generations | ${numberOrZero(isRecord(summary.totals) ? summary.totals.sessionGenerations : 0)} |`,
  );
  lines.push(
    `| Human-like pauses | Included between every turn and session generation; see harness implementation |`,
  );
  lines.push("");
  lines.push("## Runbook metric evidence");
  lines.push("");
  lines.push(
    chaosInjected
      ? "The **normal-phase** columns stop at the exact pre-chaos metric sample. The **overall** columns include the deliberate post-kill fallback/failure phase, so they are operational chaos evidence rather than default-on readiness rates."
      : "No daemon-kill phase was injected; normal-phase and overall values are the same.",
  );
  lines.push("");
  lines.push("### `t3_provcore_daemonfront_sessions_total{outcome}`");
  lines.push("");
  lines.push("| Outcome | Normal-phase delta | Normal-phase rate | Overall delta |");
  lines.push("| --- | ---: | ---: | ---: |");
  for (const outcome of [
    "opened",
    "legacy_fallback_custom_spawner",
    "legacy_fallback_nonportable_command",
    "legacy_fallback_unavailable",
    "spawn_failed",
  ]) {
    const value = sessionsDelta[outcome] ?? 0;
    lines.push(
      `| ${outcome} | ${value} | ${fmtPct(pct(value, Math.max(1, sessionOutcomeTotal)))} | ${overallSessionsDelta[outcome] ?? 0} |`,
    );
  }
  lines.push("");
  lines.push(`Overall session outcomes including chaos: ${overallSessionOutcomeTotal}.`);
  lines.push("");
  lines.push("### `t3_provcore_daemonfront_fatal_total{reason}`");
  lines.push("");
  lines.push("| Reason | Normal-phase delta | Overall delta | Classification |");
  lines.push("| --- | ---: | ---: | --- |");
  for (const reason of [
    "daemon_death",
    "protocol_error",
    "spawn_failure",
    "output_overflow",
    "stdin_gap",
  ]) {
    const rollbackClass =
      reason === "daemon_death" || reason === "protocol_error" ? "rollback-class" : "fatal";
    lines.push(
      `| ${reason} | ${fatalDelta[reason] ?? 0} | ${overallFatalDelta[reason] ?? 0} | ${rollbackClass} |`,
    );
  }
  lines.push("");
  lines.push(
    `Fatal warning log rows: ${fatalWarningLogs.length} total, ${fatalWarningsBeforeChaos} before chaos and ${fatalWarningsAfterChaos.length} after. Normal-phase fatal rate per opened daemon-front session: ${fmtPct(pct(fatalTotal, Math.max(1, opened)))}; overall fatal count: ${overallFatalTotal}.`,
  );
  lines.push("");
  lines.push("### `t3_provcore_daemonfront_bytes_total{direction}`");
  lines.push("");
  lines.push("| Direction | Normal-phase delta | Meaning |");
  lines.push("| --- | ---: | --- |");
  lines.push(`| raw_in | ${rawIn} (${fmtMb(rawIn)}) | child stdout bytes admitted to reducer |`);
  lines.push(
    `| reduced_out | ${reducedOut} (${fmtMb(reducedOut)}) | bytes emitted after reducer coalescing/filtering |`,
  );
  lines.push(
    `| reduction | ${reductionBytes} (${fmtMb(reductionBytes)}) | ${fmtPct(reductionPct)} fewer bytes than raw input |`,
  );
  lines.push("");
  lines.push(
    `Overall bytes including the chaos boundary: raw_in ${overallRawIn} (${fmtMb(overallRawIn)}), reduced_out ${overallReducedOut} (${fmtMb(overallReducedOut)}). Session-evidence byte totals (including fatal rows whose final daemon stats may be absent): raw ${fmtMb(evidenceBytesRaw)}, reduced ${fmtMb(evidenceBytesReduced)}.`,
  );
  lines.push("");
  lines.push(
    provider === "codex"
      ? "For codex this ratio compares raw app-server JSON frames with semantic increment payloads plus raw passthrough frames. Final item-completion duplication is intentionally included, so this is the end-to-end ratio relevant to default-on readiness rather than a hot-delta-only benchmark."
      : "This ratio intentionally includes the final assistant/result duplication present in realistic stream-json workloads, so it is lower than the older hot-delta-only benchmark but is the end-to-end ratio relevant to default-on readiness.",
  );
  lines.push("");
  lines.push("### `t3_provcore_daemonfront_session_duration_ms`");
  lines.push("");
  lines.push(
    `Observed sessions in histogram delta: ${durationCount}; mean session lifetime: ${fmtMs(durationMean)}; cumulative duration sum: ${fmtMs(durationSum)}.`,
  );
  lines.push("");
  lines.push("### `t3_provcore_daemonfront_credit_stall_total`");
  lines.push("");
  lines.push(
    `Metric delta: ${creditStallDelta}. Session evidence totals: ${evidenceCreditStallCount} stalls / ${fmtMs(evidenceCreditStallMs)} across ${sessionsWithCreditStalls} sessions. Large-output validation: ${sessionsOver2MiBReduced} sessions exceeded the initial 2 MiB output-credit window in reduced bytes.`,
  );
  lines.push("");
  lines.push("## Structured evidence-log coverage");
  lines.push("");
  lines.push("| Exact log message | Count | Notes |");
  lines.push("| --- | ---: | --- |");
  lines.push(
    `| Provcore ${providerLogName} daemon-front process opened | ${openedLogs.length} | daemon-front process/query opened |`,
  );
  lines.push(
    `| Provcore ${providerLogName} daemon-front session evidence | ${evidenceLogs.length} | terminal outcome plus bytes/credit/failure fields |`,
  );
  lines.push(
    `| Provcore ${providerLogName} daemon-front fell back to legacy local spawn | ${fallbackLogs.length} | ${fallbackLogsWithReason} rows carry a structured reason |`,
  );
  lines.push("");
  lines.push(
    "Session evidence outcomes: " +
      (Object.entries(evidenceOutcomeCounts)
        .map(([key, value]) => `${key}: ${value}`)
        .join(", ") || "none"),
  );
  lines.push("");
  lines.push("## Chaos and failure-injection evidence");
  lines.push("");
  lines.push("| Injection | Evidence |");
  lines.push("| --- | --- |");
  lines.push(
    `| Exact-PID daemon kill | ${chaosInjected ? `injected; ${fatalEvidenceAfterChaos.length} daemon-front sessions became fatal, ${failedAfterChaos} turns failed, ${completedAfterChaos} turns completed afterwards, ${postChaosFallbackTotal} explained legacy fallbacks, ${openedLogsAfterChaos.length} daemon-front reopens` : chaosRequested ? "requested but no injection event found" : "disabled for this run"} |`,
  );
  lines.push(
    `| Abrupt interruptTurn | ${interruptsRequested} requested, ${interruptsSent} sent, ${interrupted} interrupted, ${cancelled} cancelled, ${failed} failed, ${interruptErrors} interrupt-call errors |`,
  );
  lines.push(
    `| Server-initiated control roundtrip | ${controlRequests.length} requests observed while output streamed; ${controlResponses.length} responses written, ${controlErrors} errors, local response p95 ${fmtMs(controlP95Ms)} |`,
  );
  lines.push(
    `| Slow consumer | Last worker delayed adapter events when configured; workload table records per-turn slowConsumer flags |`,
  );
  lines.push(
    `| Harness anomalies | ${timeouts} timeouts, ${streamErrors} stream errors, ${unmatchedTurnStarts} unmatched turn starts |`,
  );
  lines.push("");
  lines.push("## Process and memory evidence");
  lines.push("");
  lines.push("| Process | Memory evidence | CPU evidence | PID evidence |");
  lines.push("| --- | --- | --- | --- |");
  lines.push(
    `| main harness/adapter | heap ${fmtMb(firstMainHeap)} → ${fmtMb(lastMainHeap)}, slope ${mainHeapSlope.toFixed(1)} MiB/h full / ${mainHeapSecondHalfSlope.toFixed(1)} MiB/h second-half | mean ${mainCpuPct.toFixed(1)}% of one core | pid ${numberOrZero(isRecord(firstProcess?.main) ? firstProcess.main.pid : 0)} |`,
  );
  lines.push(
    `| stego-poold | RSS ${fmtMb(firstDaemonRss)} → ${fmtMb(lastDaemonRss)} in the pre-chaos/final PID epoch, peak ${fmtMb(peakDaemonRss)}, slope ${daemonRssSlope.toFixed(1)} MiB/h full / ${daemonRssSecondHalfSlope.toFixed(1)} MiB/h second-half | mean ${daemonCpuPct.toFixed(1)}% of one core | observed PIDs: ${daemonPids.join(", ") || "none"} |`,
  );
  lines.push("");
  lines.push(
    `Leak screen: ${leakStatus}. Daemon RSS uses samples up to the intentional kill (or the full run when chaos is disabled) and only one same-PID epoch, so process death is not mistaken for memory shrinkage.`,
  );
  lines.push("");
  lines.push("## Artifact integrity and reproduction");
  lines.push("");
  lines.push(
    `Malformed NDJSON lines ignored: ${malformedLines}. Missing artifacts: ${missingArtifacts.length === 0 ? "none" : missingArtifacts.join(", ")}.`,
  );
  lines.push("");
  lines.push("Reproduce with:");
  lines.push("");
  lines.push("```sh");
  lines.push(
    `node apps/server/scripts/soak-daemon-front.ts --provider ${provider} --duration-minutes ${numberOrZero(isRecord(runConfig.cli) ? runConfig.cli.durationMinutes : 120)} --out-dir ${outDir}`,
  );
  lines.push("node apps/server/scripts/report-daemon-front-soak.ts --out-dir " + outDir);
  lines.push("```");
  lines.push("");
  lines.push(
    "Raw artifacts: `run-config.json`, `summary.json`, `harness-events.ndjson`, `effect-log.ndjson`, `process-samples.ndjson`, `metric-samples.ndjson`.",
  );
  lines.push("");
  return {
    markdown: `${lines.join("\n")}\n`,
    verdict,
    failures: failures.map((failure) => failure.name),
    warnings,
  };
}

const cli = parseCli(process.argv.slice(2));
const rendered = renderReport(cli.outDir);
const outputPath = cli.outputPath ?? NodePath.join(cli.outDir, "evidence-report.md");
NodeFS.writeFileSync(outputPath, rendered.markdown);
console.log(`daemon-front soak evidence report: ${outputPath}`);
console.log(`verdict: ${rendered.verdict}`);
if (rendered.warnings.length > 0) console.log(`warnings: ${rendered.warnings.join("; ")}`);
if (rendered.failures.length > 0) console.error(`failed checks: ${rendered.failures.join("; ")}`);
if (cli.strict && rendered.failures.length > 0) process.exit(1);
