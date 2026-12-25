import { AuthOrchestrationOperateScope, type Bot, type EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { use, useEffect } from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useBotsEnvironmentId } from "~/state/bots";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScopeDenied } from "~/state/session";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { useKeptPageSearch } from "../KeptPage";
import { LoadingNote } from "../LoadingNote";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { BotChart } from "./BotChart";
import { BotConnectionNotice, BotServerAway } from "./BotConnectionNotice";
import { BotDetailView } from "./BotDetailView";
import { CHIEF_RECIPE } from "./botRecipes";
import { BotsFirstRun } from "./BotsFirstRun";
import { BotsHome, BotsHomeWaiting } from "./BotsHome";
import { CreateBotDialog } from "./CreateBotDialog";

export interface BotsSearch {
  readonly environment?: string | undefined;
  readonly bot?: string | undefined;
  readonly task?: string | undefined;
  readonly panel?: "work" | "changes" | "activity" | undefined;
  readonly create?: boolean | undefined;
  /** Who leads whom, in place of the home. */
  readonly chart?: boolean | undefined;
  /** What the creation dialog opens with: a recommended bot or a team of them. */
  readonly recipe?: string | undefined;
  readonly settings?: boolean | undefined;
  /** What a menu elsewhere starts on the bot's page, which then takes it out of the address. */
  readonly action?: "rename" | "copy" | undefined;
  /** A live swarm the bot leads, and whom in it to open. */
  readonly swarm?: string | undefined;
  readonly member?: string | undefined;
}

const lastBotKey = (environmentId: string) => `t3code:bots:last-bot:${environmentId}`;

export function readLastBotId(environmentId: string): string | null {
  try {
    return sessionStorage.getItem(lastBotKey(environmentId));
  } catch {
    return null;
  }
}

export function rememberLastBotId(environmentId: string, botId: string) {
  try {
    sessionStorage.setItem(lastBotKey(environmentId), botId);
  } catch {}
}

/**
 * The bot's home in the main panel. The URL owns the selection: environment, bot, task and panel
 * are all address state, so a shared or restored link opens exactly what its author saw. Legacy
 * links without an environment canonicalize in place instead of losing their target.
 */
export function BotsPage() {
  const gt = useGT();
  const search = useKeptPageSearch("/_chat/bots");
  // Under a modal the address belongs to the modal, and a correction here would close it.
  const background = use(BackgroundThreadContext);
  const navigate = useNavigate();
  const environmentId = useBotsEnvironmentId();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(
    environmentId ??
      (search.environment as EnvironmentId | undefined) ??
      primaryEnvironmentId ??
      null,
  );
  const canCreate = useAtomValue(serverEnvironment.createBot.permissionAtom(environmentId ?? null));
  // The bots arrive before the server has said what this client may do with them.
  const readOnly = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const creating = search.create === true;
  const setCreating = (open: boolean, recipe?: string) => {
    void navigate({
      to: "/bots",
      search: {
        ...(search.environment !== undefined ? { environment: search.environment } : {}),
        ...(search.bot !== undefined ? { bot: search.bot } : {}),
        ...(search.task !== undefined ? { task: search.task } : {}),
        ...(search.panel !== undefined ? { panel: search.panel } : {}),
        ...(search.swarm !== undefined ? { swarm: search.swarm } : {}),
        ...(search.member !== undefined ? { member: search.member } : {}),
        ...(search.chart === true ? { chart: true } : {}),
        ...(open ? { create: true, recipe } : {}),
      },
      replace: true,
    });
  };
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.botsLive({ environmentId, input: {} }),
  );
  const bots = query.data?.bots ?? [];
  const tasks = query.data?.tasks ?? [];
  const suggestions = query.data?.suggestions ?? [];
  const askedBot =
    search.bot === undefined ? null : (bots.find((bot) => bot.id === search.bot) ?? null);
  const missingAskedBot = search.bot !== undefined && query.data !== null && askedBot === null;
  const askedTask =
    search.task === undefined ? null : (tasks.find((task) => task.id === search.task) ?? null);
  // A task-only link infers its owner from the snapshot; a mismatched pair never opens the
  // other bot's data.
  const taskOwnerBotId = askedTask?.botId ?? null;

  const canonicalSearch = (() => {
    if (environmentId === null || query.data === null) return null;
    const next: Record<string, string | undefined> = {
      environment: search.environment ?? environmentId,
      bot: search.bot,
      task: search.task,
      panel: search.panel,
    };
    let changed = search.environment === undefined;
    // A bot-less address is the home, not a mistake: only a dangling task-only link still
    // earns a correction, because the task cannot be read without its owner.
    if (search.bot === undefined && search.task !== undefined && taskOwnerBotId !== null) {
      next.bot = taskOwnerBotId;
      changed = true;
    }
    if (!changed) return null;
    return {
      ...(next.environment !== undefined ? { environment: next.environment } : {}),
      ...(next.bot !== undefined ? { bot: next.bot } : {}),
      ...(search.task !== undefined ? { task: search.task } : {}),
      ...(search.panel !== undefined ? { panel: search.panel } : {}),
      ...(search.swarm !== undefined ? { swarm: search.swarm } : {}),
      ...(search.member !== undefined ? { member: search.member } : {}),
      ...(search.chart === true ? { chart: true } : {}),
      ...(search.create === true ? { create: true, recipe: search.recipe } : {}),
      ...(search.settings === true ? { settings: true } : {}),
      ...(search.action !== undefined ? { action: search.action } : {}),
    };
  })();

  // Canonicalization is a replace, never a push: the address correction must not add a back stop.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- canonicalizes legacy or incomplete /bots addresses once the roster answers
  useEffect(() => {
    if (background || canonicalSearch === null) return;
    void navigate({ to: "/bots", search: canonicalSearch, replace: true });
  }, [background, navigate, canonicalSearch]);

  const selectedBot = askedBot;
  const selectedTaskBelongsElsewhere =
    search.bot !== undefined &&
    search.task !== undefined &&
    askedTask !== null &&
    taskOwnerBotId !== search.bot;
  const selectedTaskMissing =
    search.task !== undefined &&
    query.data !== null &&
    (askedTask === null || selectedTaskBelongsElsewhere);

  const waiting = query.data === null && query.isPending;
  const waitsForHome = waiting && search.bot === undefined && search.task === undefined;
  const showsBot = selectedBot !== null && !selectedTaskMissing;
  const showsStart =
    environmentId !== null &&
    (query.data === null
      ? waitsForHome
      : bots.length === 0
        ? !readOnly
        : selectedBot === null && !missingAskedBot && !selectedTaskMissing);

  const contentArea = workspaceAreaProps("bots", 1, gt({ context: "workspace area" })`Bots`);
  const onCreated = (bot: Bot) => {
    if (environmentId !== null) rememberLastBotId(environmentId, bot.id);
    void navigate({
      to: "/bots",
      search: {
        ...(environmentId !== null ? { environment: environmentId } : {}),
        bot: bot.id,
      },
    });
  };

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {/* A bot's header and a start page bring a strip to drag; every other state needs one. */}
      {isElectron && !showsBot && !showsStart ? <WorkspacePageHeader electron /> : null}
      {environmentId !== null && environment !== null ? (
        <BotConnectionNotice key={environmentId} environment={environment} />
      ) : null}
      {environmentId === null && environment?.entry.enabled === true ? (
        <BotServerAway environment={environment} />
      ) : environmentId === null ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>No server connected</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Bots live on a server. Connect one to create and run them.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : waitsForHome ? (
        <BotsHomeWaiting />
      ) : waiting ? (
        <div className="flex flex-1 items-center justify-center p-6" aria-busy="true">
          <LoadingNote />
        </div>
      ) : query.error !== null && query.data === null ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>Couldn't load your bots</T>
            </EmptyTitle>
            <EmptyDescription>
              <span role="alert">{query.error}</span>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={() => query.refresh()}>
              <T>Try again</T>
            </Button>
          </EmptyContent>
        </Empty>
      ) : bots.length === 0 ? (
        readOnly ? (
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyTitle>
                <T>No bots yet</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>You do not have permission to create bots on this environment.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <BotsFirstRun
            environmentId={environmentId}
            onStart={(recipe) => setCreating(true, recipe)}
          />
        )
      ) : missingAskedBot ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>Bot not found</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>It may have been archived or removed on another device.</T>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void navigate({
                  to: "/bots",
                  search: environmentId !== null ? { environment: environmentId } : {},
                  replace: true,
                })
              }
            >
              {gt`Back to the bots`}
            </Button>
          </EmptyContent>
        </Empty>
      ) : selectedTaskMissing ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>That work is not available</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>It may belong to another bot or have been removed on another device.</T>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void navigate({
                  to: "/bots",
                  search: {
                    ...(environmentId !== null ? { environment: environmentId } : {}),
                    ...(selectedBot !== null ? { bot: selectedBot.id } : {}),
                  },
                  replace: true,
                })
              }
            >
              <T>Back to the bot</T>
            </Button>
          </EmptyContent>
        </Empty>
      ) : selectedBot !== null ? (
        <BotDetailView
          key={`${environmentId}:${selectedBot.id}`}
          bot={selectedBot}
          environmentId={environmentId}
        />
      ) : search.chart === true ? (
        <BotChart
          environmentId={environmentId}
          bots={bots}
          tasks={tasks}
          suggestions={suggestions}
          onAddChief={canCreate ? () => setCreating(true, CHIEF_RECIPE.id) : undefined}
        />
      ) : (
        <BotsHome
          environmentId={environmentId}
          bots={bots}
          tasks={tasks}
          suggestions={suggestions}
        />
      )}
      {creating && environmentId !== null && canCreate ? (
        <CreateBotDialog
          environmentId={environmentId}
          existingBots={bots}
          start={search.recipe}
          onCreated={onCreated}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </SidebarInset>
  );
}
