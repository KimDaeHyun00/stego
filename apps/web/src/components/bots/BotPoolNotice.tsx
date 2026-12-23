import type { EnvironmentId, ProviderPoolId } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { useBackAtTime } from "~/hooks/useBackAtTime";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { poolDisplayName, readPool } from "~/providerPools";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { BotComposerNotice } from "./BotComposerNotice";

/** A bot's account pool can quietly stop answering. Says why, with another model one press away. */
export function BotPoolNotice({
  environmentId,
  poolId,
  picker,
}: {
  readonly environmentId: EnvironmentId;
  readonly poolId: ProviderPoolId;
  readonly picker: ReactNode;
}) {
  const gt = useGT();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const backAtTime = useBackAtTime(now);
  const settings = useEnvironmentSettings(environmentId);
  const pool = (settings.providerPools ?? {})[poolId];
  const states = useEnvironmentQuery(
    pool === undefined ? null : serverEnvironment.providerPoolStates({ environmentId, input: {} }),
  ).data?.pools;
  if (pool === undefined) return null;

  const { standing, backAtMs } = readPool(
    pool,
    states?.find((state) => state.poolId === poolId),
    settings.providerInstances ?? {},
    now,
  );
  const name = poolDisplayName(poolId, pool);
  const time = backAtTime(backAtMs);
  const text = !pool.enabled
    ? gt`${{ pool: name }} is turned off, so this bot can't answer. Turn it on or pick another model.`
    : standing === "off"
      ? gt`Every account in ${{ pool: name }} is turned off, so this bot can't answer.`
      : standing === "out"
        ? time === null
          ? gt`Every account in ${{ pool: name }} is out right now.`
          : gt`Every account in ${{ pool: name }} is out until ${{ time }}.`
        : pool.autoFailover
          ? null
          : gt`${{ pool: name }} doesn't switch accounts at a limit, so this bot may stop there.`;
  if (text === null) return null;
  return (
    <BotComposerNotice tone="warning">
      <span className="min-w-0 flex-1 basis-56 text-pretty">{text}</span>
      <span className="-my-0.5 -me-1.5 ms-auto flex max-w-full min-w-0">{picker}</span>
    </BotComposerNotice>
  );
}
