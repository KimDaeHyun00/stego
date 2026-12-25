import {
  BotId,
  ChatAttachmentId,
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
} from "@stego-dev/contracts";
import { use } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import {
  botPanelRef,
  hostRightPanel,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
import { BotFilesContext, BotMarkdown, BotTaskFiles } from "./BotFiles";
import { StoredAttachments } from "./BotMessageAttachments";

vi.mock("~/state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/entities")>()),
  useQuietThreadShell: (ref: ScopedThreadRef | null) =>
    ref?.threadId === "thread-before-the-move" ? { projectId: "project-old" } : null,
  useProject: (ref: { readonly projectId: string } | null) =>
    ref === null ? null : { workspaceRoot: "C:/work/old" },
}));

const environmentId = EnvironmentId.make("env-test");
const threadRef: ScopedThreadRef = { environmentId, threadId: ThreadId.make("thread-work") };
const panelRef = botPanelRef(environmentId, BotId.make("bot-test"));

const openTab = () =>
  selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, panelRef);

describe("files in a bot's messages", () => {
  it("open in the bot's own panel, whichever of its threads wrote them", async () => {
    using stack = new DisposableStack();
    stack.defer(hostRightPanel(threadRef, panelRef));
    stack.defer(() => useRightPanelStore.setState({ byThreadKey: {} }));
    await using screen = await render(
      <BotFilesContext value={{ threadRef, cwd: "C:/work/site" }}>
        <BotMarkdown text={"Done: `C:\\Temp\\shot.png`"} />
        <StoredAttachments
          attachments={[
            {
              type: "file",
              id: ChatAttachmentId.make("attachment-brief"),
              name: "brief.pdf",
              mimeType: "application/pdf",
              sizeBytes: 1,
            },
          ]}
          environmentId={environmentId}
        />
      </BotFilesContext>,
    );

    await screen.getByRole("link", { name: /shot\.png/ }).click();
    await vi.waitFor(() =>
      expect(openTab()).toMatchObject({ kind: "file", relativePath: "C:\\Temp\\shot.png" }),
    );

    await screen.getByRole("button", { name: "Open brief.pdf" }).click();
    expect(openTab()).toMatchObject({ attachment: { id: "attachment-brief" } });
  });

  it("are looked up where the work was done, also once the bot has moved", async () => {
    const Folder = () => <p>{use(BotFilesContext)?.cwd}</p>;
    await using screen = await render(
      <BotFilesContext value={{ threadRef, cwd: "C:/work/new" }}>
        {["thread-before-the-move", "thread-work"].map((id) => (
          <BotTaskFiles key={id} environmentId={environmentId} threadId={ThreadId.make(id)}>
            <Folder />
          </BotTaskFiles>
        ))}
      </BotFilesContext>,
    );
    expect(screen.container.textContent).toBe("C:/work/oldC:/work/new");
  });

  it("stay text with a copy menu where the page has no panel", async () => {
    await using screen = await render(<BotMarkdown text={"Done: `C:\\Temp\\shot.png`"} />);
    await expect.element(screen.getByRole("button", { name: /shot\.png/ })).toBeVisible();
    expect(screen.getByRole("link").query()).toBeNull();
  });
});
