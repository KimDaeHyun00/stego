import { secondTick, toServerClock } from "@stego-dev/client-runtime/clock";
import {
  formatWorkingDurationLabel,
  workingDurationShownMs,
} from "@stego-dev/client-runtime/state/models";
import type { EnvironmentId } from "@stego-dev/contracts";
import { useMessages } from "gt-react";
import { useSyncExternalStore } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatCompactRelativeTime } from "../../timestampFormat";

// Subscribes to the minute tick itself, so only the label re-renders each
// minute. The minute is passed as the clock so it is the formatter's input.
export function RelativeTimeLabel(props: { timestamp: string | null }) {
  const nowMinute = useNowMinute();
  const m = useMessages();
  return props.timestamp === null
    ? null
    : formatCompactRelativeTime(props.timestamp, Date.parse(`${nowMinute}:00.000Z`), m);
}

export function WorkingDuration(props: { environmentId: EnvironmentId; startedAt: string | null }) {
  const startedMs = props.startedAt !== null ? Date.parse(props.startedAt) : Number.NaN;
  if (Number.isNaN(startedMs)) return null;
  return <WorkingDurationLabel environmentId={props.environmentId} startedMs={startedMs} />;
}

// Self-ticking on the shared clock, keeping the snapshot stable until the displayed duration changes.
function WorkingDurationLabel(props: { environmentId: EnvironmentId; startedMs: number }) {
  const readShownMs = () =>
    workingDurationShownMs(
      toServerClock(props.environmentId, secondTick.getSnapshot()) - props.startedMs,
    );
  const shownMs = useSyncExternalStore(secondTick.subscribe, readShownMs, readShownMs);
  const messages = useMessages();
  return <span className="tabular-nums">{formatWorkingDurationLabel(shownMs, messages)}</span>;
}
