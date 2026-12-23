import type { Bot, BotId, McpServerConfig } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { BotIcon, ChevronDownIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { BotAvatar } from "~/components/bots/BotAvatar";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";

const FACES_SHOWN = 3;

type SelectableBot = {
  readonly id: BotId;
  readonly name: string;
  /** Null once the bot is gone from the roster. */
  readonly hue: number | null;
  readonly archived: boolean;
};

/** The bots to choose from, and whoever is already allowed even if they have left since. */
function selectableBots(
  bots: ReadonlyArray<Bot> | null,
  allowed: ReadonlyArray<BotId>,
): ReadonlyArray<SelectableBot> {
  const active = (bots ?? []).filter((bot) => bot.archivedAt === null);
  const activeIds = new Set(active.map((bot) => bot.id));
  return [
    ...active.map((bot) => ({
      id: bot.id,
      name: bot.name,
      hue: bot.avatarHue,
      archived: false,
    })),
    ...allowed
      .filter((botId) => !activeIds.has(botId))
      .map((botId) => {
        const known = bots?.find((bot) => bot.id === botId);
        return {
          id: botId,
          name: known?.name ?? botId,
          hue: known?.avatarHue ?? null,
          archived: known !== undefined && known.archivedAt !== null,
        };
      }),
  ];
}

/** The faces of the bots that may use a server, or one mark for everyone. */
function AllowedFaces({
  bots,
  restricted,
}: {
  readonly bots: ReadonlyArray<SelectableBot>;
  readonly restricted: boolean;
}) {
  const faces = bots.filter((bot) => bot.hue !== null).slice(0, FACES_SHOWN);
  if (faces.length === 0) {
    return <BotIcon aria-hidden className={cn("size-3.5", restricted && "opacity-60")} />;
  }
  return (
    <span aria-hidden className="flex items-center">
      {faces.map((bot) => (
        <span
          key={bot.id}
          className="-ms-1.5 flex rounded-full transition-[opacity,scale] duration-350 ease-spring-pop first:ms-0 starting:scale-50 starting:opacity-0 motion-reduce:transition-none"
        >
          <BotAvatar hue={bot.hue ?? 0} still className="size-5" />
        </span>
      ))}
    </span>
  );
}

/** Which bots may use a server: everyone, or the ones picked here. */
export function MarketplaceBotAccess({
  serverName,
  config,
  bots,
  canChange,
  pending,
  onChange,
}: {
  readonly serverName: string;
  readonly config: McpServerConfig;
  readonly bots: ReadonlyArray<Bot> | null;
  readonly canChange: boolean;
  readonly pending: boolean;
  /** Null lifts the limit. */
  readonly onChange: (allowedBots: ReadonlyArray<BotId> | null) => void;
}) {
  const gt = useGT();
  const restricted = config.allowedBots !== undefined && config.allowedBots !== null;
  const allowed = [...new Set(config.allowedBots ?? [])];
  const choices = selectableBots(bots, allowed);
  const label = !restricted
    ? gt({ context: "which bots may use a server" })`All bots`
    : allowed.length === 0
      ? gt({ context: "which bots may use a server" })`No bots`
      : allowed.length === 1
        ? gt`1 bot`
        : gt`${{ count: allowed.length }} bots`;
  const content = (
    <>
      <AllowedFaces
        bots={restricted ? choices.filter((bot) => allowed.includes(bot.id)) : choices}
        restricted={restricted}
      />
      <span className="min-w-0 truncate">{label}</span>
    </>
  );

  if (!canChange) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {content}
      </span>
    );
  }

  const toggle = (botId: BotId, checked: boolean) => {
    const next = new Set(allowed);
    if (checked) next.add(botId);
    else next.delete(botId);
    onChange([...next]);
  };

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={pending || bots === null}
            aria-busy={pending}
            aria-label={gt`Choose which bots can use ${{ server: serverName }}`}
          />
        }
      >
        {content}
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end" width="content" className="min-w-64">
        <MenuCheckboxItem
          variant="switch"
          checked={restricted}
          disabled={pending}
          onCheckedChange={(checked) => onChange(checked === true ? [] : null)}
        >
          <T>Limit access to selected bots</T>
        </MenuCheckboxItem>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>
            <T>Allowed bots</T>
          </MenuGroupLabel>
          {choices.length === 0 ? (
            <MenuItem disabled>
              <T>No bots yet</T>
            </MenuItem>
          ) : (
            choices.map((bot) => (
              <MenuCheckboxItem
                key={bot.id}
                checked={!restricted || allowed.includes(bot.id)}
                disabled={!restricted || pending}
                onCheckedChange={(checked) => toggle(bot.id, checked === true)}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {bot.hue === null ? (
                    <BotIcon aria-hidden />
                  ) : (
                    <BotAvatar hue={bot.hue} still className="size-5" />
                  )}
                  <span className="min-w-0 truncate">{bot.name}</span>
                  {bot.archived ? (
                    <span className="text-muted-foreground">
                      (<T>archived</T>)
                    </span>
                  ) : bot.hue === null ? (
                    <span className="text-muted-foreground">
                      (<T>not in roster</T>)
                    </span>
                  ) : null}
                </span>
              </MenuCheckboxItem>
            ))
          )}
        </MenuGroup>
        <MenuSeparator />
        <p className="max-w-72 px-2 py-1.5 text-xs text-pretty text-muted-foreground">
          {config.transport.type === "stdio" ? (
            <T>
              Local command servers are enforced when agent sessions open; already running local
              processes cannot be interrupted by this setting.
            </T>
          ) : (
            <T>
              HTTP servers are relayed through Stego for new sessions. Narrowing access ends
              existing relayed sessions, but direct connections already open cannot be interrupted.
            </T>
          )}
        </p>
      </MenuPopup>
    </Menu>
  );
}
