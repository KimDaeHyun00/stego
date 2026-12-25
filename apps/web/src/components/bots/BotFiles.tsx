import { scopeProjectRef, scopeThreadRef } from "@stego-dev/client-runtime/environment";
import type { BotTask, EnvironmentId, ScopedThreadRef } from "@stego-dev/contracts";
import { createContext, use, type ComponentProps, type ReactNode } from "react";

import { useProject, useQuietThreadShell } from "~/state/entities";
import ChatMarkdown from "../ChatMarkdown";

/** The thread and folder a bot's files are read from, or null where no panel can show them. */
export const BotFilesContext = createContext<{
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
} | null>(null);

/** Reads the files one piece of work names from its own folder: the bot may have moved since. */
export function BotTaskFiles({
  environmentId,
  threadId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: BotTask["threadId"];
  readonly children: ReactNode;
}) {
  const files = use(BotFilesContext);
  const thread = useQuietThreadShell(
    threadId === null ? null : scopeThreadRef(environmentId, threadId),
  );
  const project = useProject(
    thread === null ? null : scopeProjectRef(environmentId, thread.projectId),
  );
  const cwd = thread?.worktreePath ?? project?.workspaceRoot;
  return (
    <BotFilesContext value={files === null || cwd === undefined ? files : { ...files, cwd }}>
      {children}
    </BotFilesContext>
  );
}

/** What a bot wrote. The files, pictures and addresses it names open in its right panel. */
export function BotMarkdown(props: Omit<ComponentProps<typeof ChatMarkdown>, "cwd" | "threadRef">) {
  const files = use(BotFilesContext);
  return <ChatMarkdown {...props} cwd={files?.cwd} threadRef={files?.threadRef} />;
}
