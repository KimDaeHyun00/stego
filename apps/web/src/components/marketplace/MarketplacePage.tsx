import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type McpGatewayServer,
} from "@stego-dev/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, SearchIcon, StoreIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useMcpSignInDialog } from "~/components/chat/McpSignInDialog";
import { MCP_APPS } from "~/components/mcp/mcpApps";
import { useMcpServerDialog } from "~/components/settings/McpServerDialog";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { MarketplaceAgents, MarketplaceApps, MarketplaceSkills } from "./MarketplaceBrowse";
import { MarketplaceCategoryNav } from "./MarketplaceCategoryNav";
import { MarketplaceInstalled } from "./MarketplaceInstalled";
import { MarketplaceEmpty } from "./MarketplacePrimitives";
import {
  OFFICIAL_MCP_GUIDES,
  collectMarketplaceSkillEntries,
  marketplaceConnectorOffersSignIn,
  type MarketplaceCategory,
} from "./marketplaceData";

export function MarketplacePage() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(primaryEnvironmentId);

  if (primaryEnvironmentId === null) {
    return <MarketplaceNoEnvironment />;
  }

  return (
    <MarketplaceEnvironmentPage
      key={primaryEnvironmentId}
      environmentId={primaryEnvironmentId}
      environmentLabel={environment?.label ?? "Stego"}
    />
  );
}

function MarketplaceNoEnvironment() {
  return (
    <WorkspacePageContainer width="expanded" className="@container/marketplace">
      <MarketplaceEmpty
        icon={<StoreIcon aria-hidden />}
        title={<T>Connect an environment first</T>}
        description={
          <T>The marketplace reads agents, skills, and MCP servers from a connected environment.</T>
        }
        action={
          <Button size="sm" render={<Link to="/settings/connections" />}>
            <T>Open connections</T>
          </Button>
        }
      />
    </WorkspacePageContainer>
  );
}

type GuidedConnectorSignInRequest = {
  readonly attempt: number;
  readonly name: string;
  readonly armed: boolean;
};

function MarketplaceEnvironmentPage({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [category, setCategory] = useState<MarketplaceCategory>("apps");
  const [query, setQuery] = useState("");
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
  const serverDialog = useMcpServerDialog({
    environmentId,
    names: serverNames,
    onAdded: () => setCategory("installed"),
  });
  const guidedServerDialog = useMcpServerDialog({
    environmentId,
    names: serverNames,
    onAdded: (name, config) => {
      setCategory("installed");
      if (config.transport.type === "http") {
        setGuidedSignIn({ attempt: ++guidedSignInAttempt.current, name, armed: true });
      }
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
  const allSkillEntries = providers === null ? null : collectMarketplaceSkillEntries(providers, "");
  const counts: Record<MarketplaceCategory, number | null> = {
    apps: 1 + OFFICIAL_MCP_GUIDES.length + MCP_APPS.filter((app) => !app.hidden).length,
    agents: providers?.length ?? null,
    skills: allSkillEntries?.length ?? null,
    installed: serversQuery.data?.servers.length ?? null,
  };

  return (
    <WorkspacePageContainer width="expanded" className="@container/marketplace">
      <header className="flex flex-col gap-4 @min-[48rem]/marketplace:flex-row @min-[48rem]/marketplace:items-end @min-[48rem]/marketplace:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg border border-border/70 bg-card text-muted-foreground shadow-xs/5">
              <StoreIcon aria-hidden className="size-4" />
            </span>
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              <T>Marketplace</T>
            </h1>
          </div>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {gt`Connections, agents, and skills for ${{ environment: environmentLabel }}.`}
          </p>
        </div>
        <div className="flex min-w-0 flex-col gap-2 @min-[40rem]/marketplace:flex-row @min-[40rem]/marketplace:items-center">
          <InputGroup className="min-w-0 @min-[40rem]/marketplace:w-72">
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              aria-label={gt`Search the marketplace`}
              placeholder={gt`Search marketplace`}
              onChange={(event) => setQuery(event.target.value)}
            />
          </InputGroup>
          <Button
            size="sm-touch"
            className="w-full @min-[40rem]/marketplace:w-auto"
            disabled={!canEditMcp}
            onClick={serverDialog.add}
          >
            <PlusIcon aria-hidden />
            <T>Custom MCP</T>
          </Button>
        </div>
      </header>

      <div className="flex min-w-0 flex-col gap-5 @min-[48rem]/marketplace:flex-row @min-[48rem]/marketplace:gap-6">
        <MarketplaceCategoryNav
          ariaLabel={gt`Marketplace categories`}
          category={category}
          counts={counts}
          onChange={setCategory}
        />

        <div className="min-w-0 flex-1 @min-[48rem]/marketplace:border-l @min-[48rem]/marketplace:border-border/60 @min-[48rem]/marketplace:pl-6">
          {category === "apps" ? (
            <MarketplaceApps
              environmentId={environmentId}
              query={query}
              configs={configs}
              servers={serversQuery.data?.servers ?? null}
              canAddMcpServer={canEditMcp}
              onAddMcpServer={serverDialog.add}
              onAddOfficialConnector={guidedServerDialog.addPreset}
              onEditMcpServer={serverDialog.edit}
            />
          ) : category === "agents" ? (
            <MarketplaceAgents
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              query={query}
              providers={providers}
            />
          ) : category === "skills" ? (
            <MarketplaceSkills environmentId={environmentId} query={query} providers={providers} />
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
            />
          )}
        </div>
      </div>
      {serverDialog.dialog}
      {guidedServerDialog.dialog}
      {guidedSignIn === null ? null : (
        <GuidedConnectorSignIn
          key={guidedSignIn.attempt}
          attempt={guidedSignIn.attempt}
          environmentId={environmentId}
          serverName={guidedSignIn.name}
          server={serversQuery.data?.servers.find((server) => server.name === guidedSignIn.name)}
          armed={guidedSignIn.armed}
          canManage={canManageMcp}
          onDisarmed={disarmGuidedSignIn}
        />
      )}
    </WorkspacePageContainer>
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
