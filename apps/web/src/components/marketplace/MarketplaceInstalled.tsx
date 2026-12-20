import {
  AuthOrchestrationReadScope,
  type Bot,
  type BotId,
  isManagedSettingPath,
  type EnvironmentId,
  type McpGatewayServer,
  type McpGatewayServers,
  type McpServerConfig,
} from "@stego-dev/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  BuildingIcon,
  ChevronDownIcon,
  PackageOpenIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { useState } from "react";

import {
  formatEnvironmentQueryError,
  useEnvironmentQuery,
  type EnvironmentQueryView,
} from "~/state/query";
import { useManagedPolicy } from "~/state/managedPolicy";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { McpServerIcon } from "~/components/McpServerIcon";
import { useMcpSignInDialog } from "~/components/chat/McpSignInDialog";
import {
  classifyMcpServerGroup,
  configOf,
  gatewayOffImpact,
  groupMcpServers,
  mcpServerNote,
  type McpServerNote,
  type McpServerNoteTone,
} from "~/components/settings/toolsSettings.logic";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { matchesMarketplaceQuery } from "./marketplaceData";
import {
  MarketplaceCard,
  MarketplaceEmpty,
  MarketplaceGroup,
  MarketplaceNotice,
} from "./MarketplacePrimitives";

const NOTE_BADGE_VARIANTS: Record<McpServerNoteTone, "success" | "outline" | "warning" | "error"> =
  {
    ready: "success",
    muted: "outline",
    warning: "warning",
    error: "error",
  };

function noteStatus(
  note: McpServerNote,
  gt: ReturnType<typeof useGT>,
): {
  readonly label: string;
  readonly detail: string;
  readonly variant: "success" | "outline" | "warning" | "error";
} {
  const variant = NOTE_BADGE_VARIANTS[note.tone];
  switch (note.kind) {
    case "signed-in-turned-off":
      return {
        label: gt({ context: "MCP server status" })`Turned off`,
        detail: gt`Turned off in settings. Stego still holds its sign-in.`,
        variant,
      };
    case "signed-in-local":
      return {
        label: gt({ context: "MCP server runs locally as a command" })`Local`,
        detail: gt`Runs on this machine. Stego still holds its sign-in.`,
        variant,
      };
    case "signed-in-insecure":
      return {
        label: gt({ context: "MCP server uses unencrypted HTTP" })`Plain HTTP`,
        detail: gt`Plain HTTP to another machine; Stego won't send it a sign-in. Stego still holds its sign-in.`,
        variant,
      };
    case "unreachable":
      return {
        label: gt({ context: "MCP server did not answer" })`Unreachable`,
        detail: gt`Couldn't reach it to check for a sign-in.`,
        variant,
      };
    case "headers":
      return {
        label: gt({ context: "MCP server authenticates via custom HTTP headers" })`Uses headers`,
        detail: gt`Uses the headers set here.`,
        variant,
      };
    case "no-sign-in":
      return {
        label: gt({ context: "MCP server needs no OAuth sign-in" })`No sign-in`,
        detail: gt`Needs no sign-in.`,
        variant,
      };
    case "local":
      return {
        label: gt({ context: "MCP server runs locally as a command" })`Local`,
        detail: gt`Runs on this machine; agents start it themselves.`,
        variant,
      };
    case "insecure":
      return {
        label: gt({ context: "MCP server uses unencrypted HTTP" })`Plain HTTP`,
        detail: gt`Plain HTTP to another machine; Stego won't send it a sign-in.`,
        variant,
      };
    case "turned-off":
      return {
        label: gt({ context: "MCP server status" })`Turned off`,
        detail: gt`Turned off in settings.`,
        variant,
      };
  }
}

function serverStatus(
  server: McpGatewayServer,
  config: McpServerConfig | undefined,
  gt: ReturnType<typeof useGT>,
) {
  const note = mcpServerNote(server, config);
  if (note !== null) return noteStatus(note, gt);
  if (server.signIn === "signed-in") {
    return {
      label: gt({ context: "MCP server status" })`Signed in`,
      detail: gt`Stego holds a sign-in for this server.`,
      variant: "success" as const,
    };
  }
  if (classifyMcpServerGroup(server) === "needs-sign-in") {
    return {
      label: gt({ context: "MCP server status" })`Needs sign-in`,
      detail: gt`Sign in before agents can use this server through Stego.`,
      variant: "warning" as const,
    };
  }
  return {
    label: gt({ context: "MCP server status" })`Available`,
    detail: gt`The environment reports this server as available.`,
    variant: "info" as const,
  };
}

function groupTitle(
  group: ReturnType<typeof classifyMcpServerGroup>,
  gt: ReturnType<typeof useGT>,
) {
  switch (group) {
    case "signed-in":
      return gt({ context: "MCP server group heading" })`Signed in`;
    case "needs-sign-in":
      return gt({ context: "MCP server group heading" })`Needs sign-in`;
    case "other":
      return gt({ context: "MCP server group heading" })`Other servers`;
  }
}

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
}) {
  const gt = useGT();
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
        icon={serversQuery.error === null ? <Spinner size="md" /> : <PackageOpenIcon aria-hidden />}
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

  const visibleServers = serversQuery.data.servers.filter((server) => {
    const config = configOf(configs, server.name);
    const status = serverStatus(server, config, gt);
    return matchesMarketplaceQuery(query, [
      server.name,
      server.summary,
      status.label,
      status.detail,
    ]);
  });
  const { groups } = groupMcpServers(visibleServers);
  const offImpact = gatewayOffImpact(serversQuery.data.enabled, serversQuery.data.servers);
  const searching = query.trim().length > 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
          <T>These MCP servers are configured in this environment.</T>
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Refresh installed MCP servers`}
            disabled={serversQuery.isPending}
            onClick={() => serversQuery.refresh()}
          >
            <RefreshIcon refreshing={serversQuery.isPending} />
          </Button>
          {canManage ? (
            <Button size="xs" variant="outline" disabled={!canEdit} onClick={onAdd}>
              <PlusIcon aria-hidden />
              <T>Add server</T>
            </Button>
          ) : null}
        </div>
      </div>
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
      {serversQuery.data.servers.length === 0 ? (
        <MarketplaceEmpty
          icon={<PackageOpenIcon aria-hidden />}
          title={<T>No MCP servers installed</T>}
          description={
            canManage ? (
              <T>Add a custom server or import one from an agent's config in Tools settings.</T>
            ) : (
              <T>No MCP servers are configured on this environment.</T>
            )
          }
          action={
            canManage ? (
              <Button size="sm" disabled={!canEdit} onClick={onAdd}>
                <PlusIcon aria-hidden />
                <T>Add server</T>
              </Button>
            ) : undefined
          }
        />
      ) : visibleServers.length === 0 && searching ? (
        <MarketplaceEmpty
          icon={<SearchIcon aria-hidden />}
          title={<T>No matching installed servers</T>}
          description={<T>Try another server name, address, command, or status.</T>}
        />
      ) : (
        groups.map(({ group, servers }) => (
          <MarketplaceGroup
            key={group}
            id={`marketplace-installed-${group}`}
            title={groupTitle(group, gt)}
            count={servers.length}
          >
            {servers.map((server) => (
              <MarketplaceInstalledServerCard
                key={server.name}
                environmentId={environmentId}
                server={server}
                config={configOf(configs, server.name)}
                canManage={canManage}
                canEdit={canEdit}
                editDisabledReason={editDisabledReason}
                lockedReason={lockedReason(server.name)}
                isRefreshing={serversQuery.isPending}
                bots={botsQuery.data?.bots ?? null}
                canReadBots={canReadBots}
                botsPending={canReadBots && botsQuery.data === null && botsQuery.error === null}
                onEdit={onEdit}
                onRecheck={() => serversQuery.refresh()}
              />
            ))}
          </MarketplaceGroup>
        ))
      )}
    </div>
  );
}

function MarketplaceInstalledServerCard({
  environmentId,
  server,
  config,
  canManage,
  canEdit,
  editDisabledReason,
  lockedReason,
  isRefreshing,
  bots,
  canReadBots,
  botsPending,
  onEdit,
  onRecheck,
}: {
  readonly environmentId: EnvironmentId;
  readonly server: McpGatewayServer;
  readonly config: McpServerConfig | undefined;
  readonly canManage: boolean;
  readonly canEdit: boolean;
  readonly editDisabledReason: string | undefined;
  readonly lockedReason: string | undefined;
  readonly isRefreshing: boolean;
  readonly bots: ReadonlyArray<Bot> | null;
  readonly canReadBots: boolean;
  readonly botsPending: boolean;
  readonly onEdit: (name: string, config: McpServerConfig) => void;
  readonly onRecheck: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, { reportFailure: false });
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    reportFailure: false,
  });
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [signingOut, setSigningOut] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [savingAccess, setSavingAccess] = useState(false);
  const [removing, setRemoving] = useState<"confirm" | "busy" | null>(null);
  const input = { server: server.name };
  const { begin, dialog } = useMcpSignInDialog({
    server: server.name,
    start: async () => {
      const result = await start({ environmentId, input });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      const result = await complete({ environmentId, input: { ...input, callbackUrl } });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value };
    },
  });

  const leave = async () => {
    setSigningOut(true);
    const result = await signOut({ environmentId, input });
    setSigningOut(false);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't sign out of ${{ server: server.name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : { type: "success", title: gt`Signed out of ${{ server: server.name }}` },
    );
  };

  const toggle = async () => {
    if (config === undefined) return;
    const enabled = !config.enabled;
    setToggling(true);
    const result = await save({
      environmentId,
      input: { patch: { mcpServers: { [server.name]: { ...config, enabled } } } },
    });
    setToggling(false);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't update ${{ server: server.name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : {
            type: "success",
            title: enabled
              ? gt`${{ server: server.name }} turned on`
              : gt`${{ server: server.name }} turned off`,
          },
    );
  };

  const writeBotAccess = async (allowedBots: ReadonlyArray<BotId> | null) => {
    if (config === undefined) return;
    setSavingAccess(true);
    const result = await save({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            [server.name]: {
              ...config,
              allowedBots: allowedBots === null ? null : [...new Set(allowedBots)],
            },
          },
        },
      },
    });
    setSavingAccess(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't update bot access for ${{ server: server.name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
  };

  const toggleBotAccess = (botId: BotId, allowed: boolean) => {
    const next = new Set(config?.allowedBots ?? []);
    if (allowed) next.add(botId);
    else next.delete(botId);
    void writeBotAccess([...next]);
  };

  const remove = async () => {
    setRemoving("busy");
    const signedOut =
      config?.transport.type === "http" ? await signOut({ environmentId, input }) : undefined;
    const result =
      signedOut?._tag === "Failure"
        ? signedOut
        : await save({
            environmentId,
            input: { patch: { mcpServers: { [server.name]: null } } },
          });
    setRemoving(null);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't remove ${{ server: server.name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : { type: "success", title: gt`Removed ${{ server: server.name }}` },
    );
  };

  const group = classifyMcpServerGroup(server);
  const note = mcpServerNote(server, config);
  const offersSignIn = server.signIn === "signed-out" && server.unavailable === undefined;
  const status = serverStatus(server, config, gt);
  const manageDisabled = !canEdit || lockedReason !== undefined;
  const manageDisabledReason = lockedReason ?? editDisabledReason;
  const description = server.summary.trim().length > 0 ? server.summary : gt`No address reported.`;

  const signInControl =
    server.signIn === "signed-in" ? (
      <Button
        variant="outline"
        size="xs"
        disabled={signingOut}
        aria-busy={signingOut}
        aria-label={gt`Sign out of ${{ server: server.name }}`}
        onClick={() => void leave()}
      >
        {signingOut ? <T>Signing out…</T> : <T>Sign out</T>}
      </Button>
    ) : group === "needs-sign-in" ? (
      <Button
        variant={offersSignIn ? "default" : "outline"}
        size="xs"
        disabled={!offersSignIn}
        aria-label={gt`Sign in to ${{ server: server.name }}`}
        onClick={() => void begin()}
      >
        <T>Sign in</T>
      </Button>
    ) : note?.kind === "unreachable" ? (
      <Button
        variant="outline"
        size="xs"
        disabled={isRefreshing}
        aria-busy={isRefreshing}
        aria-label={gt`Check ${{ server: server.name }} again`}
        onClick={onRecheck}
      >
        {isRefreshing ? <T>Checking…</T> : <T>Check again</T>}
      </Button>
    ) : null;

  const editButtons =
    config === undefined ? null : (
      <>
        <Button
          size="xs"
          variant="outline"
          disabled={manageDisabled || toggling}
          aria-busy={toggling}
          onClick={() => void toggle()}
        >
          {config.enabled ? <T>Disable</T> : <T>Enable</T>}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={manageDisabled}
          onClick={() => onEdit(server.name, config)}
        >
          <T>Edit</T>
        </Button>
        <Button
          size="xs"
          variant="ghost-destructive"
          disabled={manageDisabled || removing !== null}
          onClick={() => setRemoving("confirm")}
        >
          <T>Remove</T>
        </Button>
      </>
    );

  const configuredBotIds = config?.allowedBots;
  const restricted = configuredBotIds !== undefined && configuredBotIds !== null;
  const selectedBotIds = restricted ? [...new Set(configuredBotIds)] : [];
  const selectedBotIdSet = new Set(selectedBotIds);
  const activeBots = (bots ?? []).filter((bot) => bot.archivedAt === null);
  const activeBotIds = new Set(activeBots.map((bot) => bot.id));
  const selectableBots: ReadonlyArray<{
    readonly id: BotId;
    readonly name: string;
    readonly archived: boolean;
    readonly missing: boolean;
  }> = [
    ...activeBots.map((bot) => ({ id: bot.id, name: bot.name, archived: false, missing: false })),
    ...selectedBotIds
      .filter((botId) => !activeBotIds.has(botId))
      .map((botId) => {
        const known = bots?.find((bot) => bot.id === botId);
        return {
          id: botId,
          name: known?.name ?? botId,
          archived: known !== undefined && known.archivedAt !== null,
          missing: known === undefined,
        };
      }),
  ];
  const botAccessLabel = !restricted
    ? gt`Unrestricted`
    : selectedBotIds.length === 0
      ? gt`No bots`
      : selectedBotIds.length === 1
        ? gt`1 bot`
        : gt`${{ count: selectedBotIds.length }} bots`;
  const botAccessControl =
    config === undefined ? null : canManage && !manageDisabled && canReadBots ? (
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="xs"
              variant="outline"
              disabled={savingAccess || botsPending || bots === null}
              aria-busy={savingAccess || botsPending}
              aria-label={gt`Choose which bots can use ${{ server: server.name }}`}
            />
          }
        >
          <BotIcon aria-hidden />
          {botAccessLabel}
          <ChevronDownIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start" width="content" className="min-w-64">
          <MenuCheckboxItem
            variant="switch"
            checked={restricted}
            disabled={savingAccess}
            onCheckedChange={(checked) => {
              if (checked === true) {
                void writeBotAccess([]);
              } else {
                void writeBotAccess(null);
              }
            }}
          >
            <T>Limit access to selected bots</T>
          </MenuCheckboxItem>
          <MenuSeparator />
          <MenuGroupLabel>
            <T>Allowed bots</T>
          </MenuGroupLabel>
          {selectableBots.length === 0 ? (
            <MenuItem disabled>
              <T>No bots yet</T>
            </MenuItem>
          ) : (
            selectableBots.map((bot) => (
              <MenuCheckboxItem
                key={bot.id}
                checked={restricted && selectedBotIdSet.has(bot.id)}
                disabled={!restricted || savingAccess}
                onCheckedChange={(checked) => toggleBotAccess(bot.id, checked === true)}
              >
                <span className="min-w-0 truncate">{bot.name}</span>
                {bot.archived ? (
                  <span className="text-muted-foreground">
                    (<T>archived</T>)
                  </span>
                ) : bot.missing ? (
                  <span className="text-muted-foreground">
                    (<T>not in roster</T>)
                  </span>
                ) : null}
              </MenuCheckboxItem>
            ))
          )}
          <MenuSeparator />
          <MenuGroupLabel className="max-w-72 whitespace-normal">
            {config.transport.type === "stdio" ? (
              <T>
                Local command servers are enforced when agent sessions open; already running local
                processes cannot be interrupted by this setting.
              </T>
            ) : (
              <T>
                HTTP servers are relayed through Stego for new sessions. Narrowing access ends
                existing relayed sessions, but direct connections already open cannot be
                interrupted.
              </T>
            )}
          </MenuGroupLabel>
        </MenuPopup>
      </Menu>
    ) : (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <BotIcon aria-hidden className="size-3.5" />
        <span className="truncate">{botAccessLabel}</span>
      </span>
    );

  return (
    <>
      <MarketplaceCard
        icon={
          <McpServerIcon
            icon={server.icon}
            command={config?.transport.type === "stdio"}
            className="size-5"
          />
        }
        title={server.name}
        description={description}
        status={
          <SharedTooltipTrigger
            render={<Badge variant={status.variant} size="sm" />}
            label={status.detail}
          >
            {status.label}
          </SharedTooltipTrigger>
        }
        actions={
          canManage ? (
            <>
              {signInControl}
              {config === undefined ? null : manageDisabledReason === undefined ? (
                <span className="inline-flex items-center gap-1.5">{editButtons}</span>
              ) : (
                <SharedTooltipTrigger
                  render={
                    <span
                      tabIndex={0}
                      role="group"
                      aria-disabled="true"
                      aria-label={manageDisabledReason}
                      className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                  label={manageDisabledReason}
                >
                  <span inert className="inline-flex items-center gap-1.5">
                    {editButtons}
                  </span>
                </SharedTooltipTrigger>
              )}
            </>
          ) : undefined
        }
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {botAccessControl}
          {lockedReason === undefined ? null : (
            <SharedTooltipTrigger
              render={<Badge variant="outline" size="sm" />}
              label={lockedReason}
            >
              <BuildingIcon aria-hidden />
              <T>Managed</T>
            </SharedTooltipTrigger>
          )}
        </div>
      </MarketplaceCard>
      {dialog}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && removing !== "busy") setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Remove ${{ server: server.name }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {server.signIn === "signed-in" ? (
                <T>Agents stop getting it from Stego, and Stego signs out of it.</T>
              ) : (
                <T>Agents stop getting it from Stego.</T>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={removing === "busy"}
              render={<Button variant="outline" disabled={removing === "busy"} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={removing === "busy"}
              onClick={() => void remove()}
            >
              {removing === "busy" && <Spinner size="sm" />}
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
