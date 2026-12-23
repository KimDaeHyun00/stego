import type * as React from "react";

import { cn } from "~/lib/utils";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./input-group";
import { Textarea, type TextareaProps } from "./textarea";

/**
 * Something to write for a bot or an agent, with what belongs to it in one box: a name on top, the
 * text, and a bar of choices under it. The shape of the chat's prompt, for forms.
 */
function PromptBox({
  className,
  ...props
}: Omit<React.ComponentProps<typeof InputGroup>, "variant">) {
  return (
    <InputGroup className={cn("flex-col has-[input]:**:[textarea]:pt-1", className)} {...props} />
  );
}

function PromptBoxName(props: Omit<React.ComponentProps<typeof InputGroupInput>, "className">) {
  return (
    <InputGroupInput
      autoComplete="off"
      className="font-medium **:[input]:h-auto **:[input]:pt-1.5"
      {...props}
    />
  );
}

/** Ctrl or Cmd with Enter hands the form in, the way it sends a message in a chat. */
function PromptBoxText({ onKeyDown, ...props }: Omit<TextareaProps, "className" | "unstyled">) {
  return (
    <Textarea
      unstyled
      dir="auto"
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || event.key !== "Enter") return;
        if (!(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.currentTarget.form?.requestSubmit();
      }}
      {...props}
    />
  );
}

function PromptBoxBar({
  className,
  ...props
}: Omit<React.ComponentProps<typeof InputGroupAddon>, "align" | "inset">) {
  return (
    <InputGroupAddon
      align="block-end"
      // Close to the edge, so the icons of its choices start right under the text.
      className={cn("min-w-0 flex-wrap gap-1 px-1 pb-1", className)}
      {...props}
    />
  );
}

export { PromptBox, PromptBoxBar, PromptBoxName, PromptBoxText };
