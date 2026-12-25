import type { ScopedThreadRef } from "@stego-dev/contracts";
import { createContext, use, type ComponentProps } from "react";

import ChatMarkdown from "../ChatMarkdown";

/** The thread and folder a bot's files are read from, or null where no panel can show them. */
export const BotFilesContext = createContext<{
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
} | null>(null);

/** What a bot wrote. The files, pictures and addresses it names open in its right panel. */
export function BotMarkdown(props: Omit<ComponentProps<typeof ChatMarkdown>, "cwd" | "threadRef">) {
  const files = use(BotFilesContext);
  return <ChatMarkdown {...props} cwd={files?.cwd} threadRef={files?.threadRef} />;
}
