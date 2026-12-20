import type * as NodeOS from "node:os";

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
