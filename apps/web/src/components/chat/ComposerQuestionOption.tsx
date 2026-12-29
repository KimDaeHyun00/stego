import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { CheckboxMark } from "../ui/checkbox";
import { Kbd } from "../ui/kbd";

/** One answer to a question that opens above a composer. The first nine also have their digit. */
export function ComposerQuestionOption({
  index,
  label,
  description,
  note,
  selected,
  multiSelect = false,
  disabled = false,
  className,
  onSelect,
}: {
  readonly index: number;
  readonly label: string;
  readonly description?: string | undefined;
  /** What Stego says about the answer, beside its name. */
  readonly note?: ReactNode;
  /** Left out where a pick answers at once, so nothing stays selected. */
  readonly selected?: boolean | undefined;
  readonly multiSelect?: boolean;
  readonly disabled?: boolean;
  readonly className?: string | undefined;
  readonly onSelect: () => void;
}) {
  const checked = selected === true;
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "group flex w-full items-start gap-2.5 rounded-md bg-transparent py-1.5 ps-2 text-start outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/25 sm:ps-1.5",
        checked ? "text-foreground" : "text-foreground/70 hover:bg-muted/30",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        className,
      )}
    >
      {/* The h-5 slots match the label's line box, so the indicator and shortcut stay on its first line. */}
      <span className="pointer-events-none flex h-5 shrink-0 items-center">
        {multiSelect ? (
          <CheckboxMark checked={checked} variant="contrast" />
        ) : (
          <OptionRadio checked={checked} />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium" dir={textDirection(label)}>
          {label}
          {note === undefined ? null : (
            <span className="ms-1.5 text-2xs font-normal text-muted-foreground">{note}</span>
          )}
        </span>
        {description && description !== label ? (
          <span className="text-secondary-label text-2xs" dir={textDirection(description)}>
            {description}
          </span>
        ) : null}
      </div>
      {index < 9 ? (
        <span className="flex h-5 w-7 shrink-0 items-center justify-center sm:w-6">
          <Kbd>{index + 1}</Kbd>
        </span>
      ) : null}
    </button>
  );
}

// Drawn with ui/radio-group's look instead of using its Radio: Radio only checks inside a
// RadioGroup, whose arrow keys select options and would trip the single-select auto-advance.
function OptionRadio({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-4.5 shrink-0 items-center justify-center rounded-full border border-foreground/55 bg-background not-dark:bg-clip-padding sm:size-4 dark:bg-input/32",
        checked ? "shadow-none" : "shadow-xs/5",
      )}
    >
      {checked ? (
        <span className="-inset-px absolute flex items-center justify-center rounded-full bg-primary before:size-2 before:rounded-full before:bg-primary-glyph sm:before:size-1.5" />
      ) : null}
    </span>
  );
}
