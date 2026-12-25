import type { Bot, BotId, BotSuggestion, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ScanSearchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { HomeSection, homeRowClassName } from "./BotHomeCards";
import { HomeRows } from "./BotHomeWork";

/**
 * What the bots found while looking around, newest first. Starting one hands the suggested ask
 * to its bot as a real task; dismissing tells the bot never to propose it again in any wording.
 */
export function BotHomeSuggestions({
  environmentId,
  suggestions,
  botsById,
  activeBotIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly suggestions: readonly BotSuggestion[];
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly activeBotIds: ReadonlySet<BotId>;
}) {
  const gt = useGT();
  const startSuggestion = useAtomCommand(serverEnvironment.startBotSuggestion, {
    label: "bots home start suggestion",
    reportFailure: false,
  });
  const dismissSuggestion = useAtomCommand(serverEnvironment.dismissBotSuggestion, {
    label: "bots home dismiss suggestion",
    reportFailure: false,
  });
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());

  const open = suggestions
    .filter(
      (suggestion) =>
        suggestion.status === "pending" &&
        suggestion.hire === undefined &&
        suggestion.learn === undefined &&
        activeBotIds.has(suggestion.botId) &&
        botsById.has(suggestion.botId),
    )
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);
  if (open.length === 0) return null;

  const act = async (suggestion: BotSuggestion, action: "start" | "dismiss") => {
    if (pendingIds.has(suggestion.id)) return;
    setPendingIds((ids) => new Set(ids).add(suggestion.id));
    const command = action === "start" ? startSuggestion : dismissSuggestion;
    const result = await command({
      environmentId,
      input: { id: suggestion.id },
    }).finally(() => {
      setPendingIds((ids) => {
        const next = new Set(ids);
        next.delete(suggestion.id);
        return next;
      });
    });
    if (result._tag !== "Success") {
      toastManager.add({
        type: "error",
        title:
          action === "start"
            ? gt`Could not start the suggestion.`
            : gt`Could not dismiss the suggestion.`,
      });
    }
  };

  return (
    <HomeSection title={gt`Up next`} count={open.length}>
      <HomeRows
        rows={open}
        rowKey={(suggestion) => suggestion.id}
        renderRow={(suggestion) => {
          const bot = botsById.get(suggestion.botId)!;
          const busy = pendingIds.has(suggestion.id);
          return (
            <div
              aria-busy={busy}
              className={cn(
                "group/suggestion transition-colors duration-150 hover:bg-foreground/4 motion-reduce:transition-none",
                homeRowClassName,
              )}
            >
              <span className="flex h-5 w-4 shrink-0 items-center text-icon-muted">
                <ScanSearchIcon aria-hidden className="size-3.5" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <p className="line-clamp-2 text-sm leading-5 wrap-anywhere text-foreground">
                  {suggestion.title}
                </p>
                <p className="line-clamp-2 text-xs leading-5 wrap-anywhere text-muted-foreground">
                  {suggestion.why}
                </p>
                {/* Start sends this text as the owner, and a scan wrote it from project files. */}
                <details className="text-xs leading-5 text-muted-foreground">
                  <summary className="w-fit cursor-pointer rounded-sm outline-hidden ring-ring hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset pointer-coarse:py-3">
                    <T>Instruction</T>
                  </summary>
                  <p className="mt-1 max-h-56 overflow-y-auto rounded-md bg-muted/50 px-3 py-2 whitespace-pre-wrap wrap-anywhere text-foreground/85">
                    {suggestion.ask}
                  </p>
                </details>
              </div>
              <div className="flex h-5 shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => void act(suggestion, "start")}
                >
                  <T>Start</T>
                </Button>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  disabled={busy}
                  aria-label={gt`Dismiss the suggestion`}
                  onClick={() => void act(suggestion, "dismiss")}
                >
                  <XIcon aria-hidden />
                </Button>
                <span className="sr-only">{bot.name}</span>
                <BotAvatar hue={bot.avatarHue} still className="ms-1 size-4.5" />
              </div>
            </div>
          );
        }}
      />
    </HomeSection>
  );
}
