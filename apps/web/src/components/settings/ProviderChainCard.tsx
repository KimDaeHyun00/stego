import {
  defaultInstanceIdForDriver,
  resolveProviderInstanceEnabled,
  type ProviderDriverKind,
  type ProviderFailoverChainConfig,
  type ProviderFailoverChainHop,
  type ProviderInstanceConfig,
  type ProviderPoolConfig,
  type ProviderPoolState,
  type ServerProvider,
} from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";

import { useBackAtTime } from "../../hooks/useBackAtTime";
import { cn } from "../../lib/utils";
import {
  accountFullUntilMs,
  poolDisplayName,
  providerAccountName,
  readPool,
} from "../../providerPools";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { shelfDelay, shelfItemClassName } from "../marketplace/MarketplacePrimitives";
import { Badge } from "../ui/badge";
import { RoutingHeader, routingGroupClassName, RoutingTrouble } from "./ProviderPoolCard";

interface ChainStop {
  readonly key: string;
  readonly name: string;
  readonly driver: ProviderDriverKind | null;
  readonly accentColor?: string | undefined;
  /** `full` waits for a limit to renew. `closed` and `gone` wait for the user. */
  readonly reach: "open" | "full" | "closed" | "gone";
  /** Whether it takes the next chat. */
  readonly here: boolean;
  readonly text: string;
}

export interface ChainSurroundings {
  readonly pools: Readonly<Record<string, ProviderPoolConfig>>;
  readonly poolStates: ReadonlyMap<string, ProviderPoolState>;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly providers: ReadonlyArray<ServerProvider>;
}

function useChainStops(now: number) {
  const gt = useGT();
  const m = useMessages();
  const backAtTime = useBackAtTime(now);

  const describe = (
    hop: ProviderFailoverChainHop,
    around: ChainSurroundings,
  ): Omit<ChainStop, "key" | "here"> => {
    if (hop.instanceId !== undefined) {
      const { instanceId } = hop;
      const instance = around.instances[instanceId as string];
      const provider = around.providers.find((entry) => entry.instanceId === instanceId);
      const driver = instance?.driver ?? provider?.driver ?? null;
      const base = {
        name:
          driver === null
            ? String(instanceId)
            : providerAccountName(instanceId, instance, driver, m),
        driver,
        accentColor: instance?.accentColor,
      };
      if (
        instance === undefined
          ? provider?.enabled === false
          : !resolveProviderInstanceEnabled(instance)
      ) {
        return { ...base, reach: "closed", text: gt`Turned off` };
      }
      const time = backAtTime(accountFullUntilMs(provider, now));
      if (time !== null) {
        return { ...base, reach: "full", text: gt`Out until ${{ time }}` };
      }
      return {
        ...base,
        reach: "open",
        text:
          driver !== null && instanceId === defaultInstanceIdForDriver(driver)
            ? gt`Your usual login`
            : gt`One account`,
      };
    }
    if (hop.poolId === undefined) {
      return { name: gt`Invalid hop`, driver: null, reach: "gone", text: "" };
    }
    const pool = around.pools[hop.poolId as string];
    if (pool === undefined) {
      return {
        name: String(hop.poolId),
        driver: null,
        reach: "gone",
        text: gt`This pool was removed`,
      };
    }
    const base = {
      name: poolDisplayName(hop.poolId, pool),
      driver: pool.driver,
      accentColor: pool.accentColor,
    };
    if (!pool.enabled) {
      return { ...base, reach: "closed", text: gt`Turned off` };
    }
    const { standing, ready, members, backAtMs } = readPool(
      pool,
      around.poolStates.get(hop.poolId as string),
      around.instances,
      now,
    );
    if (standing === null) {
      return { ...base, reach: "open", text: gt`No live state yet` };
    }
    const time = backAtTime(backAtMs);
    return {
      ...base,
      reach: standing === "out" ? "full" : standing === "off" ? "closed" : "open",
      text: {
        ready: gt`${{ eligible: ready }} of ${{ total: members.length }} ready`,
        last: gt`Nearly used up`,
        out: time === null ? gt`Every account is out` : gt`Out until ${{ time }}`,
        off: gt`Every account is turned off`,
      }[standing],
    };
  };

  return (
    chain: ProviderFailoverChainConfig,
    around: ChainSurroundings,
  ): ReadonlyArray<ChainStop> => {
    const described = chain.hops.map((hop) => describe(hop, around));
    const [first] = described;
    // A chat enters a chain by starting on its first step, so nothing travels past a closed one.
    const entered = first?.reach === "open" || first?.reach === "full";
    const hereIndex = entered ? described.findIndex((stop) => stop.reach === "open") : -1;
    return described.map((stop, index) => ({
      ...stop,
      key: `${index}:${stop.name}`,
      here: index === hereIndex,
    }));
  };
}

function ChainStopRow({
  stop,
  place,
  live,
}: {
  readonly stop: ChainStop;
  readonly place: number;
  readonly live: boolean;
}) {
  const gt = useGT();
  const here = live && stop.here;
  return (
    <li
      aria-current={here || undefined}
      className="flex min-w-0 items-center gap-2.5 px-3 py-2 sm:px-4"
    >
      <span
        aria-hidden
        className={cn(
          "w-4 shrink-0 text-center text-xs tabular-nums",
          here ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {place}
      </span>
      <span className="flex size-4 shrink-0">
        {stop.driver === null ? null : (
          <ProviderInstanceIcon
            driverKind={stop.driver}
            displayName={stop.name}
            accentColor={stop.accentColor}
            className="size-4"
            iconClassName="size-4"
          />
        )}
      </span>
      <span className="min-w-0 truncate text-sm leading-5 text-foreground">{stop.name}</span>
      {here ? (
        <span className="flex shrink-0 motion-safe:animate-label-in">
          <Badge size="sm" variant="secondary">
            {gt({ context: "account that new chats use" })`In use`}
          </Badge>
        </span>
      ) : null}
      {stop.text === "" ? null : (
        <span
          key={stop.text}
          className={cn(
            "ms-auto shrink-0 ps-2 text-xs leading-5 motion-safe:animate-label-in",
            stop.reach === "gone" ? "text-warning-foreground" : "text-muted-foreground",
          )}
        >
          {stop.text}
        </span>
      )}
    </li>
  );
}

/** Pools in the order chats fall through them. */
export function ProviderChainCard({
  index,
  name,
  chain,
  around,
  now,
  readOnly,
  canManage,
  onToggle,
  onEdit,
}: {
  readonly index: number;
  readonly name: string;
  readonly chain: ProviderFailoverChainConfig;
  readonly around: ChainSurroundings;
  readonly now: number;
  readonly readOnly: boolean;
  readonly canManage: boolean;
  readonly onToggle: (enabled: boolean) => void;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const stops = useChainStops(now)(chain, around);
  const hereIndex = stops.findIndex((stop) => stop.here);
  const here = stops[hereIndex];
  const [first] = stops;
  const trouble = !chain.enabled
    ? null
    : first?.reach === "closed"
      ? gt`Chats can't start here while ${{ pool: first.name }} is off`
      : first === undefined || first.reach === "gone"
        ? gt`Choose a new first step to use this chain`
        : here === undefined
          ? gt`Every step is out right now`
          : null;
  const summary = !chain.enabled
    ? gt`Turned off`
    : here === undefined
      ? null
      : hereIndex === 0
        ? gt`Chats run on ${{ pool: here.name }}`
        : gt`Chats moved on to ${{ pool: here.name }}`;

  return (
    <li style={shelfDelay(index)} className={shelfItemClassName}>
      <article className={routingGroupClassName}>
        <RoutingHeader
          name={name}
          facts={
            summary === null ? null : (
              <p
                key={summary}
                className="text-xs leading-4.5 text-pretty text-muted-foreground motion-safe:animate-label-in"
              >
                {summary}
              </p>
            )
          }
          enabled={chain.enabled}
          switchLabel={gt`Enable fallback chain ${{ name }}`}
          switchTooltip={chain.enabled ? <T>Chain enabled</T> : <T>Chain disabled</T>}
          readOnly={readOnly}
          canManage={canManage}
          onToggle={onToggle}
          onEdit={onEdit}
        />
        {trouble === null ? null : (
          <RoutingTrouble tone={first?.reach === "full" ? "error" : "warning"}>
            {trouble}
          </RoutingTrouble>
        )}
        <ol
          className={cn(
            "flex min-w-0 flex-col divide-y divide-border/50 transition-opacity duration-300 motion-reduce:transition-none",
            !chain.enabled && "opacity-50",
          )}
        >
          {stops.map((stop, stopIndex) => (
            <ChainStopRow key={stop.key} stop={stop} place={stopIndex + 1} live={chain.enabled} />
          ))}
        </ol>
      </article>
    </li>
  );
}
