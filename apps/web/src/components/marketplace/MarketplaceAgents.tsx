import {
  AuthProvidersManageScope,
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type ServerProvider,
} from "@stego-dev/contracts";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { BotIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "~/providerInstances";
import { useEnvironmentScope } from "~/state/session";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { AddProviderInstanceDialog } from "~/components/settings/AddProviderInstanceDialog";
import {
  getProviderStatusKey,
  getProviderSummary,
  getProviderVersionLabel,
} from "~/components/settings/providerStatus";
import { Button } from "~/components/ui/button";
import {
  MarketplaceEmpty,
  MarketplaceGrid,
  marketplaceItemClassName,
  MarketplaceShelf,
  MarketplaceStatus,
  MarketplaceTile,
  shelfDelay,
  shelfItemClassName,
  type MarketplaceStatusTone,
} from "./MarketplacePrimitives";
import {
  MARKETPLACE_AGENT_GROUP_LABELS,
  marketplaceAgentGroup,
  marketplaceAgentStatusMessage,
  matchesMarketplaceQuery,
  type MarketplaceAgentGroup,
} from "./marketplaceData";

const STATUS_TONES: Record<ReturnType<typeof getProviderStatusKey>, MarketplaceStatusTone> = {
  disabled: "neutral",
  error: "error",
  neutral: "neutral",
  ready: "success",
  warning: "warning",
};

export function searchMarketplaceAgents(
  providers: ReadonlyArray<ServerProvider>,
  query: string,
  resolve: MessageResolver,
): ReadonlyArray<ProviderInstanceEntry> {
  return deriveProviderInstanceEntries(providers).filter((entry) => {
    const summary = getProviderSummary(entry.snapshot, resolve);
    return matchesMarketplaceQuery(query, [
      entry.displayName,
      PROVIDER_DISPLAY_NAMES[entry.snapshot.driver] ?? entry.snapshot.driver,
      entry.instanceId,
      summary.headline,
      summary.detail,
    ]);
  });
}

/** One agent. The row is a link to where its settings are. */
function AgentItem({
  entry,
  group,
  index,
  environmentId,
}: {
  readonly entry: ProviderInstanceEntry;
  readonly group: MarketplaceAgentGroup;
  readonly index: number;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const provider = entry.snapshot;
  const driverLabel = PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver;
  const version = getProviderVersionLabel(provider.version ?? provider.installedVersion ?? null);
  const models = provider.models.length;
  const facts = [
    driverLabel === entry.displayName ? null : driverLabel,
    version,
    group !== "ready" || models === 0
      ? null
      : gt`${plural(
          { count: models },
          { one: part`${{ count: models }} model`, other: part`${{ count: models }} models` },
        )}`,
  ].filter((fact) => fact !== null);
  // Only a provider that needs its owner has something to explain.
  const problem = group === "needs-setup" ? getProviderSummary(provider, m).detail : null;
  return (
    <li style={shelfDelay(index)} className={shelfItemClassName}>
      <Link
        to="/settings/providers"
        search={{ environmentId, instanceId: entry.instanceId }}
        data-marketplace-item=""
        className={cn(
          marketplaceItemClassName,
          "group/agent outline-hidden transition-colors duration-150 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
        )}
      >
        <MarketplaceTile muted={group === "disabled"}>
          <ProviderInstanceIcon
            driverKind={entry.driverKind}
            displayName={entry.displayName}
            accentColor={entry.accentColor}
            acpRegistryIconUrl={entry.acpRegistryIconUrl}
            iconClassName="size-5"
          />
        </MarketplaceTile>
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "truncate text-sm leading-5 font-medium",
              group === "disabled" ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {entry.displayName}
          </span>
          {group === "needs-setup" ? (
            <>
              <MarketplaceStatus tone={STATUS_TONES[getProviderStatusKey(provider)]}>
                {m(marketplaceAgentStatusMessage(provider))}
              </MarketplaceStatus>
              {problem === null ? null : (
                <span className="line-clamp-2 text-xs leading-4.5 wrap-anywhere text-muted-foreground">
                  {problem}
                </span>
              )}
            </>
          ) : facts.length === 0 ? null : (
            <span className="truncate text-xs leading-4.5 text-muted-foreground tabular-nums">
              {facts.join(" · ")}
            </span>
          )}
        </span>
        <ChevronRightIcon
          aria-hidden
          className="size-4 shrink-0 text-icon-muted opacity-0 transition-opacity duration-150 group-hover/agent:opacity-100 group-focus-visible/agent:opacity-100 motion-reduce:transition-none rtl:rotate-180"
        />
      </Link>
    </li>
  );
}

export function MarketplaceAgents({
  environmentId,
  environmentLabel,
  query,
  providers,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly query: string;
  readonly providers: ReadonlyArray<ServerProvider> | null;
}) {
  const m = useMessages();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [addingAgent, setAddingAgent] = useState(false);
  const searching = query.trim().length > 0;

  if (providers === null) {
    return (
      <MarketplaceEmpty
        waiting
        title={<T>Checking agents</T>}
        description={<T>Waiting for this environment to report its agent runtimes.</T>}
      />
    );
  }

  const entries = searchMarketplaceAgents(providers, query, m);
  const groups = (["ready", "needs-setup", "disabled"] as const)
    .map((group) => ({
      group,
      entries: entries.filter((entry) => marketplaceAgentGroup(entry.snapshot) === group),
    }))
    .filter((group) => group.entries.length > 0);

  return (
    <div className="flex flex-col gap-8">
      {entries.length === 0 ? (
        <MarketplaceEmpty
          icon={<BotIcon aria-hidden />}
          title={<T>No agents reported</T>}
          description={<T>Add an agent provider before using it in Stego.</T>}
          action={
            canManageProviders ? (
              <Button size="sm" variant="outline" onClick={() => setAddingAgent(true)}>
                <PlusIcon aria-hidden />
                <T>Add agent</T>
              </Button>
            ) : undefined
          }
        />
      ) : (
        groups.map(({ group, entries: groupEntries }, groupIndex) => (
          <MarketplaceShelf
            key={group}
            id={`marketplace-agents-${group}`}
            title={m(MARKETPLACE_AGENT_GROUP_LABELS[group])}
            count={groupEntries.length}
            action={
              groupIndex === 0 && canManageProviders && !searching ? (
                <Button size="xs" variant="outline" onClick={() => setAddingAgent(true)}>
                  <PlusIcon aria-hidden />
                  <T>Add agent</T>
                </Button>
              ) : undefined
            }
          >
            <MarketplaceGrid layoutKey={groupEntries.map((entry) => entry.instanceId).join()}>
              {groupEntries.map((entry, index) => (
                <AgentItem
                  key={entry.instanceId}
                  entry={entry}
                  group={group}
                  index={index}
                  environmentId={environmentId}
                />
              ))}
            </MarketplaceGrid>
          </MarketplaceShelf>
        ))
      )}
      {addingAgent ? (
        <AddProviderInstanceDialog
          open={addingAgent}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          onOpenChange={setAddingAgent}
        />
      ) : null}
    </div>
  );
}
