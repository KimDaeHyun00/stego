import { PROVIDER_DISPLAY_NAMES } from "@stego-dev/contracts";
import { formatResetsIn } from "@stego-dev/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  DownloadIcon,
  EllipsisIcon,
  KeyRoundIcon,
  PencilIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { useRowMenu } from "../../hooks/useRowMenu";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { AccountMeter, remainingTone } from "./AccountMeter";
import {
  accountStanding,
  ANTIGRAVITY_DRIVER_KIND,
  isAccountBlocked,
  type AccountUsageWindowSummary,
  type ProviderAccountCardModel,
} from "./ProviderAccountsPanel.logic";
import { RedactedSensitiveText } from "./RedactedSensitiveText";

/** Importing an existing agy login fills the usual login first, and only then adds an account. */
export function importsIntoDefault(account: ProviderAccountCardModel): boolean {
  return (
    account.driver === ANTIGRAVITY_DRIVER_KIND && account.isDefault && !account.isAuthenticated
  );
}

/** What an account is called wherever it is named: its own name, or that it is the usual login. */
export function useAccountName() {
  const gt = useGT();
  return (account: ProviderAccountCardModel) =>
    account.isDefault
      ? gt`System default`
      : (account.displayName ?? account.email ?? String(account.instanceId));
}

/** How an account stands, in a word or two, and what follows from it. */
export function useAccountWords() {
  const gt = useGT();
  return (account: ProviderAccountCardModel): { readonly label: string; readonly hint: string } => {
    switch (accountStanding(account)) {
      case "ready":
        return {
          label: gt`Signed in`,
          hint: gt`This provider reports no usage limits for this account.`,
        };
      case "signedOut":
        return {
          label: gt`Not signed in`,
          hint: gt`Sign in, and chats can use this account.`,
        };
      case "off":
        return { label: gt`Turned off`, hint: gt`Set it up, and chats can use this account.` };
      case "missing":
        return {
          label: gt`Not installed`,
          hint: gt`Chats can use this account once ${{ provider: PROVIDER_DISPLAY_NAMES[account.driver] ?? String(account.driver) }} is installed.`,
        };
      case "checking":
        return { label: gt`Checking…`, hint: gt`Looking up how this account is signed in.` };
      case "unsure":
        return {
          label: gt`Sign-in not confirmed`,
          hint: account.liveProvider?.message ?? gt`This account's sign-in could not be checked.`,
        };
    }
  };
}

function UsageMeter({
  window,
  now,
  checking,
}: {
  readonly window: AccountUsageWindowSummary;
  readonly now: number;
  readonly checking: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { remainingPercent } = window;
  const resets = formatResetsIn(window, now, m);
  const name =
    window.shortLabel === "5h"
      ? gt`5-hour limit`
      : window.shortLabel === "7d"
        ? gt`Weekly limit`
        : window.label;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
        <span className="truncate text-muted-foreground">{name}</span>
        <span
          key={remainingPercent}
          className="shrink-0 font-medium text-foreground tabular-nums motion-safe:animate-label-in"
        >
          {gt`${{ percent: remainingPercent }}% left`}
        </span>
      </div>
      <AccountMeter
        percent={remainingPercent}
        tone={remainingTone(remainingPercent)}
        checking={checking}
      />
      <span className="truncate text-2xs text-muted-foreground tabular-nums">{resets}</span>
    </div>
  );
}

/** The one thing an account that is not in use is there for. */
function AccountAction({
  account,
  canSelect,
  busy,
  onPress,
}: {
  readonly account: ProviderAccountCardModel;
  readonly canSelect: boolean;
  readonly busy: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const accountName = useAccountName();
  const standing = accountStanding(account);
  if (
    (account.isActive && !isAccountBlocked(standing)) ||
    standing === "checking" ||
    (standing === "ready" && !canSelect)
  ) {
    return null;
  }
  const name = accountName(account);
  const turnsOn = standing === "off" || standing === "missing";
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={busy}
      aria-label={
        standing === "ready"
          ? gt`Use ${{ account: name }}`
          : turnsOn
            ? gt`Set up ${{ account: name }}`
            : gt`Sign in to ${{ account: name }}`
      }
      aria-haspopup={standing === "ready" ? undefined : "dialog"}
      onClick={onPress}
    >
      {standing === "ready"
        ? gt({ context: "button, makes new chats use this account" })`Use`
        : turnsOn
          ? gt({ context: "button, turns a provider account on" })`Set up`
          : gt`Sign in`}
    </Button>
  );
}

function RenameField({
  initialName,
  busy,
  onSave,
  onCancel,
}: {
  readonly initialName: string;
  readonly busy: boolean;
  readonly onSave: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(initialName);
  return (
    <div className="relative flex min-w-0 items-center gap-1">
      <Input
        size="compact"
        autoFocus
        aria-label={gt`Account name`}
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            onSave(draft);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      />
      <Button
        size="icon-xs"
        variant="ghost-muted"
        disabled={busy}
        aria-label={gt`Save account name`}
        onClick={() => onSave(draft)}
      >
        <CheckIcon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        disabled={busy}
        aria-label={gt`Cancel rename`}
        onClick={onCancel}
      >
        <XIcon />
      </Button>
    </div>
  );
}

/** One login: whose it is, how much of its limits is left, and the button that puts it to use. */
export function ProviderAccountRow({
  account,
  now,
  readOnly,
  canSelect,
  busy,
  checking,
  onSelect,
  onSignIn,
  onRename,
  onRemove,
  onImport,
}: {
  readonly account: ProviderAccountCardModel;
  readonly now: number;
  readonly readOnly: boolean;
  /** Whether this session may change which account new chats use. */
  readonly canSelect: boolean;
  readonly busy: boolean;
  readonly checking: boolean;
  readonly onSelect: () => void;
  readonly onSignIn: () => void;
  readonly onRename: (name: string) => void;
  readonly onRemove: () => void;
  /** Takes over the login another Antigravity tool on this computer already has. */
  readonly onImport: () => void;
}) {
  const gt = useGT();
  const accountName = useAccountName();
  const [renaming, setRenaming] = useState(false);
  const rowMenu = useRowMenu();
  const name = accountName(account);
  const standing = accountStanding(account);
  const { label, hint } = useAccountWords()(account);
  const ready = standing === "ready";
  const inUse = account.isActive && !isAccountBlocked(standing);
  const editable = !account.isDefault && !readOnly;
  const canImport = !readOnly && importsIntoDefault(account);
  const [firstWindow] = account.usageWindows;
  // Accounts that share an address are told apart by the workspace, and one without by its id.
  const facts = [
    account.authTypeLabel,
    account.organizationLabel,
    !account.isDefault && account.displayName !== null && account.email === null
      ? String(account.instanceId)
      : null,
  ].filter((fact) => fact !== null);
  const saysStanding = !ready || (account.email === null && account.authTypeLabel === null);

  return (
    <li
      data-account-row={account.instanceId}
      aria-current={account.isActive || undefined}
      onContextMenu={renaming || busy ? undefined : rowMenu.onContextMenu}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2.5 px-3 py-3 @min-[40rem]/accounts:grid-cols-[minmax(0,1fr)_20rem_minmax(6rem,auto)] sm:px-4"
    >
      <div className="flex min-w-0 flex-col">
        {renaming ? (
          <span className="flex min-w-0 pb-1">
            <RenameField
              initialName={account.displayName ?? account.email ?? ""}
              busy={busy}
              onSave={(next) => {
                setRenaming(false);
                onRename(next);
              }}
              onCancel={() => setRenaming(false)}
            />
          </span>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="truncate text-sm leading-5 font-medium text-foreground">{name}</h3>
            {inUse ? (
              <span className="flex shrink-0 motion-safe:animate-label-in">
                <Badge size="sm" variant="secondary">
                  {gt({ context: "account that new chats use" })`In use`}
                </Badge>
              </span>
            ) : null}
          </div>
        )}
        {/* Each part brings its own dot; the one that starts the line slides out of view. */}
        <div className="-m-1 min-w-0 overflow-hidden p-1">
          <div className="-ms-3.5 flex min-w-0 text-xs leading-4.5 whitespace-nowrap text-muted-foreground *:relative *:ps-3.5 *:before:absolute *:before:start-1.25 *:before:content-['·']">
            {saysStanding ? (
              <span
                key={label}
                className={cn(
                  "shrink-0 motion-safe:animate-label-in",
                  account.isActive && standing === "signedOut" && "text-warning-foreground",
                )}
              >
                {label}
              </span>
            ) : null}
            {account.email === null ? null : (
              <span className="inline-flex min-w-0">
                <RedactedSensitiveText
                  value={account.email}
                  ariaLabel={gt`Toggle account email visibility`}
                  revealTooltip={gt`Click to reveal email`}
                  hideTooltip={gt`Click to hide email`}
                  className="max-w-full truncate"
                />
              </span>
            )}
            {facts.map((fact) => (
              <span key={fact} className="min-w-0 truncate">
                {fact}
              </span>
            ))}
          </div>
        </div>
        {account.poolNames.length === 0 ? null : (
          <p className="truncate text-xs leading-4.5 text-muted-foreground">
            {gt`Switches automatically in ${{ pool: account.poolNames.join(", ") }}`}
          </p>
        )}
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-x-5 @max-[40rem]/accounts:order-last @max-[40rem]/accounts:col-span-2">
        {firstWindow === undefined ? (
          <p className="col-span-2 line-clamp-2 text-xs leading-4.5 text-pretty text-muted-foreground">
            {hint}
          </p>
        ) : (
          account.usageWindows.map((window) => (
            <UsageMeter key={window.id} window={window} now={now} checking={checking} />
          ))
        )}
      </div>
      {renaming ? null : (
        <div className="flex items-center justify-end gap-1">
          {canImport ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={onImport}>
              <DownloadIcon />
              <T>Import current agy login</T>
            </Button>
          ) : (
            <AccountAction account={account} canSelect={canSelect} busy={busy} onPress={onSelect} />
          )}
          <Menu {...rowMenu.menu}>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={busy}
                  aria-label={gt`More for ${{ account: name }}`}
                />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup {...rowMenu.popup}>
              {editable ? (
                <MenuItem onClick={() => setRenaming(true)}>
                  <PencilIcon />
                  <T>Rename</T>
                </MenuItem>
              ) : null}
              <MenuItem onClick={onSignIn}>
                <KeyRoundIcon />
                {ready || standing === "checking" ? gt`Sign-in details` : gt`Sign in`}
              </MenuItem>
              {editable ? (
                <>
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={onRemove}>
                    <Trash2Icon />
                    <T>Remove</T>
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
      )}
    </li>
  );
}
