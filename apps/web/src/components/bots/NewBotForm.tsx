import type { BotRole, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState, type RefObject } from "react";

import { Collapsible, CollapsiblePanel } from "../ui/collapsible";
import { PromptBox, PromptBoxBar, PromptBoxName, PromptBoxText } from "../ui/prompt-box";
import { SwitchRow, SwitchRows } from "../ui/switch-row";
import { BotCharacterPicker } from "./BotCharacterPicker";
import { BotFaceButton } from "./BotFaceButton";
import { botToneStyle } from "./BotMessage";
import { useScheduleLabel } from "./BotRoutines";
import { BotRoleTag } from "./BotStatus";
import type { NewBot, NewBotChange } from "./newBot";
import {
  NewBotWorkspaceControls,
  NewBotWorkspaceNote,
  type NewBotWorkspace,
} from "./NewBotWorkspace";

/**
 * One bot to be: its character beside the kind of answer it gives, then who it is, where it works
 * and what it may do by itself.
 */
export function NewBotForm({
  environmentId,
  bot,
  role,
  workspace,
  showsCharacters,
  disabled,
  nameRef,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: NewBot;
  /** What it will be once it is made. */
  readonly role: BotRole;
  readonly workspace: NewBotWorkspace;
  /** Whether the characters are laid out before anybody asks for them. */
  readonly showsCharacters: boolean;
  readonly disabled: boolean;
  readonly nameRef: RefObject<HTMLInputElement | null>;
  readonly onChange: (change: NewBotChange) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const scheduleText = useScheduleLabel(environmentId);
  const [charactersToggled, setCharactersToggled] = useState(false);
  const charactersOpen = showsCharacters !== charactersToggled;
  const { recipe } = bot;
  const described = bot.purpose.trim() !== "";
  const says =
    recipe !== null
      ? resolve(recipe.sample)
      : described
        ? gt`What should I take on?`
        : role === "master"
          ? gt`Tell me a goal and I will split it across the team.`
          : gt`What should I be good at?`;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-col">
        <div
          style={botToneStyle(bot.avatarHue)}
          className="bot-tone flex min-h-24 min-w-0 items-start gap-3 pe-6"
        >
          <BotFaceButton
            hue={bot.avatarHue}
            open={charactersOpen}
            editable={!disabled}
            className="size-16"
            onToggle={() => setCharactersToggled((toggled) => !toggled)}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1 pt-2">
            <p className="flex min-w-0 items-center gap-1.5 text-xs leading-5">
              <span className="truncate font-medium text-foreground">
                {bot.name.trim() === "" ? gt`Name` : bot.name}
              </span>
              <BotRoleTag role={role} name={bot.name} />
              {recipe === null ? null : (
                <span className="shrink-0 text-muted-foreground">
                  <T context="caption over a sample of what the bot writes">Example answer</T>
                </span>
              )}
            </p>
            <p
              key={says}
              className="text-sm leading-6 text-pretty wrap-anywhere text-foreground motion-safe:animate-label-in"
            >
              {says}
            </p>
          </div>
        </div>
        <Collapsible open={charactersOpen}>
          <CollapsiblePanel>
            <div className="pt-3">
              <BotCharacterPicker
                wide
                hue={bot.avatarHue}
                disabled={disabled}
                onSelect={(avatarHue) => onChange({ avatarHue })}
              />
            </div>
          </CollapsiblePanel>
        </Collapsible>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <PromptBox>
          <PromptBoxName
            ref={nameRef}
            aria-label={gt`Name`}
            placeholder={gt`Name`}
            value={bot.name}
            disabled={disabled}
            onChange={(event) => onChange({ name: event.target.value })}
          />
          <PromptBoxText
            aria-label={gt`Purpose`}
            placeholder={gt`What should this bot do when you hand it work?`}
            rows={4}
            value={bot.purpose}
            disabled={disabled}
            onChange={(event) => onChange({ purpose: event.target.value })}
          />
          <PromptBoxBar>
            <NewBotWorkspaceControls environmentId={environmentId} workspace={workspace} />
          </PromptBoxBar>
        </PromptBox>
        <NewBotWorkspaceNote workspace={workspace} holdsUp={described} />
      </div>
      <SwitchRows>
        {recipe?.routine === undefined ? null : (
          <SwitchRow
            title={<T>Start by itself</T>}
            detail={gt`${{
              schedule: scheduleText({
                type: "fixed_time",
                timeOfDay: recipe.routine.timeOfDay,
                weekdays: [...recipe.routine.weekdays],
              }),
            }}. You can also turn this on later, once you have seen it work.`}
            checked={bot.routineOn}
            disabled={disabled}
            onCheckedChange={(routineOn) => onChange({ routineOn })}
          />
        )}
        <SwitchRow
          title={<T>Require plan approval</T>}
          detail={<T>The bot submits a plan and waits for approval before changing files.</T>}
          checked={bot.planGate}
          disabled={disabled}
          onCheckedChange={(planGate) => onChange({ planGate })}
        />
      </SwitchRows>
    </div>
  );
}
