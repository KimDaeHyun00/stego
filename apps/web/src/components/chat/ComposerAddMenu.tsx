import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, RuntimeMode } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, part, plural, useGT, useMessages } from "gt-react";
import {
  FolderIcon,
  PaperclipIcon,
  PlugIcon,
  PlusIcon,
  SquareSlashIcon,
  WrenchIcon,
} from "lucide-react";
import { use, useEffect, useRef, type ReactNode } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { shortcutLabelForCommand } from "../../keybindings";
import { registerCommands } from "../../shortcuts/dispatcher";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useMcpServerStatus } from "../marketplace/useMcpServerStatus";
import { McpServerIcon } from "../McpServerIcon";
import { IntentCheckSubmenu } from "../intentCheck/IntentCheckMenu";
import type { ConversationIntentCheck } from "../intentCheck/useIntentCheck";
import { configOf } from "../settings/toolsSettings.logic";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { WorkRulesMenuItem, type WorkRulesPlace } from "../workRules/WorkRulesMenuItem";
import { HiddenThreadContext } from "./backgroundThread";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";
import { composerFloatingLayerProps, useComposerMenuProps } from "./composerEventScope";
import { resolveRuntimeModeOption } from "./runtimeModeConfig";
import { useComposerMenuState } from "./useComposerMenuState";

interface ComposerPermissions {
  readonly mode: RuntimeMode;
  readonly options: ReadonlyArray<RuntimeModeOption>;
  readonly onChange: (mode: RuntimeMode) => void;
  /** What the mode covers here. */
  readonly note?: ReactNode;
}

/**
 * The composer's "+": what a message can take, and how far the agent may act on it. A row is
 * there only while its action is. Adapted from Threadlines' ComposerAddMenu (MIT).
 */
export function ComposerAddMenu({
  environmentId,
  disabled = false,
  onAttachFiles,
  onAddFolder,
  onSlashCommands,
  permissions,
  intentCheck = null,
  workRulesPlace,
  focusEditor,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled?: boolean;
  readonly onAttachFiles?: (() => void) | undefined;
  readonly onAddFolder?: (() => void) | undefined;
  readonly onSlashCommands?: (() => void) | undefined;
  readonly permissions?: ComposerPermissions | undefined;
  readonly intentCheck?: ConversationIntentCheck | null;
  /** Where the message goes, which decides the rules it carries. */
  readonly workRulesPlace?: WorkRulesPlace | undefined;
  /** For a composer that no thread's handle reaches: where the caret goes once the menu closes. */
  readonly focusEditor?: (() => void) | undefined;
}) {
  const gt = useGT();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const composerMenuProps = useComposerMenuProps(focusEditor);
  const [open, setOpen] = useComposerMenuState(use(HiddenThreadContext) || disabled);
  // Usage has the same default key, and a saved Usage rule outranks a default added later. In the
  // message the key adds files, so that one rule does not count here.
  const attachRules = useAtomValue(primaryServerKeybindingsAtom).filter(
    (rule) => rule.command !== "usage.open",
  );
  const attachShortcutLabel = shortcutLabelForCommand(attachRules, "composer.attach", {
    context: { composerFocus: true },
  });
  const ownsShortcut = useStableCallback(
    ({ target }: KeyboardEvent) =>
      open ||
      (target instanceof Element &&
        target.getAttribute("data-testid") === "composer-editor" &&
        triggerRef.current?.form?.contains(target) === true),
  );
  const attachFromKeyboard = useStableCallback((event: KeyboardEvent) => {
    if (disabled || onAttachFiles === undefined) return false;
    event.preventDefault();
    setOpen(false);
    // A held key repeats; one file window is enough.
    if (!event.repeat) onAttachFiles();
    return true;
  });
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- registers the capture-phase attach shortcut with the command registry while the composer is mounted
  useEffect(
    () =>
      registerCommands(
        { "composer.attach": attachFromKeyboard },
        {
          capture: true,
          when: ownsShortcut,
          context: () => ({ composerFocus: true }),
          keybindings: () => attachRules,
        },
      ),
    [attachFromKeyboard, attachRules, ownsShortcut],
  );

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button
                ref={triggerRef}
                type="button"
                variant="ghost"
                size="icon-sm-pill"
                disabled={disabled}
                aria-label={gt`Add to message`}
              />
            }
          />
        }
        label={<T>Add to message</T>}
      >
        <PlusIcon aria-hidden />
      </SharedTooltipTrigger>
      <MenuPopup side="top" align="start" className="min-w-60" {...composerMenuProps}>
        {onAttachFiles ? (
          <MenuItem onClick={onAttachFiles}>
            <PaperclipIcon aria-hidden />
            <T>Add files or photos</T>
            {attachShortcutLabel ? <MenuShortcut>{attachShortcutLabel}</MenuShortcut> : null}
          </MenuItem>
        ) : null}
        {onAddFolder ? (
          <MenuItem onClick={onAddFolder}>
            <FolderIcon aria-hidden />
            <T>Add folder</T>
          </MenuItem>
        ) : null}
        {onSlashCommands ? (
          <MenuItem onClick={onSlashCommands}>
            <SquareSlashIcon aria-hidden />
            <T>Slash commands</T>
          </MenuItem>
        ) : null}
        {/* The marketplace these rows open shows this machine's plugins only. */}
        {environmentId === primaryEnvironmentId ? (
          <PluginsMenu environmentId={environmentId} />
        ) : null}
        {permissions ? <PermissionModeMenu {...permissions} /> : null}
        {intentCheck ? <IntentCheckSubmenu {...intentCheck} /> : null}
        {workRulesPlace ? (
          <WorkRulesMenuItem environmentId={environmentId} {...workRulesPlace} />
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** Mounted only while the menu is open: asking makes the server check every plugin's sign-in. */
function PluginsMenu({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const statusOf = useMcpServerStatus();
  const configs =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.mcpServers ?? {};
  const query = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: {} }),
    useMessages(),
  );
  const plugins = (query.data?.servers ?? []).map((server) => {
    const config = configOf(configs, server.name);
    return { server, config, status: statusOf(server, config) };
  });
  const attention = plugins.filter(
    ({ status }) => status.tone === "warning" || status.tone === "error",
  ).length;
  const openMarketplace = (tab: "installed" | undefined) =>
    void navigate({ to: "/marketplace", search: { tab, item: undefined } });
  return (
    <MenuSub>
      <MenuSubTrigger>
        <PlugIcon aria-hidden />
        <span className="flex-1">
          <T>Plugins</T>
        </span>
        {attention > 0 ? (
          <MenuItemDetail>
            {gt`${plural(
              { count: attention },
              {
                one: part`${{ count: attention }} needs attention`,
                other: part`${{ count: attention }} need attention`,
              },
            )}`}
          </MenuItemDetail>
        ) : null}
      </MenuSubTrigger>
      <MenuSubPopup className="w-72" {...composerFloatingLayerProps}>
        {query.data === null ? (
          <MenuItem disabled>
            {query.error === null ? (
              <>
                <Spinner size="sm" tone="muted" />
                <T>Checking your plugins…</T>
              </>
            ) : (
              <T>Couldn't check your plugins</T>
            )}
          </MenuItem>
        ) : null}
        {plugins.map(({ server, config, status }) => (
          <MenuItem key={server.name} onClick={() => openMarketplace("installed")}>
            <McpServerIcon icon={server.icon} command={config?.transport.type === "stdio"} />
            <span className="min-w-0 flex-1 truncate">{server.name}</span>
            <MenuItemDetail>{status.label}</MenuItemDetail>
          </MenuItem>
        ))}
        {query.data === null || plugins.length > 0 ? <MenuSeparator /> : null}
        <MenuItem onClick={() => openMarketplace("installed")}>
          <WrenchIcon aria-hidden />
          <T>Manage plugins</T>
        </MenuItem>
        <MenuItem onClick={() => openMarketplace(undefined)}>
          <PlusIcon aria-hidden />
          <T>Browse plugins</T>
        </MenuItem>
      </MenuSubPopup>
    </MenuSub>
  );
}

function PermissionModeMenu({ mode, options, onChange, note }: ComposerPermissions) {
  const { icon: Icon, label } = resolveRuntimeModeOption(mode, useMessages());
  return (
    <MenuSub>
      <MenuSubTrigger>
        <Icon aria-hidden />
        <span className="flex-1">
          <T>Permission mode</T>
        </span>
        <MenuItemDetail>{label}</MenuItemDetail>
      </MenuSubTrigger>
      <MenuSubPopup {...composerFloatingLayerProps}>
        <ComposerPermissionsSection
          runtimeMode={mode}
          runtimeModeOptions={options}
          onRuntimeModeChange={onChange}
        />
        {note ? (
          <p className="w-72 px-2 pb-1.5 text-muted-foreground text-xs leading-4">{note}</p>
        ) : null}
      </MenuSubPopup>
    </MenuSub>
  );
}
