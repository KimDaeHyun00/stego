import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { BotAvatar } from "./BotAvatar";
import { botCharacter, botCharacters } from "./botCharacters";

/** Every character in one grid. The picked one wakes up; the others rest until pointed at. */
export function BotCharacterPicker({
  hue,
  onSelect,
  disabled = false,
  preview = false,
  wide = false,
}: {
  readonly hue: number;
  readonly onSelect: (hue: number) => void;
  readonly disabled?: boolean;
  /** Shows the pointed-at character large, for places that have no portrait of their own. */
  readonly preview?: boolean;
  /** Spreads over a form as wide as a dialog. */
  readonly wide?: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [previewHue, setPreviewHue] = useState<number | null>(null);
  const current = botCharacter(hue);
  const shown = botCharacter(previewHue ?? hue);
  return (
    <div
      role="group"
      aria-label={gt`Bot character`}
      className="flex w-full min-w-0 flex-col items-center gap-3"
      onPointerLeave={() => setPreviewHue(null)}
      onBlur={() => setPreviewHue(null)}
    >
      {preview ? (
        <div className="flex flex-col items-center gap-1">
          <span key={shown.hue} className="origin-bottom motion-safe:animate-hop">
            <BotAvatar hue={shown.hue} className="size-[clamp(6rem,20dvh,9rem)]" large />
          </span>
          <span className="text-sm font-medium">{resolve(shown.label)}</span>
        </div>
      ) : null}
      <div
        className={cn(
          "grid w-full gap-0.5",
          wide ? "grid-cols-7 sm:grid-cols-11" : "max-w-80 grid-cols-7 pointer-coarse:grid-cols-5",
        )}
      >
        {botCharacters.map((character) => {
          const selected = character === current;
          return (
            <button
              key={character.hue}
              type="button"
              aria-label={resolve(character.label)}
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => onSelect(character.hue)}
              onPointerEnter={(event) => {
                if (preview && event.pointerType === "mouse") setPreviewHue(character.hue);
              }}
              onFocus={(event) => {
                if (preview && event.currentTarget.matches(":focus-visible")) {
                  setPreviewHue(character.hue);
                }
              }}
              className="glass-cell group/character flex aspect-square min-w-0 cursor-pointer items-center justify-center rounded-lg outline-hidden transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-64 motion-reduce:transition-none"
            >
              <span
                className={cn(
                  "flex transition-[scale] duration-350 ease-spring-pop motion-reduce:transition-none",
                  selected
                    ? "scale-110"
                    : "motion-safe:group-hover/character:scale-112 motion-safe:group-focus-visible/character:scale-112",
                )}
              >
                <BotAvatar hue={character.hue} className="size-8" still={!selected} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
