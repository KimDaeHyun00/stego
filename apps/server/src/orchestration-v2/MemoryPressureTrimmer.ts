import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import {
  notifyHostPressureRecheck,
  readHostPressureDetails,
  type HostPressureDetails,
} from "../harness/HostPressure.ts";
import { forkParked } from "../serverActivation.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

export const MIN_TRIM_INTERVAL_MS = 5_000;
/** Caps the cooldown after a long GC pause so one multi-second sweep cannot lock out trimming for tens of minutes. */
export const MAX_BUSY_TRIM_INTERVAL_MS = 120_000;

const DEFAULT_MONITOR_POLL_INTERVAL_MS = 5_000;
const DEFAULT_PERIODIC_IDLE_INTERVAL_MS = 5 * 60_000;

export function computeNextTrimCooldownMs(lastPauseMs: number): number {
  if (Number.isNaN(lastPauseMs) || lastPauseMs <= 0) {
    return MIN_TRIM_INTERVAL_MS;
  }
  if (!Number.isFinite(lastPauseMs)) {
    return MAX_BUSY_TRIM_INTERVAL_MS;
  }
  return Math.min(
    MAX_BUSY_TRIM_INTERVAL_MS,
    Math.max(MIN_TRIM_INTERVAL_MS, Math.round(lastPauseMs * 200)),
  );
}

export type TrimReason = "memory_pressure" | "periodic_idle" | "manual";

export interface TrimRequest {
  readonly reason: TrimReason;
  readonly aggressive?: boolean;
  readonly minIdleMs?: number;
  readonly force?: boolean;
}

export interface TrimReport {
  readonly executed: boolean;
  readonly skippedReason: "cooldown" | "in_progress" | null;
  readonly reason: TrimReason;
  readonly aggressive: boolean;
  readonly heapBeforeBytes: number;
  readonly heapAfterBytes: number;
  readonly rssBeforeBytes: number;
  readonly rssAfterBytes: number;
  readonly releasedSessions: number;
  readonly clearedSuggestions: number;
  readonly prunedSubscribers: number;
  readonly gcRan: boolean;
  readonly gcPauseMs: number;
  readonly nextCooldownMs: number;
  readonly nextEligibleAtMs: number;
}

export interface MemoryPressureTrimmerShape {
  readonly trimOnce: (request: TrimRequest) => Effect.Effect<TrimReport>;
  readonly getLastReport: Effect.Effect<TrimReport | null>;
}

export class MemoryPressureTrimmer extends Context.Service<
  MemoryPressureTrimmer,
  MemoryPressureTrimmerShape
>()("stego/orchestration-v2/MemoryPressureTrimmer") {}

export interface MemoryPressureTrimmerOptions {
  readonly pollIntervalMs?: number;
  readonly periodicIdleIntervalMs?: number;
  readonly startMonitor?: boolean;
  readonly readPressureDetails?: () => HostPressureDetails;
  readonly notifyRecheck?: () => void;
  readonly onBeforeTrim?: (input: {
    readonly reason: TrimReason;
    readonly aggressive: boolean;
  }) => Effect.Effect<void>;
  /** Explicit GC hook; omit to use globalThis.gc when available, or pass null to disable GC. */
  readonly gc?: (() => void) | null;
  readonly readPauseNowMs?: () => number;
}

interface TrimmerState {
  readonly inProgress: boolean;
  readonly nextEligibleAtMs: number;
  readonly lastCooldownMs: number;
  readonly lastReport: TrimReport | null;
}

const EMPTY_RELEASE_RESULT: ProviderSessionManager.ReleaseSettledMemoryResult = {
  releasedSessions: 0,
  clearedSuggestions: 0,
  prunedSubscribers: 0,
};

export const layerWithOptions = (
  options: MemoryPressureTrimmerOptions = {},
): Layer.Layer<MemoryPressureTrimmer, never, ProviderSessionManager.ProviderSessionManagerV2> =>
  Layer.effect(
    MemoryPressureTrimmer,
    Effect.gen(function* () {
      const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const readPressure = options.readPressureDetails ?? readHostPressureDetails;
      const notifyRecheck = options.notifyRecheck ?? notifyHostPressureRecheck;
      const readPauseNowMs = options.readPauseNowMs ?? (() => performance.now());
      const pollIntervalMs = Math.max(
        1,
        Math.floor(options.pollIntervalMs ?? DEFAULT_MONITOR_POLL_INTERVAL_MS),
      );
      const periodicIdleIntervalMs = Math.max(
        1,
        Math.floor(options.periodicIdleIntervalMs ?? DEFAULT_PERIODIC_IDLE_INTERVAL_MS),
      );

      const state = yield* Ref.make<TrimmerState>({
        inProgress: false,
        nextEligibleAtMs: 0,
        lastCooldownMs: 0,
        lastReport: null,
      });

      const resolveGc = (): (() => void) | undefined => {
        if (options.gc === null) return undefined;
        if (options.gc !== undefined) return options.gc;
        return typeof globalThis.gc === "function" ? globalThis.gc : undefined;
      };

      const trimOnce = Effect.fn("MemoryPressureTrimmer.trimOnce")(function* (
        request: TrimRequest,
      ): Effect.fn.Return<TrimReport> {
        const aggressive = request.aggressive === true;
        const nowMs = yield* Clock.currentTimeMillis;

        type TrimAdmission = {
          readonly outcome: "in_progress" | "cooldown" | "run";
          readonly nextEligibleAtMs: number;
          readonly lastCooldownMs: number;
        };
        const admission = yield* Ref.modify(
          state,
          (current): readonly [TrimAdmission, TrimmerState] => {
            if (current.inProgress) {
              return [
                {
                  outcome: "in_progress",
                  nextEligibleAtMs: current.nextEligibleAtMs,
                  lastCooldownMs: current.lastCooldownMs,
                },
                current,
              ];
            }
            if (request.force !== true && nowMs < current.nextEligibleAtMs) {
              return [
                {
                  outcome: "cooldown",
                  nextEligibleAtMs: current.nextEligibleAtMs,
                  lastCooldownMs: current.lastCooldownMs,
                },
                current,
              ];
            }
            return [
              {
                outcome: "run",
                nextEligibleAtMs: current.nextEligibleAtMs,
                lastCooldownMs: current.lastCooldownMs,
              },
              { ...current, inProgress: true },
            ];
          },
        );

        if (admission.outcome !== "run") {
          const snapshot = readPressure();
          return {
            executed: false,
            skippedReason: admission.outcome,
            reason: request.reason,
            aggressive,
            heapBeforeBytes: snapshot.heapUsedBytes,
            heapAfterBytes: snapshot.heapUsedBytes,
            rssBeforeBytes: snapshot.rssBytes,
            rssAfterBytes: snapshot.rssBytes,
            releasedSessions: 0,
            clearedSuggestions: 0,
            prunedSubscribers: 0,
            gcRan: false,
            gcPauseMs: 0,
            nextCooldownMs: admission.lastCooldownMs,
            nextEligibleAtMs: admission.nextEligibleAtMs,
          };
        }

        return yield* Effect.gen(function* () {
          const before = readPressure();

          // Always drop references to settled sessions/caches before running GC so the collector can reclaim them.
          if (options.onBeforeTrim !== undefined) {
            yield* options.onBeforeTrim({ reason: request.reason, aggressive }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.memory-pressure-trimmer.before-hook-failed", {
                  reason: request.reason,
                  cause,
                }),
              ),
            );
          }

          const released =
            providerSessions.releaseSettledMemory === undefined
              ? EMPTY_RELEASE_RESULT
              : yield* providerSessions
                  .releaseSettledMemory({
                    aggressive,
                    ...(request.minIdleMs === undefined ? {} : { minIdleMs: request.minIdleMs }),
                  })
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("orchestration-v2.memory-pressure-trimmer.release-failed", {
                        reason: request.reason,
                        cause,
                      }).pipe(Effect.as(EMPTY_RELEASE_RESULT)),
                    ),
                  );

          const gc = resolveGc();
          let gcRan = false;
          let gcPauseMs = 0;
          if (gc !== undefined) {
            const gcAttempt = yield* Effect.sync(() => {
              try {
                const startMs = readPauseNowMs();
                gc();
                return { ran: true as const, pauseMs: Math.max(0, readPauseNowMs() - startMs) };
              } catch (cause) {
                return { ran: false as const, pauseMs: 0, cause };
              }
            });
            if (gcAttempt.ran) {
              gcRan = true;
              gcPauseMs = gcAttempt.pauseMs;
            } else {
              yield* Effect.logWarning("orchestration-v2.memory-pressure-trimmer.gc-failed", {
                reason: request.reason,
                cause: gcAttempt.cause,
              });
            }
          }

          yield* Effect.sync(() => {
            notifyRecheck();
          });

          const after = readPressure();
          const finishedAtMs = yield* Clock.currentTimeMillis;
          const nextCooldownMs = computeNextTrimCooldownMs(gcPauseMs);
          const nextEligibleAtMs = finishedAtMs + nextCooldownMs;

          const report: TrimReport = {
            executed: true,
            skippedReason: null,
            reason: request.reason,
            aggressive,
            heapBeforeBytes: before.heapUsedBytes,
            heapAfterBytes: after.heapUsedBytes,
            rssBeforeBytes: before.rssBytes,
            rssAfterBytes: after.rssBytes,
            releasedSessions: released.releasedSessions,
            clearedSuggestions: released.clearedSuggestions,
            prunedSubscribers: released.prunedSubscribers,
            gcRan,
            gcPauseMs,
            nextCooldownMs,
            nextEligibleAtMs,
          };

          yield* Ref.update(state, (current) => ({
            ...current,
            inProgress: false,
            nextEligibleAtMs,
            lastCooldownMs: nextCooldownMs,
            lastReport: report,
          }));

          return report;
        }).pipe(
          Effect.ensuring(
            Ref.update(state, (current) =>
              current.inProgress ? { ...current, inProgress: false } : current,
            ),
          ),
        );
      });

      if (options.startMonitor !== false) {
        yield* forkParked(
          Effect.gen(function* () {
            let prevHold = false;
            let lastPeriodicAtMs = yield* Clock.currentTimeMillis;
            while (true) {
              yield* Effect.sleep(Duration.millis(pollIntervalMs));
              const nextHold = readPressure().hold;
              const nowMs = yield* Clock.currentTimeMillis;
              if (!prevHold && nextHold) {
                yield* trimOnce({ reason: "memory_pressure", aggressive: true });
              } else if (!nextHold && nowMs - lastPeriodicAtMs >= periodicIdleIntervalMs) {
                const report = yield* trimOnce({ reason: "periodic_idle", aggressive: false });
                if (report.executed) {
                  lastPeriodicAtMs = nowMs;
                }
              }
              prevHold = nextHold;
            }
          }),
        );
      }

      return MemoryPressureTrimmer.of({
        trimOnce,
        getLastReport: Ref.get(state).pipe(Effect.map((current) => current.lastReport)),
      });
    }),
  );

export const layer = layerWithOptions();
