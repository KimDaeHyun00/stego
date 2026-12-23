import { T, Var, msg, part, plural, useGT, useMessages } from "gt-react";
import { DownloadIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useListMotion } from "../../hooks/useListMotion";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import {
  importsIntoDefault,
  ProviderAccountRow,
  useAccountName,
  useAccountWords,
} from "./ProviderAccountRow";
import {
  accountStanding,
  ANTIGRAVITY_DRIVER_KIND,
  CLAUDE_DRIVER_KIND,
  CODEX_DRIVER_KIND,
  filterAccountCards,
  type AccountProviderDriver,
  type DriverAccountSectionView,
  type ProviderAccountCardModel,
} from "./ProviderAccountsPanel.logic";
import { SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Fewer accounts than this are quicker to look through than to search. */
const SEARCH_FROM = 6;

export function driverHeadingLabel(driver: AccountProviderDriver): string {
  if (driver === CLAUDE_DRIVER_KIND) return "Claude";
  if (driver === CODEX_DRIVER_KIND) return "Codex";
  return "Antigravity";
}

function driverSectionAnchorId(driver: AccountProviderDriver) {
  if (driver === CLAUDE_DRIVER_KIND) return "accounts-claude" as const;
  if (driver === CODEX_DRIVER_KIND) return "accounts-codex" as const;
  return "accounts-antigravity" as const;
}

function AccountSearch({
  driverName,
  query,
  onQueryChange,
}: {
  readonly driverName: string;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
}) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="glass-field flex h-8 w-full items-center gap-2 rounded-lg ps-3 pe-1.5 glass-field-focus">
      <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.preventDefault();
            event.stopPropagation();
            onQueryChange("");
          }
        }}
        placeholder={gt`Search accounts…`}
        aria-label={gt`Search ${{ provider: driverName }} accounts`}
        className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      {query ? (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Clear search`}
          onClick={() => {
            onQueryChange("");
            inputRef.current?.focus();
          }}
        >
          <XIcon />
        </Button>
      ) : null}
    </div>
  );
}

/** The last row of the list: another login for the same provider. */
function AddAccountRow({
  driver,
  canImport,
  busy,
  onAdd,
  onAddChatGpt,
  onImport,
}: {
  readonly driver: AccountProviderDriver;
  readonly canImport: boolean;
  readonly busy: boolean;
  readonly onAdd: () => void;
  readonly onAddChatGpt: () => void;
  readonly onImport: () => void;
}) {
  return (
    <li className="flex min-h-10 flex-wrap items-center gap-1 px-1.5 py-1.5 sm:px-2.5">
      {driver === CODEX_DRIVER_KIND ? (
        <>
          <Button size="xs" variant="ghost-muted" disabled={busy} onClick={onAddChatGpt}>
            <PlusIcon />
            <T>Add ChatGPT account</T>
          </Button>
          <Button size="xs" variant="ghost-muted" disabled={busy} onClick={onAdd}>
            <PlusIcon />
            <T>Add CLI account</T>
          </Button>
        </>
      ) : (
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={onAdd}>
          <PlusIcon />
          <T>Add account</T>
        </Button>
      )}
      {canImport ? (
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={onImport}>
          <DownloadIcon />
          <T>Import current agy login</T>
        </Button>
      ) : null}
    </li>
  );
}

/** Which account new chats of a provider use, or what it takes to have one. */
function useShelfSummary() {
  const gt = useGT();
  const accountName = useAccountName();
  const accountWords = useAccountWords();
  return (driverName: string, accounts: ReadonlyArray<ProviderAccountCardModel>): string => {
    const active = accounts.find((account) => account.isActive);
    if (active === undefined) {
      return accounts.some((account) => accountStanding(account) === "ready")
        ? gt`Choose the account that new ${{ provider: driverName }} chats use.`
        : gt`${{ status: accountWords(accounts[0]!).label }}.`;
    }
    const account = accountName(active);
    switch (accountStanding(active)) {
      case "signedOut":
        return gt`New ${{ provider: driverName }} chats use ${{ account }}, but it is not signed in.`;
      case "off":
        return gt`New ${{ provider: driverName }} chats use ${{ account }}, but it is turned off.`;
      case "missing":
        return gt`New ${{ provider: driverName }} chats use ${{ account }}, but ${{ provider: driverName }} is not installed.`;
      default:
        return gt`New ${{ provider: driverName }} chats use ${{ account }}.`;
    }
  };
}

/** The accounts of one provider, one to a row. */
export function ProviderAccountShelf({
  section,
  now,
  readOnly,
  canSelect,
  canManagePools,
  canQuickCreatePool,
  busy,
  checking,
  onSelect,
  onSignIn,
  onRename,
  onRemove,
  onAdd,
  onAddChatGpt,
  onImport,
  onCreatePool,
  onOpenPools,
}: {
  readonly section: DriverAccountSectionView;
  readonly now: number;
  readonly readOnly: boolean;
  /** Whether this session may change which account new chats use. */
  readonly canSelect: boolean;
  readonly canManagePools: boolean;
  readonly canQuickCreatePool: boolean;
  readonly busy: boolean;
  readonly checking: boolean;
  readonly onSelect: (account: ProviderAccountCardModel) => void;
  readonly onSignIn: (account: ProviderAccountCardModel) => void;
  readonly onRename: (account: ProviderAccountCardModel, name: string) => void;
  readonly onRemove: (account: ProviderAccountCardModel) => void;
  readonly onAdd: () => void;
  readonly onAddChatGpt: () => void;
  readonly onImport: () => void;
  readonly onCreatePool: () => void;
  readonly onOpenPools: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const [query, setQuery] = useState("");
  const accounts = [section.systemDefault, ...section.managedAccounts];
  const shown = filterAccountCards(accounts, query);
  const searching = query.trim().length > 0;
  const attachListMotion = useListMotion(shown.map((account) => account.instanceId).join("\n"));
  const driverName = driverHeadingLabel(section.driver);
  const summary = useShelfSummary()(driverName, accounts);

  return (
    <SettingsSection
      id={searchableSetting(driverSectionAnchorId(section.driver)).id}
      title={driverName}
      variant="plain"
      icon={
        <ProviderInstanceIcon
          driverKind={section.driver}
          displayName={driverName}
          iconClassName="size-4"
        />
      }
      description={
        <span key={summary} className="block motion-safe:animate-label-in">
          {summary}
        </span>
      }
      headerAction={
        !section.canOpenFailoverPool ? null : section.poolsForDriver.length > 0 ? (
          <Button size="xs" variant="outline" onClick={onOpenPools}>
            {m(
              msg`${plural(
                { count: section.pooledAccountCount },
                {
                  one: part`${{ count: section.pooledAccountCount }} account in pool`,
                  other: part`${{ count: section.pooledAccountCount }} accounts in pool`,
                },
              )}`,
            )}
          </Button>
        ) : canQuickCreatePool && !readOnly && canManagePools ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={onCreatePool}>
            <T>Create account pool</T>
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={onOpenPools}>
            {gt`Open account pools`}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-2">
        {accounts.length < SEARCH_FROM && !searching ? null : (
          <AccountSearch driverName={driverName} query={query} onQueryChange={setQuery} />
        )}
        {shown.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            <T>
              No accounts match “<Var>{query.trim()}</Var>”
            </T>
          </p>
        ) : (
          <ul
            ref={attachListMotion}
            className="relative flex flex-col divide-y divide-border/50 glass-panel rounded-xl"
          >
            {shown.map((account) => (
              <ProviderAccountRow
                key={account.instanceId}
                account={account}
                now={now}
                readOnly={readOnly}
                canSelect={canSelect}
                busy={busy}
                checking={checking}
                onSelect={() => onSelect(account)}
                onSignIn={() => onSignIn(account)}
                onRename={(name) => onRename(account, name)}
                onRemove={() => onRemove(account)}
                onImport={onImport}
              />
            ))}
            {readOnly || searching ? null : (
              <AddAccountRow
                key="add"
                driver={section.driver}
                canImport={
                  section.driver === ANTIGRAVITY_DRIVER_KIND &&
                  !importsIntoDefault(section.systemDefault)
                }
                busy={busy}
                onAdd={onAdd}
                onAddChatGpt={onAddChatGpt}
                onImport={onImport}
              />
            )}
          </ul>
        )}
      </div>
    </SettingsSection>
  );
}
