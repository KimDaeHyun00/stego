// @effect-diagnostics nodeBuiltinImport:off - Admission needs the host's own inexpensive memory and CPU counters.
import * as NodeOS from "node:os";

export interface HostPressureDecision {
  readonly hold: boolean;
  readonly reason: string | null;
}

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

// Admission is deliberately late rather than predictive. Memory must be scarce both absolutely
// and relatively, so 95% RAM use alone never holds a host with ample free memory.
const MIN_FREE_MEMORY_BYTES = GiB;
const MIN_FREE_MEMORY_RATIO = 0.04;

// CPU use is a delta between synchronous callers. The first reading only warms the baseline.
// A fresh 95%+ busy delta holds new work; the latch clears at 85% so recovery does not flicker.
const CPU_BUSY_ENTER = 0.95;
const CPU_BUSY_EXIT = 0.85;
const CPU_SAMPLE_MAX_AGE_MS = 30_000;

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
}

const cpuMonitor: CpuMonitor = {
  baseline: null,
  heldBusy: null,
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
  if (busy >= CPU_BUSY_ENTER) cpuMonitor.heldBusy = busy;
  else if (busy <= CPU_BUSY_EXIT) cpuMonitor.heldBusy = null;
  else if (cpuMonitor.heldBusy !== null) cpuMonitor.heldBusy = busy;
}

interface MemoryPressure {
  readonly freeBytes: number;
  readonly freeRatio: number;
  readonly totalBytes: number;
}

function readMemoryPressure(): MemoryPressure | null {
  const totalBytes = NodeOS.totalmem();
  const freeBytes = NodeOS.freemem();
  if (
    !Number.isFinite(totalBytes) ||
    !Number.isFinite(freeBytes) ||
    totalBytes <= 0 ||
    freeBytes < 0
  ) {
    return null;
  }
  const freeRatio = freeBytes / totalBytes;
  if (freeBytes >= MIN_FREE_MEMORY_BYTES || freeRatio >= MIN_FREE_MEMORY_RATIO) return null;
  return { freeBytes, freeRatio, totalBytes };
}

const formatBytes = (bytes: number) =>
  bytes >= GiB ? `${(bytes / GiB).toFixed(1)} GiB` : `${(bytes / MiB).toFixed(0)} MiB`;

const formatPercent = (value: number) => `${(value * 100).toFixed(1)}%`;

/**
 * Reads the execution host once and decides only whether new work should be held. It never
 * acts on running work. CPU pressure uses cumulative processor-time deltas: os.loadavg() is
 * intentionally not a fallback because Windows reports zero for it and Unix load also counts
 * non-CPU waits. A first, zero, unsupported, or stale CPU reading therefore means no CPU hold.
 */
export function readHostPressure(): HostPressureDecision {
  updateCpuPressure(NodeOS.uptime() * 1000);

  const reasons: Array<string> = [];
  const memory = readMemoryPressure();
  if (memory !== null) {
    reasons.push(
      `free RAM is ${formatBytes(memory.freeBytes)} (${formatPercent(memory.freeRatio)} of ${formatBytes(memory.totalBytes)}), below both the ${formatBytes(MIN_FREE_MEMORY_BYTES)} and ${formatPercent(MIN_FREE_MEMORY_RATIO)} admission floors`,
    );
  }
  if (cpuMonitor.heldBusy !== null) {
    reasons.push(
      `CPU was ${formatPercent(cpuMonitor.heldBusy)} busy across the latest fresh CPU-time delta`,
    );
  }

  return reasons.length === 0
    ? { hold: false, reason: null }
    : { hold: true, reason: reasons.join("; ") };
}
