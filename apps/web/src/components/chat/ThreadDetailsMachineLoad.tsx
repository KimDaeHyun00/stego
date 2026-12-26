import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type HostPressureLevel,
  type HostResourcesSnapshot,
  worstHostPressureLevel,
} from "@stego-dev/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT, plural, part } from "gt-react";
import { Fragment, use, useState, useSyncExternalStore } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { HiddenThreadContext } from "./backgroundThread";
import {
  type HostStorageSummary,
  percentOf,
  summarizeHostStorage,
} from "./ThreadDetailsMachineLoad.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { limitTone, UsageRow, type UsageTone } from "./UsageRow";

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("thread-details:machine-load:idle"));

function subscribeDocumentVisibility(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

function readDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const readServerDocumentVisible = () => true;

const toneOf = (level: HostPressureLevel | undefined): UsageTone =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;

function DiskTooltip({
  storage,
  diskPressure,
  pressureFreeBytes,
}: {
  readonly storage: HostStorageSummary;
  readonly diskPressure: HostPressureLevel | undefined;
  readonly pressureFreeBytes: number | null | undefined;
}) {
  const gt = useGT();
  const primaryFree = formatBytes(storage.primary.freeBytes);
  const primaryTotal = formatBytes(storage.primary.totalBytes);
  const totalUsed = formatBytes(storage.usedAllBytes);
  const totalCapacity = formatBytes(storage.totalAllBytes);
  const totalFree = formatBytes(storage.freeAllBytes);
  const diskCount = storage.disks.length;
  const hasWarning = diskPressure === "severe" || diskPressure === "elevated";
  const warningFreeBytes =
    storage.primarySource === "t3"
      ? pressureFreeBytes != null
        ? Math.min(storage.primary.freeBytes, pressureFreeBytes)
        : storage.primary.freeBytes
      : (pressureFreeBytes ?? null);
  const warningFree = warningFreeBytes === null ? null : formatBytes(warningFreeBytes);
  const singleDiskMatchesGauge =
    diskCount === 1 &&
    (storage.primarySource === "disks" ||
      (storage.disks[0]!.totalBytes === storage.primary.totalBytes &&
        storage.disks[0]!.freeBytes === storage.primary.freeBytes));
  const showDiskBreakdown = diskCount > 1 || (diskCount === 1 && !singleDiskMatchesGauge);

  let summaryHeadline: string;
  let summaryDetail: string;
  if (diskCount > 1) {
    summaryHeadline = gt`${{ free: totalFree }} free across ${plural(
      { count: diskCount },
      {
        one: part`${{ count: diskCount }} disk`,
        other: part`${{ count: diskCount }} disks`,
      },
    )}`;
    summaryDetail = gt`${{ used: totalUsed }} / ${{ total: totalCapacity }} used (${{ percent: storage.allUsedPercent }}%)`;
  } else if (singleDiskMatchesGauge) {
    summaryHeadline = gt`${{ free: totalFree }} free of ${{ total: totalCapacity }}`;
    summaryDetail = gt`${{ percent: storage.allUsedPercent }}% used · 1 disk · ${{ name: storage.disks[0]!.displayName }}`;
  } else {
    summaryHeadline = gt`${{ free: primaryFree }} free of ${{ total: primaryTotal }}`;
    summaryDetail = gt`${{ percent: storage.primary.usedPercent }}% used`;
  }

  return (
    <>
      {diskPressure === "severe" ? (
        <>
          <span className="text-error-foreground">
            {warningFree !== null
              ? gt`Almost out of disk space · ${{ free: warningFree }} free`
              : gt`Almost out of disk space`}
          </span>
          <span className="text-muted-foreground">
            {gt`Agents fail once the disk is full. Free space or remove unused worktrees.`}
          </span>
        </>
      ) : diskPressure === "elevated" ? (
        <span className="text-warning-foreground">
          {warningFree !== null
            ? gt`Running low on disk space · ${{ free: warningFree }} free`
            : gt`Running low on disk space`}
        </span>
      ) : null}
      <div
        className={
          hasWarning
            ? "mt-1.5 flex flex-col gap-0.5 border-t border-border/60 pt-1.5"
            : "flex flex-col gap-0.5"
        }
      >
        <span className="text-foreground">{summaryHeadline}</span>
        <span className="text-muted-foreground">{summaryDetail}</span>
      </div>
      {showDiskBreakdown ? (
        <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-0.5 border-t border-border/60 pt-1.5 tabular-nums">
          {storage.disks.map((disk) => (
            <div key={disk.mount} className="col-span-3 grid grid-cols-subgrid items-baseline">
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span className="truncate text-foreground">{disk.displayName}</span>
                {disk.isT3Storage ? (
                  <span className="shrink-0 text-3xs text-muted-foreground">Stego</span>
                ) : null}
              </span>
              <span className="whitespace-nowrap text-end text-foreground/80">
                {`${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}`}
              </span>
              <span className="whitespace-nowrap text-end text-muted-foreground">
                {`${disk.usedPercent}%`}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

/**
 * What a machine is busy with, refreshed while it is in view, and colored by whether work there
 * stalls. Null while the machine is disconnected.
 */
export function useMachineLoad(environmentId: EnvironmentId, inView: boolean) {
  const documentVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    readDocumentVisible,
    readServerDocumentVisible,
  );
  const result = useAtomValue(
    inView && documentVisible
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  // A reconnecting query keeps its last sample, also briefly after it reconnects. Live gauges
  // stay hidden until a sample newer than the one held when the connection dropped arrives.
  const sample = result._tag === "Success" ? result.value : null;
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  if (!connected || sample === null || sample === staleSample) return null;
  const usedMemory = sample.totalMemoryBytes - sample.availableMemoryBytes;
  const memoryPercent =
    sample.totalMemoryBytes > 0 ? percentOf(usedMemory / sample.totalMemoryBytes) : null;
  const gpuUses = sample.gpus?.flatMap((gpu) => gpu.utilization ?? []) ?? [];
  return {
    snapshot: sample,
    pressure,
    usedMemory,
    cpuPercent: sample.cpuUtilization === null ? null : percentOf(sample.cpuUtilization),
    // CPU and storage stalls both slow work down, so the CPU carries the worse of the two.
    cpuTone:
      pressure === undefined
        ? null
        : toneOf(worstHostPressureLevel({ ...pressure, memory: "none", disk: "none" })),
    memoryPercent,
    // Windows reports no memory pressure, so memory that is nearly full counts as well.
    memoryTone:
      toneOf(pressure?.memory) ?? (memoryPercent === null ? null : limitTone(100 - memoryPercent)),
    /** Of the busiest card; null without one that can be measured. */
    gpuPercent: gpuUses.length > 0 ? percentOf(Math.max(...gpuUses)) : null,
  };
}

/** CPU, memory, graphics cards and disk of a machine. */
export function MachineLoadRows({
  load: { snapshot, pressure, usedMemory, cpuPercent, cpuTone, memoryPercent, memoryTone },
}: {
  readonly load: NonNullable<ReturnType<typeof useMachineLoad>>;
}) {
  const gt = useGT();
  const storage = summarizeHostStorage(snapshot);
  const gpus = snapshot.gpus ?? [];
  return (
    <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
      <UsageRow
        label={gt({ context: "machine load row label" })`CPU`}
        fill={cpuPercent}
        tone={cpuTone}
        muted
        value={cpuPercent === null ? gt`Unavailable` : `${cpuPercent}%`}
        tooltip={
          <span className="text-foreground">
            {cpuTone === null
              ? gt`${plural(
                  { count: snapshot.cpuCount },
                  {
                    one: part`${{ count: snapshot.cpuCount }} CPU`,
                    other: part`${{ count: snapshot.cpuCount }} CPUs`,
                  },
                )}`
              : gt`Work waits for a free CPU or for the disk, so agents run slowly.`}
          </span>
        }
      />
      <UsageRow
        label={gt({ context: "machine load row label" })`Memory`}
        fill={memoryPercent}
        tone={memoryTone}
        muted
        value={`${formatBytes(usedMemory)} / ${formatBytes(snapshot.totalMemoryBytes)}`}
        tooltip={
          <span className="text-foreground">
            {pressure?.memory === undefined || pressure.memory === "none"
              ? gt`${{ available: formatBytes(snapshot.availableMemoryBytes) }} available`
              : gt`Agents keep waiting while the system frees up memory.`}
          </span>
        }
      />
      {gpus.map(({ name, utilization, memory }, index) => {
        const label = gpus.length > 1 ? `GPU ${index + 1}` : "GPU";
        const tooltip = <span className="text-foreground">{name}</span>;
        return (
          <Fragment key={label}>
            <UsageRow
              label={label}
              fill={utilization === null ? null : percentOf(utilization)}
              tone={null}
              muted
              value={utilization === null ? gt`Unavailable` : `${percentOf(utilization)}%`}
              tooltip={tooltip}
            />
            {memory === null ? null : (
              <UsageRow
                label={gt`${{ gpu: label }} memory`}
                fill={percentOf(memory.usedBytes / memory.totalBytes)}
                tone={null}
                muted
                value={`${formatBytes(memory.usedBytes)} / ${formatBytes(memory.totalBytes)}`}
                tooltip={tooltip}
              />
            )}
          </Fragment>
        );
      })}
      {storage !== null ? (
        <UsageRow
          label={gt({ context: "machine load row label" })`Disk`}
          fill={storage.primary.usedPercent}
          tone={toneOf(pressure?.disk)}
          muted
          value={`${formatBytes(storage.primary.usedBytes)} / ${formatBytes(storage.primary.totalBytes)}`}
          ariaValue={gt`${{ used: formatBytes(storage.primary.usedBytes) }} of ${{ total: formatBytes(storage.primary.totalBytes) }} used, ${{ free: formatBytes(storage.primary.freeBytes) }} free`}
          tooltip={
            <DiskTooltip
              storage={storage}
              diskPressure={pressure?.disk}
              pressureFreeBytes={pressure?.diskFreeBytes}
            />
          }
        />
      ) : null}
    </div>
  );
}

/** The load of the machine the thread runs on. */
export function ThreadDetailsMachineLoad({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const load = useMachineLoad(environmentId, !use(HiddenThreadContext));
  if (load === null) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-details-machine-load-heading"
      title={gt`Machine load`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <MachineLoadRows load={load} />
    </ThreadDetailsSection>
  );
}
