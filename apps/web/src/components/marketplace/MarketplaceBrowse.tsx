import type { EnvironmentId, McpGatewayServer, McpServerConfig } from "@stego-dev/contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { MCP_APPS, type McpApp } from "~/components/mcp/mcpApps";
import { openUseInAnotherApp } from "~/components/mcp/useInAnotherAppDialogStore";
import { configOf } from "~/components/settings/toolsSettings.logic";
import { Button } from "~/components/ui/button";
import {
  MarketplaceCopyField,
  MarketplaceDetail,
  MarketplaceDetailSection,
  MarketplaceDocumentationButton,
  MarketplacePermissions,
  MarketplaceSteps,
} from "./MarketplaceDetail";
import {
  MarketplaceGrid,
  MarketplaceItem,
  MarketplaceNotice,
  MarketplaceShelf,
  MarketplaceStatus,
  MarketplaceTile,
} from "./MarketplacePrimitives";
import {
  marketplaceConnectorOffersSignIn,
  marketplaceToolState,
  matchesMarketplaceQuery,
  OFFICIAL_MCP_GUIDES,
  searchMarketplaceGuides,
  type MarketplaceOfficialConnectorPreset,
  type MarketplaceOfficialGuide,
  type MarketplaceOfficialGuideId,
  type MarketplaceToolState,
} from "./marketplaceData";
import { openMarketplaceLink } from "./marketplaceLinks";
import googleDriveLogo from "./logos/google-drive.svg";
import notionLogo from "./logos/notion.svg";
import slackLogo from "./logos/slack.svg";

const GUIDE_LOGOS: Record<MarketplaceOfficialGuideId, string> = {
  notion: notionLogo,
  slack: slackLogo,
  "google-drive": googleDriveLogo,
};

function GuideLogo({ guide }: { readonly guide: MarketplaceOfficialGuide }) {
  return <img src={GUIDE_LOGOS[guide.id]} alt="" className="size-full" />;
}

function AppLogo({ app }: { readonly app: McpApp }) {
  return <img src={app.logo} alt="" className="size-full object-cover" />;
}

function useAppTagline(): (app: McpApp) => string {
  const gt = useGT();
  return (app) => {
    switch (app.handoff.kind) {
      case "open":
        return gt`Add Stego as a connector.`;
      case "copy-url":
        return gt`Paste Stego's URL into ${{ app: app.name }}.`;
      case "copy-message":
        return gt`Send Stego's MCP details to ${{ app: app.name }}.`;
      case "commands":
        return gt`Install Stego with terminal commands.`;
    }
  };
}

/** What the Apps list shows for a search. The page counts the same list for its tab. */
export function useMarketplaceAppsSearch(query: string) {
  const gt = useGT();
  const m = useMessages();
  const appTagline = useAppTagline();
  return {
    guides: searchMarketplaceGuides(query, m),
    apps: MCP_APPS.filter(
      (app) =>
        !app.hidden &&
        matchesMarketplaceQuery(query, [
          app.name,
          appTagline(app),
          gt`Use Stego from ${{ app: app.name }} through MCP.`,
        ]),
    ),
  };
}

function ToolStatus({ state }: { readonly state: MarketplaceToolState }) {
  const gt = useGT();
  switch (state.kind) {
    case "connected":
      return <MarketplaceStatus tone="success">{gt`Connected`}</MarketplaceStatus>;
    case "asking":
      return (
        <MarketplaceStatus tone="warning" mark="approve">
          {gt`Sign-in pending`}
        </MarketplaceStatus>
      );
    case "added":
      return <MarketplaceStatus tone="neutral">{gt`Already added`}</MarketplaceStatus>;
    case "name-taken":
      return <MarketplaceStatus tone="warning">{gt`Name in use`}</MarketplaceStatus>;
    case "guide":
    case "new":
      return null;
  }
}

/** A server that has no entry on this page and waits for someone to sign in to it. */
function WaitingServers({
  servers,
  canSignIn,
  onSignIn,
  onShowInstalled,
}: {
  readonly servers: ReadonlyArray<McpGatewayServer>;
  readonly canSignIn: boolean;
  readonly onSignIn: (name: string) => void;
  readonly onShowInstalled: () => void;
}) {
  const gt = useGT();
  const [first] = servers;
  if (first === undefined) return null;
  const alone = servers.length === 1;
  return (
    <MarketplaceNotice
      tone="warning"
      mark="approve"
      action={
        !alone ? (
          <Button size="xs" variant="outline" onClick={onShowInstalled}>
            <T>Show installed</T>
          </Button>
        ) : canSignIn ? (
          <Button
            size="xs"
            variant="outline"
            aria-label={gt`Sign in to ${{ server: first.name }}`}
            onClick={() => onSignIn(first.name)}
          >
            <T>Sign in</T>
          </Button>
        ) : undefined
      }
    >
      {alone
        ? gt`${{ tool: first.name }} is waiting for your sign-in`
        : gt`${plural(
            { count: servers.length },
            {
              one: part`${{ count: servers.length }} tool is waiting for your sign-in`,
              other: part`${{ count: servers.length }} tools are waiting for your sign-in`,
            },
          )}`}
    </MarketplaceNotice>
  );
}

/** What the list and an open entry both need to know and do about the services. */
export interface MarketplaceToolControls {
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly servers: ReadonlyArray<McpGatewayServer> | null;
  readonly canAddMcpServer: boolean;
  readonly canSignIn: boolean;
  readonly onAddOfficialConnector: (connector: MarketplaceOfficialConnectorPreset) => void;
  readonly onEditMcpServer: (name: string, config: McpServerConfig) => void;
  readonly onSignIn: (name: string) => void;
}

/** The one thing to do about a service now, or null when there is nothing. */
function useToolAction({
  canAddMcpServer,
  canSignIn,
  onAddOfficialConnector,
  onEditMcpServer,
  onSignIn,
}: MarketplaceToolControls) {
  const gt = useGT();
  return (
    guide: MarketplaceOfficialGuide,
    state: MarketplaceToolState,
  ): {
    readonly label: string;
    readonly name: string;
    readonly disabled: boolean;
    readonly run: () => void;
  } | null => {
    switch (state.kind) {
      case "guide":
        return null;
      case "new":
        return {
          label: gt({ context: "button, connects a service to Stego" })`Connect`,
          name: gt`Connect ${{ app: guide.name }}`,
          disabled: !canAddMcpServer,
          run: () => onAddOfficialConnector(state.connector),
        };
      case "asking":
        return canSignIn
          ? {
              label: gt`Sign in`,
              name: gt`Sign in to ${{ server: guide.name }}`,
              disabled: false,
              run: () => onSignIn(state.name),
            }
          : null;
      case "connected":
      case "added":
      case "name-taken":
        return {
          label: gt({ context: "button, opens a server's settings to check them" })`Review`,
          name: gt`Review the server for ${{ app: guide.name }}`,
          disabled: !canAddMcpServer,
          run: () => onEditMcpServer(state.name, state.config),
        };
    }
  };
}

type MarketplaceAppEntry =
  | { readonly kind: "tool"; readonly name: string; readonly guide: MarketplaceOfficialGuide }
  | { readonly kind: "app"; readonly name: string; readonly app: McpApp };

/** The service or app the address names. */
export function findMarketplaceApp(id: string | undefined): MarketplaceAppEntry | undefined {
  const guide = OFFICIAL_MCP_GUIDES.find((candidate) => candidate.id === id);
  if (guide !== undefined) return { kind: "tool", name: guide.name, guide };
  const app = MCP_APPS.find((candidate) => candidate.id === id && !candidate.hidden);
  return app === undefined ? undefined : { kind: "app", name: app.name, app };
}

export function MarketplaceApps({
  environmentId,
  query,
  controls,
  onOpen,
  onShowInstalled,
}: {
  readonly environmentId: EnvironmentId;
  readonly query: string;
  readonly controls: MarketplaceToolControls;
  readonly onOpen: (id: string) => void;
  readonly onShowInstalled: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const appTagline = useAppTagline();
  const toolAction = useToolAction(controls);
  const { guides, apps } = useMarketplaceAppsSearch(query);
  const { configs, servers, canSignIn, onSignIn } = controls;
  const searching = query.trim().length > 0;
  // An app outside reaches this environment through Stego Connect, which not every build has.
  const reachable = hasCloudPublicConfig();

  const tools = guides.map((guide) => ({
    guide,
    state: marketplaceToolState(guide, configs, servers),
  }));
  const listedNames = new Set(
    tools.flatMap(({ state }) =>
      state.kind === "guide" || state.kind === "new" || state.kind === "name-taken"
        ? []
        : [state.name],
    ),
  );
  const waiting = searching
    ? []
    : (servers ?? []).filter(
        (server) =>
          !listedNames.has(server.name) &&
          marketplaceConnectorOffersSignIn(server) &&
          configOf(configs, server.name)?.enabled !== false,
      );

  return (
    <div className="flex flex-col gap-8">
      <WaitingServers
        servers={waiting}
        canSignIn={canSignIn}
        onSignIn={onSignIn}
        onShowInstalled={onShowInstalled}
      />
      {tools.length > 0 ? (
        <MarketplaceShelf
          id="marketplace-connect-tools"
          title={gt`Connect tools`}
          count={tools.length}
          description={gt`Services your agents can read from and write to.`}
        >
          <MarketplaceGrid layoutKey={guides.map((guide) => guide.id).join()}>
            {tools.map(({ guide, state }, index) => {
              const action = toolAction(guide, state);
              return (
                <MarketplaceItem
                  key={guide.id}
                  index={index}
                  tile={
                    <MarketplaceTile>
                      <GuideLogo guide={guide} />
                    </MarketplaceTile>
                  }
                  title={guide.name}
                  line={
                    state.kind === "guide" || state.kind === "new" ? (
                      m(guide.tagline)
                    ) : (
                      <ToolStatus state={state} />
                    )
                  }
                  openLabel={gt`Show details for ${{ app: guide.name }}`}
                  onOpen={() => onOpen(guide.id)}
                  action={
                    state.kind === "guide" ? (
                      <Button
                        size="xs"
                        variant="outline"
                        aria-label={gt`Open documentation for ${{ app: guide.name }}`}
                        onClick={() => openMarketplaceLink(guide.documentationUrl, m)}
                      >
                        <T context="button, opens a service's setup guide">Guide</T>
                        <ArrowUpRightIcon aria-hidden />
                      </Button>
                    ) : action === null ? undefined : (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={action.disabled}
                        aria-label={action.name}
                        onClick={action.run}
                      >
                        {action.label}
                      </Button>
                    )
                  }
                />
              );
            })}
          </MarketplaceGrid>
        </MarketplaceShelf>
      ) : null}
      {apps.length > 0 ? (
        <MarketplaceShelf
          id="marketplace-use-stego"
          title={gt`Use Stego in another app`}
          count={apps.length}
          description={
            reachable
              ? gt`Start and follow Stego's work from the assistants you already use.`
              : gt`These apps reach Stego through Stego Connect, which this build does not include.`
          }
        >
          <MarketplaceGrid layoutKey={apps.map((app) => app.id).join()}>
            {apps.map((app, index) => (
              <MarketplaceItem
                key={app.id}
                index={index}
                tile={
                  <MarketplaceTile>
                    <AppLogo app={app} />
                  </MarketplaceTile>
                }
                title={app.name}
                line={appTagline(app)}
                openLabel={gt`Show details for ${{ app: app.name }}`}
                onOpen={() => onOpen(app.id)}
                action={
                  reachable ? (
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={gt`Set up ${{ app: app.name }}`}
                      onClick={() => openUseInAnotherApp(environmentId, app.id)}
                    >
                      <T context="button, starts connecting an app">Set up</T>
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </MarketplaceGrid>
        </MarketplaceShelf>
      ) : null}
    </div>
  );
}

/** One service or app, opened from the list. */
export function MarketplaceAppDetail({
  entry,
  environmentId,
  controls,
}: {
  readonly entry: MarketplaceAppEntry;
  readonly environmentId: EnvironmentId;
  readonly controls: MarketplaceToolControls;
}) {
  return entry.kind === "tool" ? (
    <ToolDetail guide={entry.guide} controls={controls} />
  ) : (
    <AppDetail app={entry.app} environmentId={environmentId} />
  );
}

function ToolDetail({
  guide,
  controls,
}: {
  readonly guide: MarketplaceOfficialGuide;
  readonly controls: MarketplaceToolControls;
}) {
  const gt = useGT();
  const m = useMessages();
  const state = marketplaceToolState(guide, controls.configs, controls.servers);
  const action = useToolAction(controls)(guide, state);
  const connector = guide.kind === "connector" ? guide.connector : undefined;
  return (
    <MarketplaceDetail
      picture={
        <MarketplaceTile size="lg">
          <GuideLogo guide={guide} />
        </MarketplaceTile>
      }
      title={guide.name}
      description={m(guide.description)}
      status={
        state.kind === "guide" || state.kind === "new" ? (
          <p className="text-sm leading-5 text-muted-foreground">{m(guide.tagline)}</p>
        ) : (
          <ToolStatus state={state} />
        )
      }
      actions={
        <>
          <MarketplaceDocumentationButton
            onClick={() => openMarketplaceLink(guide.documentationUrl, m)}
          />
          {action === null ? null : (
            <Button
              variant={state.kind === "new" || state.kind === "asking" ? "default" : "outline"}
              disabled={action.disabled}
              onClick={action.run}
            >
              {action.label}
            </Button>
          )}
        </>
      }
    >
      {connector === undefined ? null : (
        <>
          <MarketplaceDetailSection title={gt({ context: "what a service may do" })`Access`}>
            <MarketplacePermissions
              items={connector.permissions.map((permission) => m(permission))}
            />
            <p className="text-xs leading-5 text-pretty text-muted-foreground">
              {m(connector.accessSummary)}
            </p>
          </MarketplaceDetailSection>
          <MarketplaceDetailSection title={gt({ context: "web address of a server" })`Address`}>
            <MarketplaceCopyField value={connector.endpointUrl} />
          </MarketplaceDetailSection>
        </>
      )}
    </MarketplaceDetail>
  );
}

function AppDetail({
  app,
  environmentId,
}: {
  readonly app: McpApp;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const tagline = useAppTagline()(app);
  const reachable = hasCloudPublicConfig();
  const { docs } = app;
  return (
    <MarketplaceDetail
      picture={
        <MarketplaceTile size="lg">
          <AppLogo app={app} />
        </MarketplaceTile>
      }
      title={app.name}
      status={<p className="text-sm leading-5 text-muted-foreground">{tagline}</p>}
      description={
        reachable
          ? undefined
          : gt`These apps reach Stego through Stego Connect, which this build does not include.`
      }
      actions={
        <>
          {docs === undefined ? null : (
            <MarketplaceDocumentationButton onClick={() => openMarketplaceLink(docs, m)} />
          )}
          {reachable ? (
            <Button onClick={() => openUseInAnotherApp(environmentId, app.id)}>
              <T context="button, starts connecting an app">Set up</T>
            </Button>
          ) : null}
        </>
      }
    >
      <MarketplaceDetailSection title={gt`By hand`}>
        <MarketplaceSteps items={app.steps.map((step) => m(step))} />
        {app.note === undefined ? null : (
          <p className="text-xs leading-5 text-pretty text-muted-foreground">{m(app.note)}</p>
        )}
      </MarketplaceDetailSection>
    </MarketplaceDetail>
  );
}
