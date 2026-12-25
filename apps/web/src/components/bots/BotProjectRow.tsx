import type { Bot, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ChevronsUpDownIcon, FolderIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import type { BotMove } from "./botPlaces";
import { BotSettingsControlRow } from "./BotSettingsRows";
import { useBotProjectName } from "./useBotProjectName";
import { useMoveBot } from "./useMoveBot";

/** The project a bot works in. Another one takes the bot there, as moving it from a menu does. */
export function BotProjectRow({
  environmentId,
  bot,
  roster,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly roster: ReadonlyArray<Bot>;
}) {
  const gt = useGT();
  const projectName = useBotProjectName(environmentId);
  const { canMove, move, placesOf } = useMoveBot(environmentId);
  const [moving, setMoving] = useState(false);
  if (bot.role === "chief") {
    return (
      <BotSettingsControlRow
        icon={<FolderIcon />}
        label={<T>Project</T>}
        hint={<T>Leads all your projects. The work itself is done by their captains and bots.</T>}
      >
        <span className="text-sm text-muted-foreground">{gt`All projects`}</span>
      </BotSettingsControlRow>
    );
  }
  const name = projectName(bot.projectId);
  const movable = canMove && bot.archivedAt === null;
  const places = placesOf(
    bot,
    roster.filter((one) => one.archivedAt === null),
  );
  const moveTo = async (target: BotMove) => {
    setMoving(true);
    await move(bot, [target]);
    setMoving(false);
  };
  return (
    <BotSettingsControlRow
      icon={<FolderIcon />}
      label={<T>Project</T>}
      hint={
        movable && places.length === 0 ? (
          <T>Add another project to move it</T>
        ) : (
          <T>It works in this project&apos;s folder</T>
        )
      }
    >
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              disabled={!movable || places.length === 0 || moving}
              aria-label={gt`Project: ${{ project: name }}`}
              className="max-w-full"
            />
          }
        >
          <span className="min-w-0 truncate">{name}</span>
          <ChevronsUpDownIcon aria-hidden className="size-3 text-muted-foreground" />
        </MenuTrigger>
        <MenuPopup className="w-72" align="end">
          <MenuRadioGroup
            aria-label={gt`Project`}
            value={bot.projectId}
            onValueChange={(picked) => {
              const place = places.find(({ target }) => target.projectId === picked);
              if (place !== undefined) void moveTo(place.target);
            }}
          >
            <MenuRadioItem value={bot.projectId} closeOnClick>
              <span className="block truncate">{name}</span>
            </MenuRadioItem>
            {places.map((place) => (
              <MenuRadioItem
                key={place.target.projectId}
                value={place.target.projectId}
                closeOnClick
              >
                <span className="grid min-w-0 py-0.5">
                  <span className="truncate">{place.name}</span>
                  <span className="truncate text-xs leading-4 text-muted-foreground">
                    {place.detail}
                  </span>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </BotSettingsControlRow>
  );
}
