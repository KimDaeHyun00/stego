import { useMessages } from "gt-react";

import { formatUpcomingTimestamp } from "~/timestampFormat";
import { useClientSettings } from "./useSettings";

/** Says when something is back: "2:05 PM", or with the day once it is not today. */
export function useBackAtTime(now: number): (atMs: number | null) => string | null {
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (atMs) =>
    atMs === null
      ? null
      : formatUpcomingTimestamp(new Date(atMs).toISOString(), timestampFormat, now, undefined, m);
}
