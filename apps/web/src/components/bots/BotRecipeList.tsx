import { useGT, useMessages } from "gt-react";
import { PlusIcon, UsersIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { RadioCard, RadioCards } from "../ui/choice-card";
import { ScrollArea } from "../ui/scroll-area";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { BotAvatar } from "./BotAvatar";
import {
  BOT_RECIPE_GROUPS,
  BOT_TEAM_RECIPES,
  CHIEF_RECIPE,
  MASTER_RECIPE,
  type BotRecipe,
  type BotTeamRecipe,
} from "./botRecipes";

/** The entry that starts from nothing. */
export const OWN_BOT = "own";

/** The bots of a team, shoulder to shoulder. */
export function BotTeamFaces({
  team,
  withMaster,
  className,
}: {
  readonly team: BotTeamRecipe;
  /** The project has no captain yet, so one joins. */
  readonly withMaster: boolean;
  readonly className: string;
}) {
  return (
    <span className="flex shrink-0 items-end -space-x-2">
      {(withMaster ? [MASTER_RECIPE, ...team.members] : team.members).map((recipe) => (
        <BotAvatar key={recipe.id} hue={recipe.avatarHue} still className={className} />
      ))}
    </span>
  );
}

interface Entry {
  readonly id: string;
  readonly name: string;
  readonly mark: ReactNode;
  readonly trailing?: ReactNode;
}

function EntryIcon({ icon: Icon }: { readonly icon: LucideIcon }) {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center text-icon-muted">
      <Icon aria-hidden className="size-4" />
    </span>
  );
}

/** What a new bot can start from: nothing, a recommended bot, or a team of them. */
export function BotRecipeList({
  value,
  offersChief,
  teamsNeedMaster,
  compact,
  disabled,
  onChange,
}: {
  readonly value: string;
  readonly offersChief: boolean;
  readonly teamsNeedMaster: boolean;
  /** One control in place of the list, where there is no room beside the form. */
  readonly compact: boolean;
  readonly disabled: boolean;
  readonly onChange: (id: string) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const recipeEntry = (recipe: BotRecipe): Entry => ({
    id: recipe.id,
    name: resolve(recipe.name),
    mark: <BotAvatar hue={recipe.avatarHue} still className="size-6" />,
  });
  const groups: ReadonlyArray<{
    readonly id: string;
    readonly label: string | null;
    readonly entries: ReadonlyArray<Entry>;
  }> = [
    {
      id: "start",
      label: null,
      entries: [
        {
          id: OWN_BOT,
          name: gt`Make your own`,
          mark: <EntryIcon icon={PlusIcon} />,
        },
        ...(offersChief ? [recipeEntry(CHIEF_RECIPE)] : []),
        recipeEntry(MASTER_RECIPE),
      ],
    },
    {
      id: "teams",
      label: gt({ context: "kind of recommended bots" })`Teams`,
      entries: BOT_TEAM_RECIPES.map((team) => ({
        id: team.id,
        name: resolve(team.name),
        mark: <EntryIcon icon={UsersIcon} />,
        trailing: <BotTeamFaces team={team} withMaster={teamsNeedMaster} className="size-5.5" />,
      })),
    },
    ...BOT_RECIPE_GROUPS.map((group) => ({
      id: group.id,
      label: resolve(group.label),
      entries: group.recipes.map(recipeEntry),
    })),
  ];

  if (compact) {
    return (
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next) onChange(next);
        }}
        items={groups.flatMap((group) =>
          group.entries.map((entry) => ({ value: entry.id, label: entry.name })),
        )}
      >
        <div className="px-6">
          <SelectTrigger aria-label={gt`Start from`}>
            <SelectValue />
          </SelectTrigger>
        </div>
        <SelectPopup alignItemWithTrigger={false}>
          {groups.map((group) => (
            <SelectGroup key={group.id}>
              {group.label === null ? null : <SelectGroupLabel>{group.label}</SelectGroupLabel>}
              {group.entries.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.name}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectPopup>
      </Select>
    );
  }

  return (
    <ScrollArea scrollFade>
      <RadioCards
        aria-label={gt`Start from`}
        value={value}
        disabled={disabled}
        onValueChange={(next) => onChange(String(next))}
      >
        <div className="flex flex-col gap-3 px-3 pt-1 pb-4">
          {groups.map((group) => (
            <div
              key={group.id}
              role={group.label === null ? undefined : "group"}
              aria-label={group.label ?? undefined}
              className="flex min-w-0 flex-col gap-px"
            >
              {group.label === null ? null : (
                <span aria-hidden className="px-2 pb-1 text-xs font-medium text-muted-foreground">
                  {group.label}
                </span>
              )}
              {group.entries.map((entry) => (
                <RadioCard key={entry.id} value={entry.id} layout="line" aria-label={entry.name}>
                  {entry.mark}
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  {entry.trailing}
                </RadioCard>
              ))}
            </div>
          ))}
        </div>
      </RadioCards>
    </ScrollArea>
  );
}
