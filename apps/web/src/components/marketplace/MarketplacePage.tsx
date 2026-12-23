import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type McpGatewayServer,
} from "@stego-dev/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, SearchIcon, StoreIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { AppRouteModal, AppRouteModalClose } from "~/components/AppRouteModal";
import { useMcpSignInDialog } from "~/components/chat/McpSignInDialog";
import { useMcpServerDialog } from "~/components/settings/McpServerDialog";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbBack,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "~/components/WorkspaceBreadcrumb";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { ScrollArea } from "~/components/ui/scroll-area";
import { MarketplaceAgents, searchMarketplaceAgents } from "./MarketplaceAgents";
import {
  findMarketplaceApp,
  MarketplaceAppDetail,
  MarketplaceApps,
  useMarketplaceAppsSearch,
  type MarketplaceToolControls,
} from "./MarketplaceBrowse";
import { MarketplaceCategoryNav } from "./MarketplaceCategoryNav";
import { MarketplaceInstalled } from "./MarketplaceInstalled";
import { MarketplaceEmpty } from "./MarketplacePrimitives";
import { MarketplaceSkillDetail, MarketplaceSkills } from "./MarketplaceSkills";
import {
  MARKETPLACE_CATEGORIES,
  MARKETPLACE_CATEGORY_LABELS,
  collectMarketplaceSkillEntries,
  groupMarketplaceSkills,
  marketplaceConnectorOffersSignIn,
  type MarketplaceCategory,
} from "./marketplaceData";
import { useMarketplaceAddress, type MarketplaceAddress } from "./useMarketplaceAddress";
import { useMarketplaceSkills } from "./useMarketplaceSkills";
import { useMcpServerSearch } from "./useMcpServerStatus";

/** A window over the page it was opened from, which is still there when it closes. */
export function MarketplacePage() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const address = useMarketplaceAddress();
  const [query, setQuery] = useState("");
  const label = environments.find(
    (environment) => environment.environmentId === primaryEnvironmentId,
  )?.label;

  return (
    <AppRouteModal
      label={gt`Marketplace`}
      size="medium"
      // One step at a time: out of the open entry, then out of the search, then out of the window.
      onEscape={() => {
        if (address.item !== undefined) address.closeItem();
        else if (query !== "") setQuery("");
        else return false;
        return true;
      }}
    >
      {primaryEnvironmentId === null ? (
        <>
          <MarketplaceHeader />
          <MarketplaceEmpty
            icon={<StoreIcon aria-hidden />}
            title={<T>Connect an environment first</T>}
            description={
              <T>
                The marketplace reads agents, skills, and MCP servers from a connected environment.
              </T>
            }
            action={
              <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
                <T>Open connections</T>
              </Button>
            }
          />
        </>
      ) : (
        <MarketplaceEnvironment
          key={primaryEnvironmentId}
          environmentId={primaryEnvironmentId}
          environmentLabel={label ?? "Stego"}
          namesEnvironment={environments.length > 1}
          address={address}
          query={query}
          onQueryChange={setQuery}
        />
      )}
    </AppRouteModal>
  );
}

/** The top of the window: where you are, the way back from an open entry, and the way out. */
function MarketplaceHeader({
  about,
  opened,
  onBack,
  action,
}: {
  readonly about?: string | undefined;
  /** The name of the entry that is open. */
  readonly opened?: string | undefined;
  readonly onBack?: () => void;
  readonly action?: ReactNode;
}) {
  const gt = useGT();
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
      <WorkspaceBreadcrumb ariaLabel={gt`Marketplace breadcrumb`}>
        {opened === undefined ? (
          <WorkspaceBreadcrumbItem current>
            <T>Marketplace</T>
          </WorkspaceBreadcrumbItem>
        ) : (
          <>
            <WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbBack onClick={onBack}>
                <T>Marketplace</T>
              </WorkspaceBreadcrumbBack>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <span className="truncate">{opened}</span>
            </WorkspaceBreadcrumbItem>
          </>
        )}
      </WorkspaceBreadcrumb>
      {about === undefined || opened !== undefined ? null : (
        <p className="min-w-0 truncate text-xs text-muted-foreground max-sm:hidden">{about}</p>
      )}
      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        {action}
        <AppRouteModalClose />
      </div>
    </header>
  );
}

/** Nothing in this list matches, and which of the others do. */
function MarketplaceNoMatches({
  query,
  elsewhere,
  onShow,
}: {
  readonly query: string;
  readonly elsewhere: ReadonlyArray<{
    readonly category: MarketplaceCategory;
    readonly count: number;
  }>;
  readonly onShow: (category: MarketplaceCategory) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <MarketplaceEmpty
      icon={<SearchIcon aria-hidden />}
      title={gt`No results for "${{ query: query.trim() }}"`}
      description={
        elsewhere.length === 0 ? (
          <T>Try another name or a shorter word.</T>
        ) : (
          <T>There are results in another list.</T>
        )
      }
      action={
        elsewhere.length === 0 ? undefined : (
          <div className="flex flex-wrap justify-center gap-2">
            {elsewhere.map(({ category, count }) => (
              <Button key={category} size="sm" variant="outline" onClick={() => onShow(category)}>
                {m(MARKETPLACE_CATEGORY_LABELS[category])}
                <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
              </Button>
            ))}
          </div>
        )
      }
    />
  );
}

type GuidedConnectorSignInRequest = {
  readonly attempt: number;
  readonly name: string;
  readonly armed: boolean;
};

function takeFocus(element: HTMLElement | null) {
  element?.focus({ preventScroll: true });
}

function MarketplaceEnvironment({
  environmentId,
  environmentLabel,
  namesEnvironment,
  address,
  query,
  onQueryChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** Says which environment this is about, as there are others. */
  readonly namesEnvironment: boolean;
  readonly address: MarketplaceAddress;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const idPrefix = useId();
  const { category, item, showList } = address;
  const [{ shown, from }, setShown] = useState<{
    readonly shown: MarketplaceCategory;
    /** Which way the list came in; null for the first one, which is just there. */
    readonly from: "back" | "forward" | null;
  }>({ shown: category, from: null });
  if (shown !== category) {
    const back = MARKETPLACE_CATEGORIES.indexOf(category) < MARKETPLACE_CATEGORIES.indexOf(shown);
    setShown({ shown: category, from: back ? "back" : "forward" });
  }
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const providersValue = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const providers = providersValue ?? null;
  const serversQuery = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: {} }),
    m,
  );
  const configs = settings?.mcpServers ?? {};
  const serverNames = new Set(Object.keys(configs));
  const [guidedSignIn, setGuidedSignIn] = useState<GuidedConnectorSignInRequest | null>(null);
  const guidedSignInAttempt = useRef(0);
  const disarmGuidedSignIn = (attempt: number) => {
    setGuidedSignIn((current) =>
      current?.attempt === attempt ? { ...current, armed: false } : current,
    );
  };
  const signIn = (name: string) =>
    setGuidedSignIn({ attempt: ++guidedSignInAttempt.current, name, armed: true });
  const serverDialog = useMcpServerDialog({
    environmentId,
    names: serverNames,
    onAdded: () => showList("installed"),
  });
  const guidedServerDialog = useMcpServerDialog({
    environmentId,
    names: serverNames,
    onAdded: (name, config) => {
      showList("installed");
      if (config.transport.type === "http") signIn(name);
    },
  });
  const canManageMcp = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canEditMcp = canManageMcp && canWriteSettings && settings !== null;
  const editDisabledReason = !canManageMcp
    ? undefined
    : !canWriteSettings
      ? gt`This connection lacks permission to change settings on the selected environment.`
      : settings === null
        ? gt`Settings are still loading.`
        : undefined;
  const { guides, apps } = useMarketplaceAppsSearch(query);
  const searchServers = useMcpServerSearch();
  const servers = serversQuery.data?.servers ?? null;
  const controls: MarketplaceToolControls = {
    configs,
    servers,
    canAddMcpServer: canEditMcp,
    canSignIn: canManageMcp,
    onAddOfficialConnector: guidedServerDialog.addPreset,
    onEditMcpServer: serverDialog.edit,
    onSignIn: signIn,
  };
  const skillsReport = useMarketplaceSkills({
    environmentId,
    providers,
    wanted: category === "skills",
  });
  const skillGroups = (text: string) =>
    groupMarketplaceSkills(collectMarketplaceSkillEntries(skillsReport.providers ?? [], text));
  const foundSkills = skillGroups(query);
  const counts: Record<MarketplaceCategory, number | null> = {
    apps: guides.length + apps.length,
    agents: providers === null ? null : searchMarketplaceAgents(providers, query, m).length,
    skills:
      providers === null || skillsReport.reading
        ? null
        : foundSkills.reduce((total, group) => total + group.skills.length, 0),
    installed: servers === null ? null : searchServers(servers, configs, query).length,
  };
  const searching = query.trim() !== "";

  const openedApp = category === "apps" ? findMarketplaceApp(item) : undefined;
  const openedSkill =
    category === "skills" && item !== undefined
      ? skillGroups("")
          .flatMap((group) => group.skills)
          .find((skill) => skill.key === item)
      : undefined;
  const opened = openedApp?.name ?? openedSkill?.name;
  const covered = opened !== undefined;
  const openedFrom = useRef<HTMLElement | null>(null);
  const openItem = (id: string) => {
    openedFrom.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    address.openItem(id);
  };
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- moves DOM focus back to the row once its list can take it again
  useEffect(() => {
    if (covered) return;
    takeFocus(openedFrom.current);
    openedFrom.current = null;
  }, [covered]);

  return (
    <>
      <MarketplaceHeader
        about={namesEnvironment ? environmentLabel : undefined}
        opened={opened}
        onBack={address.closeItem}
        action={
          covered ? undefined : (
            <Button
              size="compact"
              variant="outline"
              disabled={!canEditMcp}
              onClick={serverDialog.add}
            >
              <PlusIcon aria-hidden />
              <T>Custom MCP</T>
            </Button>
          )
        }
      />
      <div
        {...workspaceAreaProps("marketplace", 1)}
        className="@container/marketplace relative flex min-h-0 flex-1 flex-col overflow-hidden outline-hidden"
      >
        {/* The list stays under an open entry, scrolled to where it was. It can be seen, and take
            focus, as soon as it is back. */}
        <div
          inert={covered}
          data-covered={covered ? "" : undefined}
          className="flex min-h-0 flex-1 flex-col transition-[opacity,translate] duration-300 ease-drawer data-covered:invisible data-covered:-translate-x-5 data-covered:opacity-0 data-covered:transition-[opacity,translate,visibility] data-covered:duration-150 motion-reduce:transition-none"
        >
          <div className="flex shrink-0 flex-col gap-3 px-5 pt-4 pb-3 @min-[48rem]/marketplace:flex-row @min-[48rem]/marketplace:items-center @min-[48rem]/marketplace:justify-between">
            <MarketplaceCategoryNav
              ariaLabel={gt`Marketplace categories`}
              idPrefix={idPrefix}
              category={category}
              counts={counts}
              countingSkills={skillsReport.reading}
              onChange={showList}
            />
            <InputGroup className="min-w-0 @min-[48rem]/marketplace:w-72">
              <InputGroupAddon>
                <SearchIcon aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                value={query}
                aria-label={gt`Search the marketplace`}
                placeholder={gt`Search marketplace`}
                onChange={(event) => onQueryChange(event.target.value)}
              />
            </InputGroup>
          </div>
          <ScrollArea key={category} scrollFade observeContent className="min-h-0 flex-1">
            <div
              id={`${idPrefix}-${category}-panel`}
              role="tabpanel"
              aria-labelledby={`${idPrefix}-${category}-tab`}
              data-from={from}
              className="min-w-0 px-5 pt-3 pb-10 transition-[opacity,translate] duration-350 ease-drawer data-[from]:starting:opacity-0 data-[from=back]:starting:-translate-x-5 data-[from=forward]:starting:translate-x-5 motion-reduce:transition-none"
            >
              {searching && counts[category] === 0 ? (
                <MarketplaceNoMatches
                  query={query}
                  elsewhere={MARKETPLACE_CATEGORIES.map((value) => ({
                    category: value,
                    count: counts[value] ?? 0,
                  })).filter(({ count }) => count > 0)}
                  onShow={showList}
                />
              ) : category === "apps" ? (
                <MarketplaceApps
                  environmentId={environmentId}
                  query={query}
                  controls={controls}
                  onOpen={openItem}
                  onShowInstalled={() => showList("installed")}
                />
              ) : category === "agents" ? (
                <MarketplaceAgents
                  environmentId={environmentId}
                  environmentLabel={environmentLabel}
                  query={query}
                  providers={providers}
                />
              ) : category === "skills" ? (
                <MarketplaceSkills groups={foundSkills} report={skillsReport} onOpen={openItem} />
              ) : (
                <MarketplaceInstalled
                  environmentId={environmentId}
                  query={query}
                  serversQuery={serversQuery}
                  configs={configs}
                  canManage={canManageMcp}
                  canEdit={canEditMcp}
                  editDisabledReason={editDisabledReason}
                  onAdd={serverDialog.add}
                  onEdit={serverDialog.edit}
                  onSignIn={signIn}
                  onBrowse={() => showList("apps")}
                />
              )}
            </div>
          </ScrollArea>
        </div>
        {covered ? (
          <div
            key={item}
            ref={takeFocus}
            role="group"
            aria-label={opened}
            tabIndex={-1}
            className="absolute inset-0 outline-hidden transition-[opacity,translate] duration-300 ease-drawer starting:translate-x-5 starting:opacity-0 motion-reduce:transition-none"
          >
            <ScrollArea scrollFade observeContent>
              {openedApp !== undefined ? (
                <MarketplaceAppDetail
                  entry={openedApp}
                  environmentId={environmentId}
                  controls={controls}
                />
              ) : openedSkill !== undefined ? (
                <MarketplaceSkillDetail skill={openedSkill} environmentId={environmentId} />
              ) : null}
            </ScrollArea>
          </div>
        ) : null}
      </div>
      {serverDialog.dialog}
      {guidedServerDialog.dialog}
      {guidedSignIn === null ? null : (
        <GuidedConnectorSignIn
          key={guidedSignIn.attempt}
          attempt={guidedSignIn.attempt}
          environmentId={environmentId}
          serverName={guidedSignIn.name}
          server={servers?.find((server) => server.name === guidedSignIn.name)}
          armed={guidedSignIn.armed}
          canManage={canManageMcp}
          onDisarmed={disarmGuidedSignIn}
        />
      )}
    </>
  );
}

function GuidedConnectorSignIn({
  attempt,
  environmentId,
  serverName,
  server,
  armed,
  canManage,
  onDisarmed,
}: {
  readonly attempt: number;
  readonly environmentId: EnvironmentId;
  readonly serverName: string;
  readonly server: McpGatewayServer | undefined;
  readonly armed: boolean;
  readonly canManage: boolean;
  readonly onDisarmed: (attempt: number) => void;
}) {
  const m = useMessages();
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, { reportFailure: false });
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    reportFailure: false,
  });
  const { begin, dialog } = useMcpSignInDialog({
    server: serverName,
    start: async () => {
      const result = await start({ environmentId, input: { server: serverName } });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      const result = await complete({
        environmentId,
        input: { server: serverName, callbackUrl },
      });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value };
    },
  });
  const handled = useRef(false);

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- starts the paste-back sign-in when the environment first reports the newly saved server's OAuth state
  useEffect(() => {
    if (!armed || handled.current || server === undefined) return;
    handled.current = true;
    onDisarmed(attempt);
    if (canManage && marketplaceConnectorOffersSignIn(server)) void begin();
  }, [armed, attempt, server, canManage, begin, onDisarmed]);

  return dialog;
}
