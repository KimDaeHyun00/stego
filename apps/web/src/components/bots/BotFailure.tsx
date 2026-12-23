import type { BotTask } from "@stego-dev/contracts";
import { useGT } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { formatUpcomingTimestamp } from "../../timestampFormat";

/** Why a turn failed in one sentence, with the time a usage limit lifts in the viewer's zone. */
export function useBotFailureText(task: BotTask): string | null {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const failure = task.failureDetail;
  if (failure === null) return null;
  const labels: Record<string, string> = {
    usage_limit: gt`Usage limit`,
    provider_error: gt`Provider error`,
    transport_error: gt`Connection error`,
    permission_error: gt`Permission error`,
    validation_error: gt`Validation error`,
  };
  const message =
    failure.code === "bot_plan_missing"
      ? gt`The bot did not return a usable plan. No execution was started.`
      : failure.message;
  const reason = `${labels[failure.class] ?? gt`Error`}: ${message}`;
  if (failure.class !== "usage_limit" || failure.resetAt == null) return reason;
  // The reset time is the viewer's local time; naming the zone keeps it unambiguous.
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const resetTime = `${formatUpcomingTimestamp(failure.resetAt, timestampFormat, undefined, timeZone)} (${timeZone})`;
  return `${reason} ${gt`Retry after ${{ resetTime }}.`}`;
}
