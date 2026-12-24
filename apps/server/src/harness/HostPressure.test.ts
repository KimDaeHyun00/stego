import type * as NodeOS from "node:os";

import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({
  now: 1_000,
  platform: "linux",
  totalmem: 1,
  freemem: 1,
  loadavg: [0, 0, 0],
  cpuReads: 0,
  cpuSnapshots: [] as Array<ReturnType<typeof NodeOS.cpus>>,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOS>();
  return {
    ...actual,
    platform: () => host.platform,
    totalmem: () => host.totalmem,
    freemem: () => host.freemem,
    loadavg: () => host.loadavg,
    uptime: () => host.now / 1000,
    cpus: () => {
      if (host.cpuSnapshots.length === 0) return [];
      const index = Math.min(host.cpuReads, host.cpuSnapshots.length - 1);
      host.cpuReads += 1;
      return host.cpuSnapshots[index]!;
    },
  };
});

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

const cpuSnapshot = (idle: number, busy: number): ReturnType<typeof NodeOS.cpus> => [
  {
    model: "test cpu",
    speed: 1,
    times: { user: busy, nice: 0, sys: 0, idle, irq: 0 },
  },
];

const resetHost = () => {
  host.now = 1_000;
  host.platform = "linux";
  host.totalmem = 32 * GiB;
  host.freemem = 16 * GiB;
  host.loadavg = [0, 0, 0];
  host.cpuReads = 0;
  host.cpuSnapshots = [];
};

beforeEach(() => {
  vi.resetModules();
  resetHost();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const importHostPressure = () => import("./HostPressure.ts");
const advance = (ms: number) => {
  host.now += ms;
};

describe("readHostPressure", () => {
  it("does not hold for 95% RAM use while free memory is still ample", async () => {
    host.totalmem = 32 * GiB;
    host.freemem = Math.floor((32 * GiB * 5) / 100);
    const { readHostPressure } = await importHostPressure();

    expect(readHostPressure()).toEqual({ hold: false, reason: null });
  });

  it("requires free RAM to be both absolutely and relatively scarce, then recovers", async () => {
    const { readHostPressure } = await importHostPressure();

    host.totalmem = 8 * GiB;
    host.freemem = 200 * MiB;
    const critical = readHostPressure();
    expect(critical.hold).toBe(true);
    expect(critical.reason).toContain("free RAM");

    host.freemem = 900 * MiB;
    expect(readHostPressure()).toEqual({ hold: false, reason: null });

    host.totalmem = 64 * GiB;
    host.freemem = 2 * GiB;
    expect(readHostPressure()).toEqual({ hold: false, reason: null });

    host.totalmem = 0;
    host.freemem = 0;
    expect(readHostPressure()).toEqual({ hold: false, reason: null });
  });

  it("warms up before judging CPU time and then holds on a saturated delta", async () => {
    host.cpuSnapshots = [cpuSnapshot(1_000, 10_000), cpuSnapshot(1_000, 10_100)];
    const { readHostPressure } = await importHostPressure();

    expect(readHostPressure()).toEqual({ hold: false, reason: null });
    advance(100);
    const pressured = readHostPressure();
    expect(pressured.hold).toBe(true);
    expect(pressured.reason).toContain("CPU was 100.0% busy");
  });

  it("ignores a zero CPU-time delta without poisoning the next reading", async () => {
    host.cpuSnapshots = [
      cpuSnapshot(1_000, 1_000),
      cpuSnapshot(1_000, 1_000),
      cpuSnapshot(1_000, 1_100),
    ];
    const { readHostPressure } = await importHostPressure();

    expect(readHostPressure()).toEqual({ hold: false, reason: null });
    advance(100);
    expect(readHostPressure()).toEqual({ hold: false, reason: null });
    advance(100);
    expect(readHostPressure().hold).toBe(true);
  });

  it("holds through the CPU hysteresis band and recovers below it", async () => {
    host.cpuSnapshots = [
      cpuSnapshot(1_000, 0),
      cpuSnapshot(1_000, 100),
      cpuSnapshot(1_010, 190),
      cpuSnapshot(1_100, 190),
    ];
    const { readHostPressure } = await importHostPressure();

    expect(readHostPressure().hold).toBe(false);
    advance(100);
    expect(readHostPressure().hold).toBe(true);
    advance(100);
    expect(readHostPressure().hold).toBe(true);
    advance(100);
    expect(readHostPressure()).toEqual({ hold: false, reason: null });
  });

  it("discards stale CPU readings and warms up again before holding", async () => {
    host.cpuSnapshots = [
      cpuSnapshot(1_000, 0),
      cpuSnapshot(1_000, 1_000),
      cpuSnapshot(1_000, 1_100),
      cpuSnapshot(2_000, 1_100),
    ];
    const { readHostPressure } = await importHostPressure();

    expect(readHostPressure().hold).toBe(false);
    advance(31_000);
    expect(readHostPressure().hold).toBe(false);
    advance(100);
    expect(readHostPressure().hold).toBe(true);
    advance(31_000);
    expect(readHostPressure().hold).toBe(false);
  });

  it("treats missing and zeroed CPU counters as unsupported", async () => {
    host.cpuSnapshots = [[], cpuSnapshot(0, 0), cpuSnapshot(0, 0)];
    const { readHostPressure } = await importHostPressure();

    expect(readHostPressure()).toEqual({ hold: false, reason: null });
    advance(100);
    expect(readHostPressure()).toEqual({ hold: false, reason: null });
    advance(100);
    expect(readHostPressure()).toEqual({ hold: false, reason: null });
  });

  it("does not let Windows' zero load average hide CPU-time pressure", async () => {
    host.platform = "win32";
    host.loadavg = [0, 0, 0];
    host.cpuSnapshots = [cpuSnapshot(1_000, 10_000), cpuSnapshot(1_000, 10_100)];
    const { readHostPressure } = await importHostPressure();

    expect(readHostPressure().hold).toBe(false);
    advance(100);
    expect(readHostPressure().hold).toBe(true);
  });
});

describe("readHostPressureDetails", () => {
  it("reports memory, process heap/rss, and cpu busy metrics alongside separate hold flags", async () => {
    host.totalmem = 8 * GiB;
    host.freemem = 200 * MiB;
    host.cpuSnapshots = [cpuSnapshot(1_000, 0), cpuSnapshot(1_000, 100)];
    const { readHostPressureDetails } = await importHostPressure();

    const warmup = readHostPressureDetails();
    expect(warmup.hold).toBe(true);
    expect(warmup.memoryHold).toBe(true);
    expect(warmup.cpuHold).toBe(false);
    expect(warmup.freeBytes).toBe(200 * MiB);
    expect(warmup.totalBytes).toBe(8 * GiB);
    expect(warmup.freeRatio).toBeCloseTo((200 * MiB) / (8 * GiB), 6);
    expect(warmup.heapUsedBytes).toBeGreaterThan(0);
    expect(warmup.rssBytes).toBeGreaterThan(0);
    expect(warmup.cpuBusyRatio).toBeNull();

    advance(100);
    const saturated = readHostPressureDetails();
    expect(saturated.hold).toBe(true);
    expect(saturated.memoryHold).toBe(true);
    expect(saturated.cpuHold).toBe(true);
    expect(saturated.cpuBusyRatio).toBe(1);
    expect(saturated.reason).toContain("free RAM");
    expect(saturated.reason).toContain("CPU was 100.0% busy");
  });

  it("keeps memoryHold false when only CPU is saturated", async () => {
    host.totalmem = 32 * GiB;
    host.freemem = 16 * GiB;
    host.cpuSnapshots = [cpuSnapshot(1_000, 0), cpuSnapshot(1_000, 100)];
    const { readHostPressureDetails } = await importHostPressure();

    const warmup = readHostPressureDetails({
      readProcessMemory: () => ({ heapUsed: 128 * MiB, rss: 256 * MiB }),
    });
    expect(warmup.hold).toBe(false);
    expect(warmup.memoryHold).toBe(false);
    expect(warmup.cpuHold).toBe(false);

    advance(100);
    const cpuOnly = readHostPressureDetails({
      readProcessMemory: () => ({ heapUsed: 128 * MiB, rss: 256 * MiB }),
    });
    expect(cpuOnly.hold).toBe(true);
    expect(cpuOnly.cpuHold).toBe(true);
    expect(cpuOnly.memoryHold).toBe(false);
    expect(cpuOnly.reason).toContain("CPU was 100.0% busy");
    expect(cpuOnly.reason).not.toContain("free RAM");
  });

  it("sets memoryHold when process heap or RSS exceeds soft trim limits even with ample host RAM", async () => {
    host.totalmem = 64 * GiB;
    host.freemem = 32 * GiB;
    const { readHostPressureDetails } = await importHostPressure();

    const highHeap = readHostPressureDetails({
      maxHeapUsedBytes: 512 * MiB,
      maxRssBytes: 2 * GiB,
      readProcessMemory: () => ({ heapUsed: 600 * MiB, rss: 900 * MiB }),
    });
    expect(highHeap.hold).toBe(true);
    expect(highHeap.memoryHold).toBe(true);
    expect(highHeap.cpuHold).toBe(false);
    expect(highHeap.reason).toContain("process heap");

    const highRss = readHostPressureDetails({
      maxHeapUsedBytes: 2 * GiB,
      maxRssBytes: 1 * GiB,
      readProcessMemory: () => ({ heapUsed: 300 * MiB, rss: 1200 * MiB }),
    });
    expect(highRss.hold).toBe(true);
    expect(highRss.memoryHold).toBe(true);
    expect(highRss.cpuHold).toBe(false);
    expect(highRss.reason).toContain("process RSS");

    const disabledLimits = readHostPressureDetails({
      maxHeapUsedBytes: null,
      maxRssBytes: null,
      readProcessMemory: () => ({ heapUsed: 4 * GiB, rss: 8 * GiB }),
    });
    expect(disabledLimits.hold).toBe(false);
    expect(disabledLimits.memoryHold).toBe(false);
    expect(disabledLimits.cpuHold).toBe(false);
    expect(disabledLimits.reason).toBeNull();
  });
});

describe("waitForHostPressureClear", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  effectIt.effect(
    "uses zero timers when unheld or idle and wakes all waiters immediately on notifyHostPressureRecheck",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const { notifyHostPressureRecheck, waitForHostPressureClear } =
          yield* Effect.promise(importHostPressure);

        let held = false;
        let reads = 0;
        const readPressure = () => {
          reads += 1;
          return { hold: held, reason: held ? "memory pressure" : null };
        };

        // Zero waiters means zero timers and zero extra reads on recheck notifications.
        notifyHostPressureRecheck();
        expect(vi.getTimerCount()).toBe(0);
        expect(reads).toBe(0);

        yield* waitForHostPressureClear({ checkIntervalMs: 5_000, readPressure });
        expect(vi.getTimerCount()).toBe(0);
        expect(reads).toBe(1);

        held = true;
        const waiterA = yield* waitForHostPressureClear({
          checkIntervalMs: 5_000,
          readPressure,
        }).pipe(Effect.forkChild({ startImmediately: true }));
        const waiterB = yield* waitForHostPressureClear({
          checkIntervalMs: 5_000,
          readPressure,
        }).pipe(Effect.forkChild({ startImmediately: true }));

        // Multiple waiters share a single lightweight monitor timer.
        expect(vi.getTimerCount()).toBe(1);
        expect(waiterA.pollUnsafe()).toBeUndefined();
        expect(waiterB.pollUnsafe()).toBeUndefined();

        // Recheck while still held keeps waiters parked.
        notifyHostPressureRecheck();
        yield* Effect.yieldNow;
        expect(waiterA.pollUnsafe()).toBeUndefined();
        expect(waiterB.pollUnsafe()).toBeUndefined();
        expect(vi.getTimerCount()).toBe(1);

        // Clearing pressure and calling notifyHostPressureRecheck wakes all waiters immediately without waiting for timers.
        held = false;
        notifyHostPressureRecheck();
        yield* Fiber.join(waiterA);
        yield* Fiber.join(waiterB);

        expect(vi.getTimerCount()).toBe(0);
      }),
  );

  effectIt.effect(
    "cleans up waiters and stops the monitor timer immediately upon fiber interruption with zero leaks",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const { notifyHostPressureRecheck, waitForHostPressureClear } =
          yield* Effect.promise(importHostPressure);

        let readsA = 0;
        let readsB = 0;
        const readA = () => {
          readsA += 1;
          return { hold: true, reason: "held-a" };
        };
        const readB = () => {
          readsB += 1;
          return { hold: true, reason: "held-b" };
        };

        const fiberA = yield* waitForHostPressureClear({
          checkIntervalMs: 1_000,
          readPressure: readA,
        }).pipe(Effect.forkChild({ startImmediately: true }));
        const fiberB = yield* waitForHostPressureClear({
          checkIntervalMs: 2_000,
          readPressure: readB,
        }).pipe(Effect.forkChild({ startImmediately: true }));

        expect(vi.getTimerCount()).toBe(1);
        expect(readsA).toBe(1);
        expect(readsB).toBe(1);

        yield* Fiber.interrupt(fiberA);
        expect(vi.getTimerCount()).toBe(1);

        yield* Fiber.interrupt(fiberB);
        expect(vi.getTimerCount()).toBe(0);

        // Advancing timers and sending recheck signals must not invoke any interrupted waiter.
        vi.advanceTimersByTime(60_000);
        notifyHostPressureRecheck();
        expect(vi.getTimerCount()).toBe(0);
        expect(readsA).toBe(1);
        expect(readsB).toBe(1);
      }),
  );

  effectIt.effect(
    "shares a single host pressure read across concurrent default-reader waiters",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        host.totalmem = 8 * GiB;
        host.freemem = 200 * MiB;
        const { waitForHostPressureClear } = yield* Effect.promise(importHostPressure);

        const waiter1 = yield* waitForHostPressureClear({ checkIntervalMs: 1_000 }).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const waiter2 = yield* waitForHostPressureClear({ checkIntervalMs: 1_000 }).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        expect(vi.getTimerCount()).toBe(1);

        host.freemem = 4 * GiB;
        vi.advanceTimersByTime(1_000);

        yield* Fiber.join(waiter1);
        yield* Fiber.join(waiter2);
        expect(vi.getTimerCount()).toBe(0);
      }),
  );
});
