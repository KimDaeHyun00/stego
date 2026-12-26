// @effect-diagnostics nodeBuiltinImport:off - Admission needs the host's own inexpensive memory and CPU counters.
import * as NodeOS from "node:os";

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

export interface HostPressureDecision {
  readonly hold: boolean;
  readonly reason: string | null;
}

export interface HostPressureDetails extends HostPressureDecision {
  readonly memoryHold: boolean;
  readonly cpuHold: boolean;
  readonly freeBytes: number;
  readonly totalBytes: number;
  readonly freeRatio: number;
  readonly heapUsedBytes: number;
  readonly rssBytes: number;
  readonly cpuBusyRatio: number | null;
}

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

// Admission is deliberately late rather than predictive. Memory must be scarce both absolutely
// and relatively, so 95% RAM use alone never holds a host with ample free memory.
const MIN_FREE_MEMORY_BYTES = GiB;
const MIN_FREE_MEMORY_RATIO = 0.04;
// Process-local soft trim limits catch server RSS/heap growth on large-RAM hosts well before OOM
// while remaining safely above normal steady-state and test-runner footprints.
const DEFAULT_PROCESS_HEAP_SOFT_LIMIT_BYTES = Math.round(1.5 * GiB);
const DEFAULT_PROCESS_RSS_SOFT_LIMIT_BYTES = Math.round(2.5 * GiB);

// CPU use is a delta between synchronous callers. The first reading only warms the baseline.
// A fresh 95%+ busy delta holds new work; the latch clears at 85% so recovery does not flicker.
const CPU_BUSY_ENTER = 0.95;
const CPU_BUSY_EXIT = 0.85;
const CPU_SAMPLE_MAX_AGE_MS = 30_000;
const DEFAULT_WAIT_CHECK_INTERVAL_MS = 5_000;

interface CpuCounters {
  readonly at: number;
  readonly count: number;
  readonly idle: number;
  readonly total: number;
}

interface CpuMonitor {
  baseline: CpuCounters | null;
  /** The freshest measured busy ratio while the hysteresis latch is held; null when unheld. */
  heldBusy: number | null;
  /** Latest valid CPU-time busy ratio (0..1), or null until a fresh delta exists. */
  lastBusy: number | null;
}

const cpuMonitor: CpuMonitor = {
  baseline: null,
  heldBusy: null,
  lastBusy: null,
};

function readCpuCounters(at: number): CpuCounters | null {
  const cpus = NodeOS.cpus();
  if (cpus.length === 0) return null;
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const { times } = cpu;
    const values = [times.user, times.nice, times.sys, times.idle, times.irq];
    if (values.some((value) => !Number.isFinite(value) || value < 0)) return null;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  if (total <= 0) return null;
  return { at, count: cpus.length, idle, total };
}

function resetCpuMonitor(baseline: CpuCounters | null) {
  cpuMonitor.baseline = baseline;
  cpuMonitor.heldBusy = null;
  cpuMonitor.lastBusy = null;
}

function updateCpuPressure(at: number) {
  const current = readCpuCounters(at);
  if (current === null) {
    resetCpuMonitor(null);
    return;
  }

  const previous = cpuMonitor.baseline;
  if (previous === null) {
    resetCpuMonitor(current);
    return;
  }

  const age = current.at - previous.at;
  if (
    age < 0 ||
    age > CPU_SAMPLE_MAX_AGE_MS ||
    current.count !== previous.count ||
    current.total < previous.total ||
    current.idle < previous.idle
  ) {
    resetCpuMonitor(current);
    return;
  }

  const totalDelta = current.total - previous.total;
  if (totalDelta === 0) {
    // Counter resolution can miss a close pair of calls. Keep the older baseline; if the
    // counters have really stopped, that baseline ages out instead of pinning the latch.
    return;
  }

  const idleDelta = current.idle - previous.idle;
  const busy = Math.min(1, Math.max(0, 1 - idleDelta / totalDelta));
  cpuMonitor.baseline = current;
  cpuMonitor.lastBusy = busy;
  if (busy >= CPU_BUSY_ENTER) cpuMonitor.heldBusy = busy;
  else if (busy <= CPU_BUSY_EXIT) cpuMonitor.heldBusy = null;
  else if (cpuMonitor.heldBusy !== null) cpuMonitor.heldBusy = busy;
}

interface MemoryMetrics {
  readonly freeBytes: number;
  readonly freeRatio: number;
  readonly totalBytes: number;
  readonly low: boolean;
}

function readMemoryMetrics(): MemoryMetrics {
  const totalBytes = NodeOS.totalmem();
  const freeBytes = NodeOS.freemem();
  if (
    !Number.isFinite(totalBytes) ||
    !Number.isFinite(freeBytes) ||
    totalBytes <= 0 ||
    freeBytes < 0
  ) {
    return { freeBytes: 0, freeRatio: 0, totalBytes: 0, low: false };
  }
  const freeRatio = freeBytes / totalBytes;
  const low = freeBytes < MIN_FREE_MEMORY_BYTES && freeRatio < MIN_FREE_MEMORY_RATIO;
  return { freeBytes, freeRatio, totalBytes, low };
}

const formatBytes = (bytes: number) =>
  bytes >= GiB ? `${(bytes / GiB).toFixed(1)} GiB` : `${(bytes / MiB).toFixed(0)} MiB`;

const formatPercent = (value: number) => `${(value * 100).toFixed(1)}%`;

function evaluateHostPressure(): {
  readonly hold: boolean;
  readonly memoryHold: boolean;
  readonly cpuHold: boolean;
  readonly reasons: ReadonlyArray<string>;
  readonly reason: string | null;
  readonly memory: MemoryMetrics;
  readonly cpuBusyRatio: number | null;
} {
  updateCpuPressure(NodeOS.uptime() * 1000);

  const reasons: Array<string> = [];
  const memory = readMemoryMetrics();
  const memoryHold = memory.low;
  const cpuHold = cpuMonitor.heldBusy !== null;
  if (memoryHold) {
    reasons.push(
      `free RAM is ${formatBytes(memory.freeBytes)} (${formatPercent(memory.freeRatio)} of ${formatBytes(memory.totalBytes)}), below both the ${formatBytes(MIN_FREE_MEMORY_BYTES)} and ${formatPercent(MIN_FREE_MEMORY_RATIO)} admission floors`,
    );
  }
  if (cpuMonitor.heldBusy !== null) {
    reasons.push(
      `CPU was ${formatPercent(cpuMonitor.heldBusy)} busy across the latest fresh CPU-time delta`,
    );
  }

  return {
    hold: memoryHold || cpuHold,
    memoryHold,
    cpuHold,
    reasons,
    reason: reasons.length === 0 ? null : reasons.join("; "),
    memory,
    cpuBusyRatio: cpuMonitor.heldBusy ?? cpuMonitor.lastBusy,
  };
}

/**
 * Reads the execution host once and decides only whether new work should be held. It never
 * acts on running work. CPU pressure uses cumulative processor-time deltas: os.loadavg() is
 * intentionally not a fallback because Windows reports zero for it and Unix load also counts
 * non-CPU waits. A first, zero, unsupported, or stale CPU reading therefore means no CPU hold.
 */
export function readHostPressure(): HostPressureDecision {
  const { hold, reason } = evaluateHostPressure();
  return { hold, reason };
}

export function readHostPressureDetails(options?: {
  readonly maxHeapUsedBytes?: number | null;
  readonly maxRssBytes?: number | null;
  readonly readProcessMemory?: () => { readonly heapUsed: number; readonly rss: number };
}): HostPressureDetails {
  const host = evaluateHostPressure();
  const processMemory = options?.readProcessMemory?.() ?? process.memoryUsage();
  const maxHeapUsedBytes =
    options?.maxHeapUsedBytes === undefined
      ? DEFAULT_PROCESS_HEAP_SOFT_LIMIT_BYTES
      : options.maxHeapUsedBytes;
  const maxRssBytes =
    options?.maxRssBytes === undefined ? DEFAULT_PROCESS_RSS_SOFT_LIMIT_BYTES : options.maxRssBytes;

  const processHeapHigh =
    maxHeapUsedBytes !== null &&
    Number.isFinite(maxHeapUsedBytes) &&
    maxHeapUsedBytes > 0 &&
    processMemory.heapUsed >= maxHeapUsedBytes;
  const processRssHigh =
    maxRssBytes !== null &&
    Number.isFinite(maxRssBytes) &&
    maxRssBytes > 0 &&
    processMemory.rss >= maxRssBytes;

  const reasons = [...host.reasons];
  if (processHeapHigh) {
    reasons.push(
      `process heap is ${formatBytes(processMemory.heapUsed)}, at or above the ${formatBytes(maxHeapUsedBytes)} soft trim limit`,
    );
  }
  if (processRssHigh) {
    reasons.push(
      `process RSS is ${formatBytes(processMemory.rss)}, at or above the ${formatBytes(maxRssBytes)} soft trim limit`,
    );
  }

  const memoryHold = host.memoryHold || processHeapHigh || processRssHigh;
  const cpuHold = host.cpuHold;
  return {
    hold: memoryHold || cpuHold,
    memoryHold,
    cpuHold,
    reason: reasons.length === 0 ? null : reasons.join("; "),
    freeBytes: host.memory.freeBytes,
    totalBytes: host.memory.totalBytes,
    freeRatio: host.memory.freeRatio,
    heapUsedBytes: processMemory.heapUsed,
    rssBytes: processMemory.rss,
    cpuBusyRatio: host.cpuBusyRatio,
  };
}

interface PressureWaiter {
  readonly readPressure: () => HostPressureDecision;
  readonly isDefaultReader: boolean;
  readonly checkIntervalMs: number;
  readonly wake: () => void;
}

const pressureWaiters = new Set<PressureWaiter>();
let monitorTimer: ReturnType<typeof setTimeout> | null = null;
let monitorIntervalMs: number | null = null;

function stopMonitor() {
  if (monitorTimer !== null) {
    clearTimeout(monitorTimer);
    monitorTimer = null;
  }
  monitorIntervalMs = null;
}

function desiredMonitorIntervalMs(): number {
  let minimum = DEFAULT_WAIT_CHECK_INTERVAL_MS;
  for (const waiter of pressureWaiters) {
    if (waiter.checkIntervalMs < minimum) {
      minimum = waiter.checkIntervalMs;
    }
  }
  return minimum;
}

function scheduleMonitor() {
  if (pressureWaiters.size === 0) {
    stopMonitor();
    return;
  }
  const nextInterval = desiredMonitorIntervalMs();
  if (monitorTimer !== null && monitorIntervalMs === nextInterval) {
    return;
  }
  stopMonitor();
  monitorIntervalMs = nextInterval;
  // @effect-diagnostics-next-line globalTimers:off - Single process-wide waiter monitor coordinates synchronous notifyHostPressureRecheck calls with zero timers when idle.
  monitorTimer = setTimeout(() => {
    monitorTimer = null;
    monitorIntervalMs = null;
    recheckPressureWaiters();
  }, nextInterval);
  monitorTimer.unref?.();
}

function recheckPressureWaiters() {
  if (pressureWaiters.size === 0) {
    stopMonitor();
    return;
  }
  // Share a single OS sample across default-reader waiters so N blocked jobs do not skew CPU deltas.
  let cachedDefaultDecision: HostPressureDecision | undefined;
  const cleared: Array<PressureWaiter> = [];
  for (const waiter of pressureWaiters) {
    let decision: HostPressureDecision;
    try {
      if (waiter.isDefaultReader) {
        cachedDefaultDecision ??= readHostPressure();
        decision = cachedDefaultDecision;
      } else {
        decision = waiter.readPressure();
      }
    } catch {
      decision = { hold: false, reason: null };
    }
    if (!decision.hold) {
      cleared.push(waiter);
    }
  }
  for (const waiter of cleared) {
    pressureWaiters.delete(waiter);
    waiter.wake();
  }
  if (pressureWaiters.size === 0) {
    stopMonitor();
  } else {
    scheduleMonitor();
  }
}

/**
 * Triggers an immediate re-evaluation for any fiber parked in `waitForHostPressureClear`.
 * No-op with zero OS reads when no waiters are registered.
 */
export function notifyHostPressureRecheck(): void {
  if (pressureWaiters.size === 0) return;
  recheckPressureWaiters();
}

/**
 * Parks the caller until host pressure clears using a single process-wide monitor timer that
 * consumes zero timers and zero CPU whenever no waiters are parked.
 */
export const waitForHostPressureClear: (options?: {
  readonly checkIntervalMs?: number;
  readonly readPressure?: () => HostPressureDecision;
}) => Effect.Effect<void> = Effect.fn("HostPressure.waitForHostPressureClear")(function* (options) {
  const isDefaultReader = options?.readPressure === undefined;
  const readPressure = options?.readPressure ?? readHostPressure;
  if (!readPressure().hold) {
    return;
  }
  const checkIntervalMs = Math.max(
    1,
    Math.floor(options?.checkIntervalMs ?? DEFAULT_WAIT_CHECK_INTERVAL_MS),
  );
  const cleared = yield* Deferred.make<void>();
  const waiter: PressureWaiter = {
    readPressure,
    isDefaultReader,
    checkIntervalMs,
    wake: () => {
      Deferred.doneUnsafe(cleared, Exit.void);
    },
  };
  yield* Effect.acquireUseRelease(
    Effect.sync(() => {
      pressureWaiters.add(waiter);
      scheduleMonitor();
    }),
    () => Deferred.await(cleared),
    () =>
      Effect.sync(() => {
        pressureWaiters.delete(waiter);
        if (pressureWaiters.size === 0) {
          stopMonitor();
        } else {
          scheduleMonitor();
        }
      }),
  );
});
