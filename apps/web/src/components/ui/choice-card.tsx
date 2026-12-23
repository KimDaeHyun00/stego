import { mergeProps } from "@base-ui/react/merge-props";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { CheckIcon } from "lucide-react";
import type * as React from "react";

import { cn } from "~/lib/utils";

/**
 * One of a few things to pick, as a card. It takes its look from its own `aria-checked` or
 * `aria-pressed`, or from the checkbox inside it, so no call site draws the picked state.
 */
const choiceCardVariants = cva(
  "group/choice relative flex min-w-0 cursor-pointer text-sm text-foreground outline-none transition-[background-color,border-color] duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-64 has-[>[data-disabled]]:cursor-not-allowed data-disabled:cursor-not-allowed data-disabled:opacity-64 motion-reduce:transition-none",
  {
    defaultVariants: { layout: "row" },
    variants: {
      layout: {
        /** An icon, the name with a line about it, and the mark at the end. */
        row: "glass-choice w-full items-center gap-3 rounded-xl px-3 py-2.5 text-start",
        /** A picture over its name, for a grid. */
        tile: "glass-choice flex-col items-center gap-2 rounded-xl p-2.5 text-center",
        /** A line of a long list, flat until it is picked. */
        line: "glass-cell w-full items-center gap-2.5 rounded-lg px-2 py-1 text-start",
      },
    },
  },
);

/** A button with `aria-pressed`. `render` makes it something else, such as a `label`. */
function ChoiceCard({
  className,
  layout,
  render,
  ...props
}: useRender.ComponentProps<"button"> & VariantProps<typeof choiceCardVariants>) {
  const defaultProps = {
    className: cn(choiceCardVariants({ layout }), className),
    "data-slot": "choice-card",
    type: render ? undefined : ("button" as const),
  };
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

/** The cards of which one is picked. They stack; give it columns to set them side by side. */
function RadioCards({
  className,
  ...props
}: Omit<RadioGroupPrimitive.Props, "className"> & { className?: string }) {
  return (
    <RadioGroupPrimitive
      className={cn("grid grid-cols-1 gap-2", className)}
      data-slot="radio-group"
      {...props}
    />
  );
}

/** One of the `RadioCards`. */
function RadioCard({
  className,
  layout,
  ...props
}: Omit<RadioPrimitive.Root.Props, "className"> &
  VariantProps<typeof choiceCardVariants> & { className?: string }) {
  return (
    <RadioPrimitive.Root
      className={cn(choiceCardVariants({ layout }), className)}
      data-slot="choice-card"
      {...props}
    />
  );
}

function ChoiceCardText({
  title,
  detail,
}: {
  readonly title: React.ReactNode;
  readonly detail?: React.ReactNode;
}) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block font-medium wrap-anywhere">{title}</span>
      {detail === null || detail === undefined ? null : (
        <span className="mt-0.5 block text-xs leading-4 wrap-anywhere text-muted-foreground">
          {detail}
        </span>
      )}
    </span>
  );
}

/** A ring that fills once its card is the picked one. */
function ChoiceCardMark() {
  return (
    <span
      aria-hidden
      className="grid size-4 shrink-0 place-items-center rounded-full border border-foreground/30 transition-[background-color,border-color] duration-150 group-aria-checked/choice:border-primary group-aria-checked/choice:bg-primary group-aria-pressed/choice:border-primary group-aria-pressed/choice:bg-primary motion-reduce:transition-none"
    >
      <CheckIcon
        strokeWidth={3}
        className="size-2.5 scale-50 text-primary-glyph opacity-0 transition-[scale,opacity] duration-200 ease-spring-pop group-aria-checked/choice:scale-100 group-aria-checked/choice:opacity-100 group-aria-pressed/choice:scale-100 group-aria-pressed/choice:opacity-100 motion-reduce:transition-none"
      />
    </span>
  );
}

export { ChoiceCard, ChoiceCardMark, ChoiceCardText, RadioCard, RadioCards };
