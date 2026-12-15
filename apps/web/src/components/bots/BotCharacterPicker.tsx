import { useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { BotAvatar } from "./BotAvatar";
import { botCharacter, botCharacters } from "./botCharacters";

export function BotCharacterPicker({
  hue,
  onSelect,
  disabled = false,
  preview = false,
}: {
  readonly hue: number;
  readonly onSelect: (hue: number) => void;
  readonly disabled?: boolean;
  readonly preview?: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [previewHue, setPreviewHue] = useState<number | null>(null);
  const current = botCharacter(hue);
  const shown = botCharacter(previewHue ?? hue);
  const renderChoice = (character: (typeof botCharacters)[number]) => {
    const selected = character === current;
    return (
      <Button
        key={character.hue}
        type="button"
        variant={selected ? "outline" : "ghost"}
        size="icon-xl"
        aria-label={resolve(character.label)}
        aria-pressed={selected}
        disabled={disabled}
        onClick={() => onSelect(character.hue)}
        onPointerEnter={(event) => {
          if (preview && event.pointerType === "mouse") setPreviewHue(character.hue);
        }}
        onFocus={(event) => {
          if (preview && event.currentTarget.matches(":focus-visible"))
            setPreviewHue(character.hue);
        }}
      >
        <BotAvatar hue={character.hue} className="size-9" still={preview || !selected} />
        {selected ? (
          <span
            aria-hidden
            className="pointer-events-none absolute right-0 bottom-0 flex size-3.5 items-center justify-center rounded-full bg-primary text-primary-foreground"
          >
            <CheckIcon className="size-2.5 text-primary-foreground" strokeWidth={3} />
          </span>
        ) : null}
      </Button>
    );
  };
  return (
    <div
      role="group"
      aria-label={gt`Bot character`}
      className="@container flex w-full min-w-0 flex-col items-center gap-2"
      onPointerLeave={() => setPreviewHue(null)}
      onBlur={() => setPreviewHue(null)}
    >
      {preview ? (
        <div className="flex flex-col items-center gap-1">
          <BotAvatar hue={previewHue ?? hue} className="size-[clamp(6rem,20dvh,10rem)]" large />
          <span className="text-sm font-medium">{resolve(shown.label)}</span>
        </div>
      ) : null}
      <div className="grid w-full max-w-72 grid-cols-5 justify-items-center gap-y-1">
        {botCharacters.slice(0, 15).map(renderChoice)}
      </div>
      <div className="grid w-full max-w-72 grid-cols-3 justify-items-center gap-y-1 border-t border-border/60 pt-2 @min-[17rem]:grid-cols-6">
        {botCharacters.slice(15).map(renderChoice)}
      </div>
    </div>
  );
}
