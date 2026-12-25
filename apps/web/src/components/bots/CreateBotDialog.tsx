import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import type { Bot, BotRole, EnvironmentId, ProjectId } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  botComposerDraftKey,
  botComposerParentKey,
  nextDefaultBotName,
  patchBotDraft,
  setBotKind,
  useCanAddChief,
} from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { botCharacter, botCharacters } from "./botCharacters";
import { BotRecipeList, OWN_BOT } from "./BotRecipeList";
import {
  BOT_RECIPES,
  BOT_TEAM_RECIPES,
  CHIEF_RECIPE,
  MASTER_RECIPE,
  recipeAskKind,
  type BotRecipe,
} from "./botRecipes";
import { routineName } from "./botRoutines.logic";
import type { NewBot, NewBotChange } from "./newBot";
import { NewBotForm } from "./NewBotForm";
import { NewBotTeam } from "./NewBotTeam";
import { useNewBotWorkspace } from "./NewBotWorkspace";

const roleOf = (recipe: BotRecipe): BotRole =>
  recipe === CHIEF_RECIPE ? "chief" : recipe === MASTER_RECIPE ? "master" : "teammate";

/**
 * Meeting new teammates. The list has what to start from: nothing, a recommended bot, or a team of
 * them. What is picked fills the form, and everything in the form can be changed before it is made.
 */
export function CreateBotDialog({
  environmentId,
  existingBots,
  start,
  projectId,
  onCreated,
  onClose,
  template,
}: {
  readonly environmentId: EnvironmentId;
  readonly existingBots: readonly Bot[];
  /** The recommended bot or team to open with. */
  readonly start?: string | undefined;
  /** The project to open with; null is the private workspace. */
  readonly projectId?: ProjectId | null | undefined;
  /** Gets the bot to talk to first. */
  readonly onCreated: (bot: Bot) => void;
  readonly onClose: () => void;
  /** Copying an existing bot pre-fills everything but its history, into another workspace. */
  readonly template?: Bot | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const formId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const compact = useMediaQuery("max-sm");
  const createBot = useAtomCommand(serverEnvironment.createBot, {
    label: "bot create",
    reportFailure: false,
  });
  const createRoutine = useAtomCommand(serverEnvironment.upsertBotRoutine, {
    label: "bot routine create",
    reportFailure: false,
  });

  const offersChief = useCanAddChief(environmentId, existingBots);
  const recipes = offersChief ? BOT_RECIPES : BOT_RECIPES.filter((entry) => entry !== CHIEF_RECIPE);
  const [startedWith] = useState(() => {
    if (template !== undefined) return OWN_BOT;
    if ([...recipes, ...BOT_TEAM_RECIPES].some((entry) => entry.id === start)) return start!;
    // The first bot somebody has is the one that can take anything.
    return existingBots.some((bot) => bot.archivedAt === null)
      ? OWN_BOT
      : (offersChief ? CHIEF_RECIPE : MASTER_RECIPE).id;
  });
  const [picked, setPicked] = useState(startedWith);
  const team = BOT_TEAM_RECIPES.find((entry) => entry.id === picked);
  const recipe = BOT_RECIPES.find((entry) => entry.id === picked) ?? null;
  const workspace = useNewBotWorkspace({
    environmentId,
    existingBots,
    needsProject: team !== undefined || (recipe !== null && recipe.worksAnywhere !== true),
    everywhere: recipe === CHIEF_RECIPE,
    template,
    startsIn: projectId,
  });
  const sittingMaster = existingBots.find(
    (bot) =>
      bot.archivedAt === null && bot.role === "master" && bot.projectId === workspace.projectId,
  );

  // Prefer the first character nobody else wears, then walk the roster so duplicates stay rare.
  const [freeHue] = useState(
    () =>
      (
        botCharacters.find((c) => !existingBots.some((b) => botCharacter(b.avatarHue) === c)) ??
        botCharacters[existingBots.length % botCharacters.length] ??
        botCharacters[0]
      ).hue,
  );
  const [changes, setChanges] = useState<Readonly<Record<string, NewBotChange>>>({});
  const [made, setMade] = useState<ReadonlyMap<string, Bot>>(() => new Map());
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (id: string, next: NewBotChange) => {
    setChanges((current) => ({ ...current, [id]: { ...current[id], ...next } }));
    setError(null);
  };
  const newBot = (from: BotRecipe | null): NewBot => {
    const id = from?.id ?? OWN_BOT;
    return {
      id,
      recipe: from,
      name:
        template?.name ??
        nextDefaultBotName(
          existingBots.map((bot) => bot.name),
          from === null ? gt`New bot` : resolve(from.name),
        ),
      purpose: from === null ? (template?.purpose ?? "") : resolve(from.purpose),
      avatarHue: from?.avatarHue ?? template?.avatarHue ?? freeHue,
      planGate: from?.planGate ?? template?.planGate ?? false,
      routineOn: from?.routine?.on ?? false,
      joins: true,
      ...changes[id],
    };
  };
  const single = newBot(recipe);
  const members =
    team === undefined
      ? []
      : [...(sittingMaster === undefined ? [MASTER_RECIPE] : []), ...team.members].map(newBot);
  const wanted = (team === undefined ? [single] : members.filter((bot) => bot.joins)).filter(
    (bot) => !made.has(bot.id),
  );
  const ready =
    wanted.length > 0 &&
    wanted.every((bot) => bot.name.trim() !== "") &&
    !workspace.missing &&
    !workspace.copiesInPlace;

  // A filled name reads as a placeholder the first keystroke replaces, not a field to clear.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- selects the pre-filled name's text in the DOM input when the empty form shows up
  useEffect(() => {
    if (picked === OWN_BOT) nameRef.current?.select();
  }, [picked]);

  const create = async () => {
    if (!ready || creating) return;
    setCreating(true);
    setError(null);
    const done = new Map(made);
    const unscheduled: string[] = [];
    for (const bot of wanted) {
      const purpose = bot.purpose.trim();
      const created = await createBot({
        environmentId,
        input: {
          name: bot.name.trim(),
          ...(purpose === "" ? {} : { purpose }),
          ...(workspace.project === null ? {} : { projectId: workspace.project.id }),
          ...(workspace.modelSelection === null
            ? {}
            : { modelSelection: workspace.modelSelection }),
          planGate: bot.planGate,
          avatarHue: bot.avatarHue,
          // One without a recipe leads its project when it is the first there; the server knows.
          ...(bot.recipe === null ? {} : { role: roleOf(bot.recipe) }),
          ...(template === undefined ? {} : { copyOf: template.id }),
        },
      });
      if (created._tag !== "Success") {
        setMade(done);
        setCreating(false);
        if (isAtomCommandInterrupted(created)) return;
        const failure = squashAtomCommandFailure(created);
        setError(failure instanceof Error ? failure.message : gt`Could not create the bot.`);
        return;
      }
      const saved = created.value.bot;
      done.set(bot.id, saved);
      if (bot.recipe === null) continue;
      const ask = resolve(bot.recipe.ask);
      // Its first task waits in the composer, to be read, finished and sent by its owner.
      const kind = recipeAskKind(bot.recipe);
      setBotKind(botComposerParentKey(environmentId, saved.id), kind);
      patchBotDraft(botComposerDraftKey(environmentId, saved.id, kind), {
        text: ask,
        cursor: ask.length,
      });
      const { routine } = bot.recipe;
      if (routine === undefined) continue;
      const instruction = routine.ask === undefined ? ask : resolve(routine.ask);
      const scheduled = await createRoutine({
        environmentId,
        input: {
          botId: saved.id,
          name: routineName({ name: "", instruction }),
          instruction,
          enabled: bot.routineOn,
          schedule: {
            type: "fixed_time",
            timeOfDay: routine.timeOfDay,
            weekdays: [...routine.weekdays],
          },
        },
      });
      if (scheduled._tag !== "Success") unscheduled.push(saved.name);
    }
    const first = done.values().next().value;
    if (first !== undefined) {
      // The reply can arrive before the list, and the bot's page would find nothing.
      await waitForAtomValue({
        registry: appAtomRegistry,
        atom: serverEnvironment.botsLive({ environmentId, input: {} }),
        predicate: (live) =>
          live._tag === "Success" && live.value.bots.some((bot) => bot.id === first.id),
        timeoutMs: 5_000,
      });
    }
    setCreating(false);
    if (unscheduled.length > 0) {
      toastManager.add({
        type: "warning",
        title: gt`Could not save when to start by itself`,
        description: gt`Set a routine in the settings of ${{ bots: unscheduled.join(", ") }}.`,
      });
    }
    if (first !== undefined) onCreated(first);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !creating) onClose();
      }}
    >
      <DialogPopup
        className={template === undefined ? "max-w-4xl sm:h-168" : "max-w-xl"}
        {...(startedWith === OWN_BOT
          ? {
              initialFocus: (openType: string) =>
                openType === "touch" ? true : (nameRef.current ?? true),
            }
          : {})}
      >
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col max-sm:overflow-y-auto",
            template === undefined && "sm:flex-row",
          )}
        >
          <div
            className={
              template === undefined
                ? "flex shrink-0 flex-col border-border/60 max-sm:border-b max-sm:pb-4 sm:min-h-0 sm:w-64 sm:border-e"
                : "contents"
            }
          >
            <DialogHeader>
              <DialogTitle>
                {template === undefined ? (
                  <T>Create a bot</T>
                ) : (
                  gt`Copy ${{ bot: template.name }} to another project`
                )}
              </DialogTitle>
              {template === undefined ? null : (
                <DialogDescription>
                  <T>Its character, memory and skills come with it. Its conversations do not.</T>
                </DialogDescription>
              )}
            </DialogHeader>
            {template === undefined ? (
              <BotRecipeList
                value={picked}
                offersChief={offersChief}
                teamsNeedMaster={sittingMaster === undefined}
                compact={compact}
                disabled={creating || made.size > 0}
                onChange={(next) => {
                  setPicked(next);
                  setError(null);
                }}
              />
            ) : null}
          </div>
          <div className="flex min-w-0 flex-1 flex-col sm:min-h-0">
            <DialogPanel>
              <form
                id={formId}
                className={
                  template === undefined ? "flex flex-col gap-4 pt-5" : "flex flex-col gap-4"
                }
                onSubmit={(event) => {
                  event.preventDefault();
                  void create();
                }}
              >
                {team === undefined ? (
                  <NewBotForm
                    key={picked}
                    environmentId={environmentId}
                    bot={single}
                    role={
                      recipe !== null
                        ? roleOf(recipe)
                        : !workspace.missing && sittingMaster === undefined
                          ? "master"
                          : "teammate"
                    }
                    workspace={workspace}
                    showsCharacters={recipe === null && template === undefined}
                    disabled={creating}
                    nameRef={nameRef}
                    onChange={(next) => change(single.id, next)}
                  />
                ) : (
                  <NewBotTeam
                    key={picked}
                    environmentId={environmentId}
                    team={team}
                    bots={members}
                    workspace={workspace}
                    disabled={creating}
                    onChange={change}
                  />
                )}
                {recipe === MASTER_RECIPE && sittingMaster !== undefined ? (
                  <p className="px-1 text-xs leading-5 text-warning-foreground">
                    {gt`${{ bot: sittingMaster.name }} leads this project now. It becomes a teammate of the new one.`}
                  </p>
                ) : null}
                {error !== null ? (
                  <p role="alert" className="text-sm text-error-foreground">
                    {error}
                  </p>
                ) : null}
              </form>
            </DialogPanel>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={creating}>
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={!ready || creating}
            data-slot="dialog-action"
          >
            {creating ? <Spinner size="sm" /> : null}
            {creating
              ? gt`Creating…`
              : wanted.length > 1
                ? gt`Create ${{ count: wanted.length }} bots`
                : gt`Create bot`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
