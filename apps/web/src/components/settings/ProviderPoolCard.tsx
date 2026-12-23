import type {
  ProviderInstanceConfig,
  ProviderPoolConfig,
  ProviderPoolId,
  ProviderPoolState,
} from "@stego-dev/contracts";
import { T, msg, part, plural, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { useBackAtTime } from "../../hooks/useBackAtTime";
import { cn } from "../../lib/utils";
import {
  DEFAULT_POOL_THRESHOLD,
  poolDisplayName,
  poolStrategyLabel,
  providerAccountName,
  readPool,
  type PoolMemberView,
} from "../../providerPools";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import {
  shelfDelay,
  shelfItemClassName,
  type MarketplaceStatusTone,
} from "../marketplace/MarketplacePrimitives";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { AccountMeter, type AccountMeterTone } from "./AccountMeter";

/** This many points before the limit, the bar already warns. */
const LOW_MARGIN = 15;

interface MemberStatus {
  readonly mark: DotMatrixMark;
  readonly text: string;
}

/** How one account stands. Only an error is anyone's to look at; a limit renews by itself. */
function useMemberStatus(now: number) {
  const gt = useGT();
  const m = useMessages();
  const backAtTime = useBackAtTime(now);
  return ({ member, standing, backAtMs }: PoolMemberView, isNext: boolean): MemberStatus => {
    const time = backAtTime(backAtMs);
    const running = member?.inFlight ?? 0;
    if (running > 0) {
      return {
        mark: "working",
        text: m(
          msg`${plural(
            { count: running },
            {
              one: part`${{ count: running }} chat running`,
              other: part`${{ count: running }} chats running`,
            },
          )}`,
        ),
      };
    }
    switch (standing) {
      case "ready":
        return { mark: "idle", text: isNext ? gt`Next chat starts here` : gt`Ready` };
      case null:
        return { mark: "idle", text: gt`No live state yet` };
      case "off":
        return { mark: "idle", text: gt`Turned off` };
      case "last":
        return {
          mark: "idle",
          text:
            time === null
              ? gt({ context: "account that chats use only when no other is left" })`Last in line`
              : gt({
                  context: "account that chats use only when no other is left",
                })`Last in line until ${{ time }}`,
        };
      case "out":
        if (member?.cooldown?.kind === "rpm") {
          return {
            mark: "scheduled",
            text: time === null ? gt`Rate limited` : gt`Rate limited until ${{ time }}`,
          };
        }
        if (member?.cooldown?.kind === "error") {
          return {
            mark: "problem",
            text:
              time === null
                ? gt`Paused after an error`
                : gt`Paused after an error until ${{ time }}`,
          };
        }
        return {
          mark: "scheduled",
          text: time === null ? gt`Limit reached` : gt`Limit reached until ${{ time }}`,
        };
    }
  };
}

function usedTone(usedPercent: number, thresholdPercent: number): AccountMeterTone {
  if (usedPercent >= thresholdPercent) return "out";
  return usedPercent >= thresholdPercent - LOW_MARGIN ? "low" : "plenty";
}

function PoolAccountRow({
  name,
  view,
  isNext,
  live,
  threshold,
  now,
}: {
  readonly name: string;
  readonly view: PoolMemberView;
  readonly isNext: boolean;
  /** Whether the pool is on, so that there is something to say about its accounts. */
  readonly live: boolean;
  readonly threshold: number;
  readonly now: number;
}) {
  const gt = useGT();
  const { mark, text } = useMemberStatus(now)(view, isNext);
  const { member } = view;
  const usedPercent = member === undefined ? null : Math.round(member.effectiveUsedFraction * 100);
  const thresholdPercent = Math.round(threshold * 100);
  const shownMark = live ? mark : "idle";
  return (
    <li className="flex min-w-0 gap-2.5 px-3 py-2 sm:px-4">
      <span className="flex h-5 shrink-0 items-center">
        <DotMatrix
          mark={shownMark}
          className={shownMark === "working" ? "text-primary" : undefined}
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm leading-5 text-foreground">{name}</span>
        {live ? (
          <span
            key={text}
            className={cn(
              "truncate text-xs leading-4.5 motion-safe:animate-label-in",
              mark === "problem" ? "text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {text}
          </span>
        ) : null}
      </div>
      {usedPercent === null ? null : (
        <div className="flex w-24 shrink-0 flex-col gap-1.5 sm:w-40">
          <span
            key={usedPercent}
            className="text-end text-xs leading-5 text-muted-foreground tabular-nums motion-safe:animate-label-in"
          >
            {gt`${{ percent: usedPercent }}% used`}
          </span>
          <AccountMeter
            percent={usedPercent}
            tone={usedTone(usedPercent, thresholdPercent)}
            mark={thresholdPercent}
          />
        </div>
      )}
    </li>
  );
}

/** The top of a pool or chain: what it is called, how it stands, and its switch. */
export function RoutingHeader({
  icon,
  name,
  facts,
  enabled,
  switchLabel,
  switchTooltip,
  readOnly,
  canManage,
  onToggle,
  onEdit,
}: {
  readonly icon?: ReactNode;
  readonly name: string;
  readonly facts: ReactNode;
  readonly enabled: boolean;
  readonly switchLabel: string;
  readonly switchTooltip: ReactNode;
  readonly readOnly: boolean;
  readonly canManage: boolean;
  readonly onToggle: (enabled: boolean) => void;
  readonly onEdit: () => void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3 px-3 py-3 sm:px-4">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <h3 className="truncate text-sm leading-5 font-medium text-foreground">{name}</h3>
        </div>
        {facts}
      </div>
      {readOnly ? null : (
        <div className="flex shrink-0 items-center gap-3">
          <SharedTooltipTrigger
            render={
              <span className="inline-flex">
                <Switch
                  size="sm"
                  checked={enabled}
                  disabled={!canManage}
                  aria-label={switchLabel}
                  onCheckedChange={(checked) => onToggle(checked === true)}
                />
              </span>
            }
            label={switchTooltip}
          />
          <Button size="xs" variant="outline" disabled={!canManage} onClick={onEdit}>
            <T>Edit</T>
          </Button>
        </div>
      )}
    </div>
  );
}

/** What stops a pool or chain from doing its job, said once above its rows. */
export function RoutingTrouble({
  tone,
  children,
}: {
  readonly tone: Extract<MarketplaceStatusTone, "warning" | "error">;
  readonly children: ReactNode;
}) {
  return (
    <p className="flex gap-2.5 px-3 py-2.5 text-sm leading-5 text-pretty text-foreground/90 motion-safe:animate-label-in sm:px-4">
      <span className="flex h-5 shrink-0 items-center">
        <DotMatrix
          mark="problem"
          className={tone === "error" ? "text-error-foreground" : undefined}
        />
      </span>
      {children}
    </p>
  );
}

export const routingGroupClassName =
  "flex flex-col divide-y divide-border/50 glass-panel rounded-xl";

/** One pool and the accounts it shares the work between. */
export function ProviderPoolCard({
  index,
  poolId,
  pool,
  instances,
  state,
  stateUnavailable,
  now,
  readOnly,
  canManage,
  onToggle,
  onEdit,
}: {
  readonly index: number;
  readonly poolId: ProviderPoolId;
  readonly pool: ProviderPoolConfig;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly state: ProviderPoolState | undefined;
  readonly stateUnavailable: boolean;
  readonly now: number;
  readonly readOnly: boolean;
  readonly canManage: boolean;
  readonly onToggle: (enabled: boolean) => void;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const backAtTime = useBackAtTime(now);
  const name = poolDisplayName(poolId, pool);
  const threshold = pool.exhaustionThreshold ?? DEFAULT_POOL_THRESHOLD;
  const { members, standing, ready, nextId, backAtMs } = readPool(pool, state, instances, now);
  const outUntil = backAtTime(backAtMs);
  const facts = [
    !pool.enabled
      ? gt`Turned off`
      : standing !== null
        ? gt`${{ eligible: ready }} of ${{ total: members.length }} accounts available`
        : stateUnavailable
          ? gt`live state unavailable`
          : null,
    poolStrategyLabel(pool.strategy, m),
    threshold === DEFAULT_POOL_THRESHOLD
      ? null
      : gt`Rotate at ${{ percent: Math.round(threshold * 100) }}%`,
    pool.stickyThread ? null : gt`New pick for every message`,
    pool.autoFailover ? null : gt`Stops at the limit`,
  ].filter((entry) => entry !== null);

  return (
    <li data-pool={poolId} style={shelfDelay(index)} className={shelfItemClassName}>
      <article className={routingGroupClassName}>
        <RoutingHeader
          icon={
            <ProviderInstanceIcon
              driverKind={pool.driver}
              displayName={name}
              accentColor={pool.accentColor}
              className="size-4"
              iconClassName="size-4"
            />
          }
          name={name}
          facts={
            // Each part brings its own dot; the one that starts a line slides out of view.
            <div className="min-w-0 overflow-hidden">
              <div className="-ms-3.5 flex flex-wrap text-xs leading-4.5 text-muted-foreground *:relative *:ps-3.5 *:before:absolute *:before:start-1.25 *:before:content-['·']">
                {facts.map((fact) => (
                  <span key={fact}>{fact}</span>
                ))}
              </div>
            </div>
          }
          enabled={pool.enabled}
          switchLabel={gt`Enable pool ${{ name }}`}
          switchTooltip={pool.enabled ? <T>Pool enabled</T> : <T>Pool disabled</T>}
          readOnly={readOnly}
          canManage={canManage}
          onToggle={onToggle}
          onEdit={onEdit}
        />
        {!pool.enabled ? null : standing === "out" ? (
          <RoutingTrouble tone="error">
            {outUntil === null
              ? gt`Every account in this pool is out right now.`
              : gt`Every account in this pool is out until ${{ time: outUntil }}.`}
          </RoutingTrouble>
        ) : standing === "last" ? (
          <RoutingTrouble tone="warning">
            <T>
              Every account is nearly used up. Chats keep running on them until the provider says
              stop.
            </T>
          </RoutingTrouble>
        ) : standing === "off" ? (
          <RoutingTrouble tone="warning">
            <T>Every account in this pool is turned off, so no chat can run here.</T>
          </RoutingTrouble>
        ) : null}
        {members.length === 0 ? (
          <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
            <T>No accounts in this pool. Edit it to add members.</T>
          </p>
        ) : (
          <ul
            className={cn(
              "flex min-w-0 flex-col divide-y divide-border/50 transition-opacity duration-300 motion-reduce:transition-none",
              !pool.enabled && "opacity-50",
            )}
          >
            {members.map((view) => (
              <PoolAccountRow
                key={view.instanceId}
                name={providerAccountName(
                  view.instanceId,
                  instances[view.instanceId as string],
                  pool.driver,
                  m,
                )}
                view={view}
                isNext={view.instanceId === nextId}
                live={pool.enabled}
                threshold={threshold}
                now={now}
              />
            ))}
          </ul>
        )}
      </article>
    </li>
  );
}
