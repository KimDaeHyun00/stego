import type {
  Bot,
  BotId,
  EnvironmentId,
  McpGatewayServer,
  McpServerConfig,
} from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  BuildingIcon,
  EllipsisIcon,
  LogOutIcon,
  PencilIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { McpServerIcon } from "~/components/McpServerIcon";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { useRowMenu } from "../../hooks/useRowMenu";
import { MarketplaceBotAccess } from "./MarketplaceBotAccess";
import { MarketplaceStatus, MarketplaceTile } from "./MarketplacePrimitives";
import { marketplaceConnectorOffersSignIn } from "./marketplaceData";
import { useMcpServerStatus } from "./useMcpServerStatus";

/** One installed server: what it is, how it stands, who may use it, and its switch. */
export function MarketplaceServerRow({
  environmentId,
  server,
  config,
  bots,
  canManage,
  canReadBots,
  lockedReason,
  editDisabledReason,
  checking,
  onEdit,
  onSignIn,
  onRecheck,
}: {
  readonly environmentId: EnvironmentId;
  readonly server: McpGatewayServer;
  readonly config: McpServerConfig | undefined;
  readonly bots: ReadonlyArray<Bot> | null;
  readonly canManage: boolean;
  readonly canReadBots: boolean;
  /** Set when the organization decides about this server. */
  readonly lockedReason: string | undefined;
  readonly editDisabledReason: string | undefined;
  readonly checking: boolean;
  readonly onEdit: (name: string, config: McpServerConfig) => void;
  readonly onSignIn: (name: string) => void;
  readonly onRecheck: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const statusOf = useMcpServerStatus();
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [signingOut, setSigningOut] = useState(false);
  const [savingAccess, setSavingAccess] = useState(false);
  const [removing, setRemoving] = useState<"confirm" | "busy" | null>(null);
  const rowMenu = useRowMenu();
  // Where the switch was just put, until the environment says the same.
  const [switching, setSwitching] = useState<boolean | null>(null);
  const { name } = server;
  const input = { server: name };
  const shownConfig =
    config === undefined || switching === null ? config : { ...config, enabled: switching };
  const status = statusOf(server, shownConfig);
  const offersSignIn = marketplaceConnectorOffersSignIn(server) && shownConfig?.enabled !== false;
  const disabledReason = lockedReason ?? editDisabledReason;
  const canEdit = canManage && config !== undefined && disabledReason === undefined;
  const address = server.summary.trim().length > 0 ? server.summary : gt`No address reported.`;

  const write = (next: McpServerConfig | null) =>
    save({ environmentId, input: { patch: { mcpServers: { [name]: next } } } });

  const leave = async () => {
    setSigningOut(true);
    const result = await signOut({ environmentId, input });
    setSigningOut(false);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't sign out of ${{ server: name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : { type: "success", title: gt`Signed out of ${{ server: name }}` },
    );
  };

  const toggle = async (enabled: boolean) => {
    if (config === undefined) return;
    setSwitching(enabled);
    const result = await write({ ...config, enabled });
    setSwitching(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't update ${{ server: name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
  };

  const changeBots = async (allowedBots: ReadonlyArray<BotId> | null) => {
    if (config === undefined) return;
    setSavingAccess(true);
    const result = await write({ ...config, allowedBots });
    setSavingAccess(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't update bot access for ${{ server: name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
  };

  const remove = async () => {
    setRemoving("busy");
    const signedOut =
      config?.transport.type === "http" ? await signOut({ environmentId, input }) : undefined;
    const result = signedOut?._tag === "Failure" ? signedOut : await write(null);
    setRemoving(null);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't remove ${{ server: name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : { type: "success", title: gt`Removed ${{ server: name }}` },
    );
  };

  const enableSwitch =
    config === undefined ? null : (
      <Switch
        checked={shownConfig?.enabled ?? config.enabled}
        disabled={!canEdit || switching !== null}
        aria-label={gt`Let agents use ${{ server: name }}`}
        onCheckedChange={(checked) => void toggle(checked)}
      />
    );

  const hasMenu = canManage && (canEdit || server.signIn === "signed-in");

  return (
    <li
      onContextMenu={hasMenu ? rowMenu.onContextMenu : undefined}
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5"
    >
      <MarketplaceTile muted={shownConfig?.enabled === false}>
        <McpServerIcon
          icon={server.icon}
          command={config?.transport.type === "stdio"}
          className="size-5"
        />
      </MarketplaceTile>
      <div className="flex min-w-0 flex-1 basis-0 flex-col">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-sm leading-5 font-medium text-foreground">{name}</h3>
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
        <div className="flex min-w-0 items-center gap-1.5 text-xs leading-4.5 text-muted-foreground">
          <SharedTooltipTrigger
            render={<span className="flex shrink-0" />}
            label={status.detail}
            align="start"
          >
            <MarketplaceStatus tone={status.tone}>{status.label}</MarketplaceStatus>
          </SharedTooltipTrigger>
          <span aria-hidden>·</span>
          <SharedTooltipTrigger
            render={<span className="min-w-0 truncate font-mono select-text" />}
            label={address}
            align="start"
          >
            {address}
          </SharedTooltipTrigger>
        </div>
      </div>
      <div className="flex min-w-0 shrink-0 items-center gap-1 @max-[38rem]/marketplace:order-last @max-[38rem]/marketplace:w-full @max-[38rem]/marketplace:ps-11">
        {config === undefined ? null : (
          <MarketplaceBotAccess
            serverName={name}
            config={config}
            bots={bots}
            canChange={canEdit && canReadBots}
            pending={savingAccess}
            onChange={(allowedBots) => void changeBots(allowedBots)}
          />
        )}
        {!canManage ? null : offersSignIn ? (
          <Button
            size="sm-touch"
            variant="outline"
            aria-label={gt`Sign in to ${{ server: name }}`}
            onClick={() => onSignIn(name)}
          >
            <T>Sign in</T>
          </Button>
        ) : server.signIn === "unreachable" && server.unavailable === undefined ? (
          <Button
            size="sm-touch"
            variant="outline"
            disabled={checking}
            aria-busy={checking}
            aria-label={gt`Check ${{ server: name }} again`}
            onClick={onRecheck}
          >
            {checking ? <T>Checking…</T> : <T>Check again</T>}
          </Button>
        ) : null}
      </div>
      {canManage ? (
        <div className="flex shrink-0 items-center gap-1.5">
          {disabledReason === undefined || enableSwitch === null ? (
            enableSwitch
          ) : (
            <SharedTooltipTrigger
              render={
                <span
                  tabIndex={0}
                  role="group"
                  aria-disabled="true"
                  aria-label={disabledReason}
                  className="flex rounded-full outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
              label={disabledReason}
            >
              <span inert className="flex">
                {enableSwitch}
              </span>
            </SharedTooltipTrigger>
          )}
          <Menu {...rowMenu.menu}>
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  disabled={!hasMenu}
                  aria-label={gt`More actions for ${{ server: name }}`}
                />
              }
            >
              {signingOut ? <Spinner size="sm" /> : <EllipsisIcon aria-hidden />}
            </MenuTrigger>
            <MenuPopup {...rowMenu.popup}>
              <MenuItem
                disabled={!canEdit}
                onClick={() => {
                  if (config !== undefined) onEdit(name, config);
                }}
              >
                <PencilIcon aria-hidden />
                <T>Edit</T>
              </MenuItem>
              <MenuItem disabled={checking} onClick={onRecheck}>
                <RefreshCwIcon aria-hidden />
                <T>Check again</T>
              </MenuItem>
              {server.signIn === "signed-in" ? (
                <MenuItem disabled={signingOut} onClick={() => void leave()}>
                  <LogOutIcon aria-hidden />
                  <T>Sign out</T>
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem
                variant="destructive"
                disabled={!canEdit}
                onClick={() => setRemoving("confirm")}
              >
                <Trash2Icon aria-hidden />
                <T>Remove</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && removing !== "busy") setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Remove ${{ server: name }}?`}</AlertDialogTitle>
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
    </li>
  );
}
