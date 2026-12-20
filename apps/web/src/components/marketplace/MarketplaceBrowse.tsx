import {
  AuthProvidersManageScope,
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type McpGatewayServer,
  type McpServerConfig,
  type ServerProvider,
} from "@stego-dev/contracts";
import { thrownErrorMessage } from "@stego-dev/client-runtime/errors";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import { BotIcon, ExternalLinkIcon, PlugIcon, PuzzleIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { deriveProviderInstanceEntries } from "~/providerInstances";
import { useEnvironmentScope } from "~/state/session";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { MCP_APPS, type McpApp } from "~/components/mcp/mcpApps";
import { openUseInAnotherApp } from "~/components/mcp/useInAnotherAppDialogStore";
import { AddProviderInstanceDialog } from "~/components/settings/AddProviderInstanceDialog";
import {
  getProviderStatusKey,
  getProviderSummary,
  getProviderVersionLabel,
} from "~/components/settings/providerStatus";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import {
  MARKETPLACE_AGENT_GROUP_LABELS,
  MARKETPLACE_SKILL_SOURCE_LABELS,
  OFFICIAL_MCP_GUIDES,
  collectMarketplaceSkillEntries,
  findMarketplaceConnectorConflict,
  groupMarketplaceSkillEntries,
  marketplaceAgentGroup,
  marketplaceAgentStatusMessage,
  matchesMarketplaceQuery,
  type MarketplaceOfficialConnectorPreset,
  type MarketplaceOfficialGuide,
  type MarketplaceOfficialGuideId,
} from "./marketplaceData";
import { DriveGlyph, NotionGlyph, SlackGlyph } from "./MarketplaceIcons";
import {
  MarketplaceAppRow,
  MarketplaceCard,
  MarketplaceEmpty,
  MarketplaceGroup,
  MarketplaceNotice,
} from "./MarketplacePrimitives";

const GUIDE_ICONS: Record<MarketplaceOfficialGuideId, typeof NotionGlyph> = {
  notion: NotionGlyph,
  slack: SlackGlyph,
  "google-drive": DriveGlyph,
};

const PROVIDER_STATUS_BADGE_VARIANTS = {
  disabled: "outline",
  error: "error",
  neutral: "info",
  ready: "success",
  warning: "warning",
} as const;

function openExternalLink(url: string, resolve: MessageResolver): void {
  void readLocalApi()
    ?.shell.openExternal(url)
    .catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: resolve(msg("Could not open the link")),
        description: thrownErrorMessage(error, resolve) ?? url,
      }),
    );
}

function OfficialGuideDetails({ guide }: { readonly guide: MarketplaceOfficialGuide }) {
  const m = useMessages();
  const connector = guide.kind === "connector" ? guide.connector : undefined;
  return (
    <div className="grid gap-2 text-xs leading-4 text-muted-foreground">
      <p className="text-foreground/85">{m(guide.description)}</p>
      {connector === undefined ? null : (
        <>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className="shrink-0 font-medium text-foreground">
              <T>Endpoint</T>
            </span>
            <code className="min-w-0 break-all rounded bg-muted px-1 py-0.5 font-mono text-2xs">
              {connector.endpointUrl}
            </code>
          </div>
          <p>{m(connector.accessSummary)}</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {connector.permissions.map((permission) => {
              const label = m(permission);
              return <li key={label}>{label}</li>;
            })}
          </ul>
        </>
      )}
    </div>
  );
}

function McpAppDetails({
  app,
  description,
}: {
  readonly app: McpApp;
  readonly description: string;
}) {
  const m = useMessages();
  return (
    <div className="grid gap-2 text-xs leading-4 text-muted-foreground">
      <p className="text-foreground/85">{description}</p>
      <ol className="list-decimal space-y-1 pl-4">
        {app.steps.map((step) => (
          <li key={step}>{m(step)}</li>
        ))}
      </ol>
      {app.note === undefined ? null : <p>{m(app.note)}</p>}
    </div>
  );
}

export function MarketplaceApps({
  environmentId,
  query,
  configs,
  servers,
  canAddMcpServer,
  onAddMcpServer,
  onAddOfficialConnector,
  onEditMcpServer,
}: {
  readonly environmentId: EnvironmentId;
  readonly query: string;
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly servers: ReadonlyArray<McpGatewayServer> | null;
  readonly canAddMcpServer: boolean;
  readonly onAddMcpServer: () => void;
  readonly onAddOfficialConnector: (connector: MarketplaceOfficialConnectorPreset) => void;
  readonly onEditMcpServer: (name: string, config: McpServerConfig) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const customTagline = gt`Connect a command or URL.`;
  const customDescription = gt`Add any MCP server by command or URL, then finish its sign-in from Installed.`;
  const appTagline = (app: McpApp): string => {
    switch (app.handoff.kind) {
      case "open":
        return gt`Add Stego as a connector.`;
      case "copy-url":
        return gt`Paste Stego's URL into ${{ app: app.name }}.`;
      case "copy-message":
        return gt`Send Stego's MCP details to ${{ app: app.name }}.`;
      case "commands":
        return gt`Install Stego with terminal commands.`;
      default: {
        const exhaustive: never = app.handoff;
        throw new Error(`Unknown MCP app handoff: ${JSON.stringify(exhaustive)}`);
      }
    }
  };
  const showCustomServer = matchesMarketplaceQuery(query, [
    "custom mcp server",
    "mcp",
    customTagline,
    customDescription,
  ]);
  const guides = OFFICIAL_MCP_GUIDES.filter((guide) =>
    matchesMarketplaceQuery(query, [
      guide.name,
      m(guide.tagline),
      m(guide.description),
      guide.kind === "connector" ? guide.connector.endpointUrl : null,
      ...(guide.kind === "connector" ? guide.connector.permissions.map((entry) => m(entry)) : []),
    ]),
  );
  const apps = MCP_APPS.filter(
    (app) =>
      !app.hidden &&
      matchesMarketplaceQuery(query, [
        app.name,
        appTagline(app),
        gt`Use Stego from ${{ app: app.name }} through MCP.`,
      ]),
  );
  const connectionCount = (showCustomServer ? 1 : 0) + guides.length;

  if (connectionCount === 0 && apps.length === 0) {
    return (
      <MarketplaceEmpty
        icon={<SearchIcon aria-hidden />}
        title={<T>No matching apps</T>}
        description={<T>Try another search, or add a custom MCP server.</T>}
        action={
          <Button size="sm" variant="outline" disabled={!canAddMcpServer} onClick={onAddMcpServer}>
            <PlugIcon aria-hidden />
            <T>Add custom MCP</T>
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      {connectionCount > 0 ? (
        <MarketplaceGroup
          id="marketplace-connect-tools"
          title={gt`Connect tools`}
          count={connectionCount}
          compactColumns
        >
          {showCustomServer ? (
            <MarketplaceAppRow
              icon={<PlugIcon aria-hidden className="size-4.5" />}
              title={gt`Custom MCP server`}
              tagline={customTagline}
              action={
                <Button
                  size="sm-touch"
                  variant="outline"
                  data-marketplace-row-action=""
                  disabled={!canAddMcpServer}
                  onClick={onAddMcpServer}
                >
                  <PlugIcon aria-hidden />
                  <T>Add server</T>
                </Button>
              }
              details={
                <p className="text-xs leading-4 text-muted-foreground">{customDescription}</p>
              }
              detailsLabel={gt`Show details for the custom MCP server`}
            />
          ) : null}
          {guides.map((guide) => {
            const Icon = GUIDE_ICONS[guide.id];
            const connector = guide.kind === "connector" ? guide.connector : undefined;
            const conflict =
              connector === undefined
                ? undefined
                : findMarketplaceConnectorConflict(configs, connector);
            const installedServer =
              conflict?.kind === "endpoint"
                ? servers?.find((server) => server.name === conflict.name)
                : undefined;
            const status =
              conflict?.kind === "endpoint" ? (
                installedServer?.signIn === "signed-in" &&
                installedServer.unavailable === undefined ? (
                  <Badge variant="success" size="sm">
                    <T>Connected</T>
                  </Badge>
                ) : installedServer?.signIn === "signed-out" &&
                  installedServer.unavailable === undefined ? (
                  <Badge variant="warning" size="sm">
                    <T>Sign-in pending</T>
                  </Badge>
                ) : (
                  <Badge variant="success" size="sm">
                    <T>Already added</T>
                  </Badge>
                )
              ) : conflict?.kind === "name" ? (
                <Badge variant="warning" size="sm">
                  <T>Name in use</T>
                </Badge>
              ) : undefined;
            const documentationAction = (
              <Button
                size="sm-touch"
                variant="outline"
                data-marketplace-row-action=""
                aria-label={gt`Open documentation for ${{ app: guide.name }}`}
                onClick={() => openExternalLink(guide.documentationUrl, m)}
              >
                <ExternalLinkIcon aria-hidden />
                <T>Open documentation</T>
              </Button>
            );
            const documentationSecondary = (
              <Button
                size="icon-sm"
                variant="ghost-muted"
                data-marketplace-icon-action=""
                aria-label={gt`Open documentation for ${{ app: guide.name }}`}
                onClick={() => openExternalLink(guide.documentationUrl, m)}
              >
                <ExternalLinkIcon aria-hidden />
              </Button>
            );
            return (
              <MarketplaceAppRow
                key={guide.id}
                icon={<Icon className="size-4.5" />}
                title={guide.name}
                tagline={m(guide.tagline)}
                status={status}
                action={
                  connector === undefined ? (
                    documentationAction
                  ) : conflict === undefined ? (
                    <Button
                      size="sm-touch"
                      variant="outline"
                      data-marketplace-row-action=""
                      disabled={!canAddMcpServer}
                      aria-label={gt`Review setup for ${{ app: guide.name }}`}
                      onClick={() => onAddOfficialConnector(connector)}
                    >
                      <PlugIcon aria-hidden />
                      <T>Review setup</T>
                    </Button>
                  ) : (
                    <Button
                      size="sm-touch"
                      variant="outline"
                      data-marketplace-row-action=""
                      disabled={!canAddMcpServer}
                      onClick={() => onEditMcpServer(conflict.name, conflict.config)}
                    >
                      <T>Review server</T>
                    </Button>
                  )
                }
                secondaryActions={connector === undefined ? undefined : documentationSecondary}
                details={<OfficialGuideDetails guide={guide} />}
                detailsLabel={gt`Show details for ${{ app: guide.name }}`}
              />
            );
          })}
        </MarketplaceGroup>
      ) : null}
      {apps.length > 0 ? (
        <MarketplaceGroup
          id="marketplace-use-stego"
          title={gt`Use Stego in another app`}
          count={apps.length}
          compactColumns
        >
          {apps.map((app) => {
            const description = gt`Use Stego from ${{ app: app.name }} through MCP.`;
            return (
              <MarketplaceAppRow
                key={app.id}
                icon={<img src={app.logo} alt="" className="size-5 rounded-sm object-cover" />}
                title={app.name}
                tagline={appTagline(app)}
                action={
                  <Button
                    size="sm-touch"
                    variant="outline"
                    data-marketplace-row-action=""
                    onClick={() => openUseInAnotherApp(environmentId)}
                  >
                    <PlugIcon aria-hidden />
                    <T>Open setup</T>
                  </Button>
                }
                secondaryActions={
                  app.docs ? (
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      data-marketplace-icon-action=""
                      aria-label={gt`Open documentation for ${{ app: app.name }}`}
                      onClick={() => openExternalLink(app.docs ?? "", m)}
                    >
                      <ExternalLinkIcon aria-hidden />
                    </Button>
                  ) : undefined
                }
                details={<McpAppDetails app={app} description={description} />}
                detailsLabel={gt`Show details for ${{ app: app.name }}`}
              />
            );
          })}
        </MarketplaceGroup>
      ) : null}
    </div>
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

  if (providers === null) {
    return (
      <MarketplaceEmpty
        icon={<Spinner size="md" />}
        title={<T>Checking agents</T>}
        description={<T>Waiting for this environment to report its agent runtimes.</T>}
      />
    );
  }

  const entries = deriveProviderInstanceEntries(providers);
  const visibleEntries = entries.filter((entry) => {
    const provider = entry.snapshot;
    const summary = getProviderSummary(provider, m);
    const driverLabel = PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver;
    return matchesMarketplaceQuery(query, [
      entry.displayName,
      driverLabel,
      provider.instanceId,
      summary.headline,
      summary.detail,
    ]);
  });
  const groups = (["ready", "needs-setup", "disabled"] as const)
    .map((group) => ({
      group,
      entries: visibleEntries.filter((entry) => marketplaceAgentGroup(entry.snapshot) === group),
    }))
    .filter((group) => group.entries.length > 0);
  const addButton = canManageProviders ? (
    <Button size="xs" onClick={() => setAddingAgent(true)}>
      <BotIcon aria-hidden />
      <T>Add agent</T>
    </Button>
  ) : null;

  return (
    <div className="space-y-5">
      <MarketplaceNotice action={addButton}>
        <T>
          Agent templates are not available yet. These are the agent runtimes reported by this
          environment.
        </T>
      </MarketplaceNotice>
      {entries.length === 0 ? (
        <MarketplaceEmpty
          icon={<BotIcon aria-hidden />}
          title={<T>No agents reported</T>}
          description={<T>Add an agent provider before using it in Stego.</T>}
          action={addButton ?? undefined}
        />
      ) : visibleEntries.length === 0 ? (
        <MarketplaceEmpty
          icon={<SearchIcon aria-hidden />}
          title={<T>No matching agents</T>}
          description={<T>Try another agent name, provider, or status.</T>}
        />
      ) : (
        groups.map(({ group, entries: groupEntries }) => (
          <MarketplaceGroup
            key={group}
            id={`marketplace-agents-${group}`}
            title={m(MARKETPLACE_AGENT_GROUP_LABELS[group])}
            count={groupEntries.length}
          >
            {groupEntries.map((entry) => {
              const provider = entry.snapshot;
              const summary = getProviderSummary(provider, m);
              const driverLabel = PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver;
              const version = getProviderVersionLabel(
                provider.version ?? provider.installedVersion ?? null,
              );
              const facts = [driverLabel, version].filter(
                (value): value is string => value !== null,
              );
              const description = summary.detail ?? facts.join(" · ");
              const statusKey = getProviderStatusKey(provider);
              return (
                <MarketplaceCard
                  key={entry.instanceId}
                  icon={
                    <ProviderInstanceIcon
                      driverKind={entry.driverKind}
                      displayName={entry.displayName}
                      accentColor={entry.accentColor}
                      acpRegistryIconUrl={entry.acpRegistryIconUrl}
                      iconClassName="size-5"
                    />
                  }
                  title={entry.displayName}
                  description={description}
                  status={
                    <Badge variant={PROVIDER_STATUS_BADGE_VARIANTS[statusKey]} size="sm">
                      {m(marketplaceAgentStatusMessage(provider))}
                    </Badge>
                  }
                  actions={
                    <Button
                      size="xs"
                      variant="outline"
                      render={
                        <Link
                          to="/settings/providers"
                          search={{ environmentId, instanceId: entry.instanceId }}
                        />
                      }
                    >
                      <T>Open setup</T>
                    </Button>
                  }
                />
              );
            })}
          </MarketplaceGroup>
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

export function MarketplaceSkills({
  environmentId,
  query,
  providers,
}: {
  readonly environmentId: EnvironmentId;
  readonly query: string;
  readonly providers: ReadonlyArray<ServerProvider> | null;
}) {
  const gt = useGT();
  const m = useMessages();

  if (providers === null) {
    return (
      <MarketplaceEmpty
        icon={<Spinner size="md" />}
        title={<T>Checking skills</T>}
        description={<T>Waiting for installed agents to report their skills.</T>}
      />
    );
  }

  const entries = collectMarketplaceSkillEntries(providers, query);
  const groups = groupMarketplaceSkillEntries(entries);
  const hasStaleCatalogs = entries.some((entry) => entry.catalogStale);

  return (
    <div className="space-y-5">
      <MarketplaceNotice>
        <T>
          Only user-invocable skills already reported by agents are listed. Installing or activating
          new skills is not available here yet.
        </T>
      </MarketplaceNotice>
      {hasStaleCatalogs ? (
        <MarketplaceNotice tone="warning">
          <T>
            Some agent skill catalogs may be stale because the environment has not loaded their
            current catalog.
          </T>
        </MarketplaceNotice>
      ) : null}
      {entries.length === 0 ? (
        <MarketplaceEmpty
          icon={query.trim().length > 0 ? <SearchIcon aria-hidden /> : <PuzzleIcon aria-hidden />}
          title={query.trim().length > 0 ? <T>No matching skills</T> : <T>No skills reported</T>}
          description={
            query.trim().length > 0 ? (
              <T>Try another skill name, description, scope, or agent.</T>
            ) : (
              <T>Installed agents have not reported user-invocable skills.</T>
            )
          }
        />
      ) : (
        groups.map(({ sourceKind, entries: groupEntries }) => (
          <MarketplaceGroup
            key={sourceKind}
            id={`marketplace-skills-${sourceKind}`}
            title={m(MARKETPLACE_SKILL_SOURCE_LABELS[sourceKind])}
            count={groupEntries.length}
          >
            {groupEntries.map((entry) => {
              const description =
                entry.skill.shortDescription ??
                entry.skill.description ??
                gt({
                  context: "marketplace skill without a description",
                })`No description reported.`;
              return (
                <MarketplaceCard
                  key={entry.key}
                  icon={<PuzzleIcon aria-hidden className="size-5" />}
                  title={entry.skillName}
                  description={description}
                  status={
                    entry.catalogStale ? (
                      <Badge variant="warning" size="sm">
                        <T>May be stale</T>
                      </Badge>
                    ) : (
                      <Badge variant="success" size="sm">
                        <T>Available</T>
                      </Badge>
                    )
                  }
                  actions={
                    <Button
                      size="xs"
                      variant="ghost"
                      render={
                        <Link
                          to="/settings/providers"
                          search={{ environmentId, instanceId: entry.provider.instanceId }}
                        />
                      }
                    >
                      <T>Open agent</T>
                    </Button>
                  }
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <ProviderInstanceIcon
                      driverKind={entry.provider.driver}
                      displayName={entry.providerName}
                      accentColor={entry.provider.accentColor}
                      acpRegistryIconUrl={entry.provider.iconUrl}
                      size="compact"
                      iconClassName="size-3.5"
                    />
                    <span className="truncate">{entry.providerName}</span>
                  </div>
                </MarketplaceCard>
              );
            })}
          </MarketplaceGroup>
        ))
      )}
    </div>
  );
}
