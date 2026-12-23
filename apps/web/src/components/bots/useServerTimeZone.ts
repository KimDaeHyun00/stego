import { scheduleTimeZoneLabel } from "@stego-dev/client-runtime/scheduled-task-time-zone";
import type { EnvironmentId } from "@stego-dev/contracts";
import { useGT } from "gt-react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { getActiveLocale } from "../../i18n/messages";

/**
 * The server's time zone, when it is not the reader's own. A bot works at a time of day by the
 * server's clock, which someone far from their server has to be told.
 */
export function useServerTimeZone(environmentId: EnvironmentId): string | undefined {
  const { data } = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const zone = data?.timeZone;
  return zone === new Intl.DateTimeFormat().resolvedOptions().timeZone ? undefined : zone;
}

/** Says whose clock the times beside it follow. Null when it is the reader's own. */
export function useServerClockNote(environmentId: EnvironmentId): string | null {
  const gt = useGT();
  const zone = scheduleTimeZoneLabel(useServerTimeZone(environmentId), null, getActiveLocale());
  return zone === undefined ? null : gt`Times follow the server's clock (${{ zone }}).`;
}
