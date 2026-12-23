import type { Bot } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { useState, type KeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { Collapsible, CollapsiblePanel } from "../ui/collapsible";
import { BotCharacterPicker } from "./BotCharacterPicker";
import { BotFaceButton } from "./BotFaceButton";
import { BotMasterTag } from "./BotStatus";

const inlineFieldClassName =
  "w-full min-w-0 rounded-lg bg-transparent px-2 text-center outline-hidden transition-colors placeholder:text-placeholder enabled:hover:bg-foreground/5 focus-visible:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none";

/** Who the bot is. Its face, name and purpose are edited right where they are shown. */
export function BotSettingsHero({
  bot,
  name,
  purpose,
  editable,
  savingAvatar,
  onNameChange,
  onPurposeChange,
  onCommit,
  onPickCharacter,
}: {
  readonly bot: Bot;
  readonly name: string;
  readonly purpose: string;
  readonly editable: boolean;
  readonly savingAvatar: boolean;
  readonly onNameChange: (name: string) => void;
  readonly onPurposeChange: (purpose: string) => void;
  readonly onCommit: (field: "name" | "purpose") => void;
  readonly onPickCharacter: (hue: number) => void;
}) {
  const gt = useGT();
  const [pickerOpen, setPickerOpen] = useState(false);
  const finishOnEnter = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.currentTarget.blur();
  };
  return (
    <div className="flex shrink-0 flex-col items-center px-4 pt-1 pb-4">
      <BotFaceButton
        hue={bot.avatarHue}
        open={pickerOpen}
        editable={editable}
        still={bot.archivedAt !== null}
        className="size-20"
        onToggle={() => setPickerOpen((open) => !open)}
      />
      <Collapsible open={pickerOpen && editable}>
        <CollapsiblePanel>
          <div className="flex justify-center pt-3">
            <BotCharacterPicker
              hue={bot.avatarHue}
              onSelect={onPickCharacter}
              disabled={savingAvatar}
            />
          </div>
        </CollapsiblePanel>
      </Collapsible>
      <div className="flex w-full max-w-72 min-w-0 flex-col items-center gap-0.5 pt-2">
        <input
          aria-label={gt`Name`}
          dir="auto"
          autoComplete="off"
          value={name}
          disabled={!editable}
          onChange={(event) => onNameChange(event.currentTarget.value)}
          onBlur={() => onCommit("name")}
          onKeyDown={finishOnEnter}
          className={cn(inlineFieldClassName, "h-8 text-base font-semibold text-foreground")}
        />
        {bot.role === "master" ? <BotMasterTag name={bot.name} className="mb-0.5" /> : null}
        <textarea
          aria-label={gt`Purpose`}
          dir="auto"
          rows={1}
          value={purpose}
          disabled={!editable}
          placeholder={gt`What this bot is for`}
          onChange={(event) => onPurposeChange(event.currentTarget.value)}
          onBlur={() => onCommit("purpose")}
          onKeyDown={finishOnEnter}
          className={cn(
            inlineFieldClassName,
            "field-sizing-content max-h-32 resize-none py-1 text-sm leading-5 text-pretty text-muted-foreground",
          )}
        />
      </div>
    </div>
  );
}
