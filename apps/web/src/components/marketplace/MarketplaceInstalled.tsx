import {
  AuthOrchestrationReadScope,
  isManagedSettingPath,
  type EnvironmentId,
  type McpGatewayServers,
  type McpServerConfig,
} from "@stego-dev/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { PackageOpenIcon, PlugIcon, PlusIcon } from "lucide-react";

import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";
import { useManagedPolicy } from "~/state/managedPolicy";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { configOf, gatewayOffImpact } from "~/components/settings/toolsSettings.logic";
import { Button } from "~/components/ui/button";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  MarketplaceEmpty,
  MarketplaceNotice,
  MarketplaceRows,
  MarketplaceShelf,
} from "./MarketplacePrimitives";
import { MarketplaceServerRow } from "./MarketplaceServerRow";
import { useMcpServerSearch } from "./useMcpServerStatus";

export function MarketplaceInstalled({
  environmentId,
  query,
  serversQuery,
  configs,
  canManage,
  canEdit,
  editDisabledReason,
  onAdd,
  onEdit,
  onSignIn,
  onBrowse,
}: {
  readonly environmentId: EnvironmentId;
  readonly query: string;
  readonly serversQuery: EnvironmentQueryView<McpGatewayServers>;
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly canManage: boolean;
  readonly canEdit: boolean;
  readonly editDisabledReason: string | undefined;
  readonly onAdd: () => void;
  readonly onEdit: (name: string, config: McpServerConfig) => void;
  readonly onSignIn: (name: string) => void;
  readonly onBrowse: () => void;
}) {
  const gt = useGT();
  const searchServers = useMcpServerSearch();
  const policy = useManagedPolicy(environmentId);
  const canReadBots = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const botsQuery = useEnvironmentQuery(
    canReadBots ? serverEnvironment.botsList({ environmentId, input: {} }) : null,
  );
  const managed = policy && gt`Managed by ${{ organization: policy.organization }}.`;
  const lockedReason = (name: string) =>
    isManagedSettingPath(policy, `mcpServers.${name}`) ? managed : undefined;

  if (serversQuery.data === null) {
    return (
      <MarketplaceEmpty
        icon={<PackageOpenIcon aria-hidden />}
        waiting={serversQuery.error === null}
        title={
          serversQuery.error === null ? (
            <T>Checking installed MCP servers…</T>
          ) : (
            <T>Couldn't check installed MCP servers</T>
          )
        }
        description={
          serversQuery.error === null ? (
            <T>Waiting for the environment to report sign-ins and availability.</T>
          ) : (
            <span role="alert">{serversQuery.error}</span>
          )
        }
        action={
          serversQuery.error === null ? undefined : (
            <Button size="sm" variant="outline" onClick={() => serversQuery.refresh()}>
              <T>Try again</T>
            </Button>
          )
        }
      />
    );
  }

  const { servers } = serversQuery.data;
  const visibleServers = searchServers(servers, configs, query);
  const offImpact = gatewayOffImpact(serversQuery.data.enabled, servers);
  const checkAgain = (
    <Button
      size="sm"
      variant="ghost-muted"
      disabled={serversQuery.isPending}
      onClick={() => serversQuery.refresh()}
    >
      <RefreshIcon refreshing={serversQuery.isPending} />
      <T>Check again</T>
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      {offImpact !== null ? (
        <MarketplaceNotice
          tone="warning"
          action={
            <Button
              size="xs"
              variant="outline"
              render={
                <Link
                  to="/settings/labs"
                  search={{ machine: environmentId }}
                  hash="mcp-gateway-beta"
                />
              }
            >
              <T>Open Labs</T>
            </Button>
          }
        >
          {offImpact === "sign-in" ? (
            <T>The MCP gateway is off, so you can't sign in here.</T>
          ) : offImpact === "use" ? (
            <T>The MCP gateway is off, so agents don't use these sign-ins.</T>
          ) : (
            <T>The MCP gateway is off. Turn it on in Labs to use sign-ins here.</T>
          )}
        </MarketplaceNotice>
      ) : null}
      {editDisabledReason === undefined ? null : (
        <MarketplaceNotice>{editDisabledReason}</MarketplaceNotice>
      )}
      {servers.length === 0 ? (
        <MarketplaceEmpty
          icon={<PlugIcon aria-hidden />}
          title={<T>No MCP servers installed</T>}
          description={
            canManage ? (
              <T>Connect a service such as Notion, or add your own server by command or URL.</T>
            ) : (
              <T>No MCP servers are configured on this environment.</T>
            )
          }
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {canManage ? (
                <>
                  <Button size="sm" variant="outline" onClick={onBrowse}>
                    <T>Browse apps</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={gt`Add server`}
                    disabled={!canEdit}
                    onClick={onAdd}
                  >
                    <PlusIcon aria-hidden />
                    <T>Add server</T>
                  </Button>
                </>
              ) : null}
              {checkAgain}
            </div>
          }
        />
      ) : (
        <MarketplaceShelf
          id="marketplace-installed-servers"
          title={gt`Your servers`}
          count={visibleServers.length}
          description={gt`Agents on this environment can use what is switched on.`}
          action={
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Refresh installed MCP servers`}
              disabled={serversQuery.isPending}
              onClick={() => serversQuery.refresh()}
            >
              <RefreshIcon refreshing={serversQuery.isPending} />
            </Button>
          }
        >
          <MarketplaceRows layoutKey={visibleServers.map((server) => server.name).join()}>
            {visibleServers.map((server) => (
              <MarketplaceServerRow
                key={server.name}
                environmentId={environmentId}
                server={server}
                config={configOf(configs, server.name)}
                bots={botsQuery.data?.bots ?? null}
                canManage={canManage}
                canReadBots={canReadBots}
                lockedReason={lockedReason(server.name)}
                editDisabledReason={editDisabledReason}
                checking={serversQuery.isPending}
                onEdit={onEdit}
                onSignIn={onSignIn}
                onRecheck={() => serversQuery.refresh()}
              />
            ))}
          </MarketplaceRows>
        </MarketplaceShelf>
      )}
    </div>
  );
}
