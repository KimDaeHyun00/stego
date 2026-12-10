import type { Bot } from "@stego-dev/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { BotIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";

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
import { BotDetailView } from "./BotDetailView";
import { CreateBotDialog } from "./CreateBotDialog";

export interface BotsSearch {
  readonly bot?: string | undefined;
}

function FirstBotEmptyState({ onCreate }: { readonly onCreate: () => void }) {
  return (
    <Empty size="hero" className="flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BotIcon />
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
 * The bot's home in the main panel. The roster lives in the sidebar; this page is the selected
 * bot's conversation-shaped detail, or the first-bot onboarding when there is nothing to select.
 */
export function BotsPage() {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/bots" });
  const navigate = useNavigate();
  const environmentId = useBotsEnvironmentId();
  const [creating, setCreating] = useState(false);
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.botsList({ environmentId, input: {} }),
  );
  const bots = query.data?.bots ?? [];
  const askedBot = search.bot === undefined ? null : bots.find((bot) => bot.id === search.bot);
  const missingAskedBot = search.bot !== undefined && query.data !== null && askedBot === undefined;
  const selectedBot = askedBot ?? null;
  // A bare visit picks the roster's first member itself, so the address always names a bot.
  const fallbackBot = bots.find((bot) => bot.archivedAt === null) ?? null;
  const redirectToBot =
    search.bot === undefined && environmentId !== null && query.data !== null && fallbackBot;

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- canonicalizes a bare /bots visit to the first bot's address once the roster answers
  useEffect(() => {
    if (!redirectToBot) return;
    void navigate({ to: "/bots", search: { bot: redirectToBot.id }, replace: true });
  }, [navigate, redirectToBot]);

  const contentArea = workspaceAreaProps("bots", 1, gt({ context: "workspace area" })`Bots`);
  const onCreated = (bot: Bot) => {
    setCreating(false);
    void navigate({ to: "/bots", search: { bot: bot.id } });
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
      ) : selectedBot !== null ? (
        <BotDetailView
          key={`${environmentId}:${selectedBot.id}`}
          bot={selectedBot}
          environmentId={environmentId}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center" role="status" aria-busy="true">
          <Spinner size="lg" tone="muted" />
        </div>
      )}
      {creating && environmentId !== null ? (
        <CreateBotDialog
          environmentId={environmentId}
          existingNames={bots.map((bot) => bot.name)}
          onCreated={onCreated}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </SidebarInset>
  );
}
