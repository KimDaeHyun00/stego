import type { Bot } from "@stego-dev/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useBotsEnvironmentId } from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { BotAvatar } from "./BotAvatar";
import { BotDetailView } from "./BotDetailView";
import { BotsHome } from "./BotsHome";
import { CreateBotDialog } from "./CreateBotDialog";

export interface BotsSearch {
  readonly environment?: string | undefined;
  readonly bot?: string | undefined;
  readonly task?: string | undefined;
  readonly panel?: "work" | "changes" | "activity" | undefined;
  readonly create?: boolean | undefined;
  readonly settings?: boolean | undefined;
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

function FirstBotEmptyState({ onCreate }: { readonly onCreate: () => void }) {
  return (
    <Empty size="hero" className="flex-1">
      <EmptyHeader>
        <EmptyMedia>
          <BotAvatar hue={222} className="size-36" large />
        </EmptyMedia>
        <EmptyTitle>
          <T>Create your first bot</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>
            Bots are named teammates you hand work to. Each one runs its tasks one at a time, in the
            order you send them.
          </T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onCreate}>
          <PlusIcon />
          <T>Create a bot</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/**
 * The bot's home in the main panel. The URL owns the selection: environment, bot, task and panel
 * are all address state, so a shared or restored link opens exactly what its author saw. Legacy
 * links without an environment canonicalize in place instead of losing their target.
 */
export function BotsPage() {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/bots" });
  const navigate = useNavigate();
  const environmentId = useBotsEnvironmentId();
  const canCreate = useAtomValue(serverEnvironment.createBot.permissionAtom(environmentId ?? null));
  const creating = search.create === true;
  const setCreating = (open: boolean) => {
    void navigate({
      to: "/bots",
      search: {
        ...(search.environment !== undefined ? { environment: search.environment } : {}),
        ...(search.bot !== undefined ? { bot: search.bot } : {}),
        ...(search.task !== undefined ? { task: search.task } : {}),
        ...(search.panel !== undefined ? { panel: search.panel } : {}),
        ...(open ? { create: true } : {}),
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
      ...(search.create === true ? { create: true } : {}),
      ...(search.settings === true ? { settings: true } : {}),
    };
  })();

  // Canonicalization is a replace, never a push: the address correction must not add a back stop.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- canonicalizes legacy or incomplete /bots addresses once the roster answers
  useEffect(() => {
    if (canonicalSearch === null) return;
    void navigate({ to: "/bots", search: canonicalSearch, replace: true });
  }, [navigate, canonicalSearch]);

  // First run in bot mode: nothing exists yet, so the naming dialog opens by itself — once per
  // environment. Closing it without creating sets the seen flag, and it never forces itself again.
  const introSeenKey =
    environmentId === null ? null : `t3code:bots:create-intro-seen:${environmentId}`;
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- opens first-run bot creation once the empty roster answers
  useEffect(() => {
    if (
      environmentId === null ||
      introSeenKey === null ||
      query.data === null ||
      bots.length > 0 ||
      creating ||
      !canCreate
    )
      return;
    try {
      if (localStorage.getItem(introSeenKey) !== null) return;
    } catch {
      return;
    }
    setCreating(true);
  }, [environmentId, introSeenKey, query.data, bots.length, creating, canCreate, setCreating]);

  const completeCreateIntro = () => {
    if (introSeenKey !== null) {
      try {
        localStorage.setItem(introSeenKey, "1");
      } catch {}
    }
  };

  const closeCreate = () => {
    completeCreateIntro();
    setCreating(false);
  };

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

  const contentArea = workspaceAreaProps("bots", 1, gt({ context: "workspace area" })`Bots`);
  const onCreated = (bot: Bot) => {
    completeCreateIntro();
    if (environmentId !== null) rememberLastBotId(environmentId, bot.id);
    void navigate({
      to: "/bots",
      search: {
        ...(environmentId !== null ? { environment: environmentId } : {}),
        bot: bot.id,
        create: undefined,
      },
    });
  };

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      {environmentId === null ? (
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
      ) : query.data === null && query.isPending ? (
        <div className="flex flex-1 items-center justify-center" role="status" aria-busy="true">
          <Spinner size="lg" tone="muted" />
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
        <FirstBotEmptyState onCreate={() => setCreating(true)} />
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
          onCreated={onCreated}
          onClose={closeCreate}
        />
      ) : null}
    </SidebarInset>
  );
}
