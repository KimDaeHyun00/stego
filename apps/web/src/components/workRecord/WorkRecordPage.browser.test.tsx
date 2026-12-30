import { createMemoryHistory } from "@tanstack/react-router";
import {
  BotId,
  BotTaskId,
  MessageId,
  NodeId,
  PlanId,
  WorkLinkId,
  WS_METHODS,
  type WorkSource,
} from "@stego-dev/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@stego-dev/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const AT = "2026-03-17T19:12:28.000Z";

it("leads from work, and from every time a link was given, back to where it was said", async () => {
  await page.viewport(430, 860);
  const thread = threadWithHistory("thread-with-work", 1);
  const run = thread.runs[0]!;
  const nodeId = NodeId.make("node:sidebar");
  const said: WorkSource = {
    surface: "code",
    title: "Sidebar",
    projectId: PROJECT_ID,
    threadId: thread.id,
    messageId: MessageId.make("message-1"),
  };
  const saidToBot: WorkSource = {
    surface: "bot",
    title: "Ada",
    projectId: PROJECT_ID,
    threadId: null,
    messageId: null,
    botId: BotId.make("bot-ada"),
    botTaskId: BotTaskId.make("task-1"),
  };
  using _environment = installFakeEnvironment(
    [
      {
        ...thread,
        runs: [{ ...run, rootNodeId: nodeId }],
        plans: [
          {
            id: PlanId.make("plan:sidebar"),
            kind: "todo_list",
            runId: run.id,
            threadId: thread.id,
            nodeId,
            status: "completed",
            steps: [{ id: "1", text: "Check sidebar width", status: "completed" }],
          },
        ],
      },
    ],
    { capabilities: { workRecord: true } },
  );
  using _log = answerRpc(WS_METHODS.workLogSubscribe, () =>
    Stream.concat(
      Stream.succeed({
        hasMore: false,
        items: [
          {
            id: "work-1",
            state: "failed",
            verified: false,
            instruction: "Fix the sidebar width",
            steps: [
              { id: "1", text: "Inspect the layout", status: "completed" },
              { id: "2", text: "Check narrow screens", status: "pending" },
            ],
            summary: "The build failed.",
            followUps: 0,
            source: said,
            requestedAt: AT,
            finishedAt: AT,
          },
        ],
      }),
      Stream.never,
    ),
  );
  using _links = answerRpc(WS_METHODS.workLinksList, () =>
    Effect.succeed({
      total: 1,
      hiddenCount: 0,
      links: [
        {
          id: WorkLinkId.make("link-1"),
          url: "https://github.com/example/skills",
          name: "example/skills",
          about: null,
          kind: "repository",
          sources: [
            { ...said, givenAt: AT, excerpt: "Use this one" },
            { ...saidToBot, givenAt: AT, excerpt: "Look at this" },
          ],
        },
      ],
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/work-record"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  // Where an entry covers the list, Escape goes back to the list and not out of the window.
  const row = page.getByRole("button", { name: /Inspect the layout.*Failed.*The build failed/ });
  await row.click();
  await expect.element(page.getByText("Fix the sidebar width")).toBeVisible();
  await expect.element(page.getByText(/Check narrow screens/)).toBeVisible();
  await expect.element(row).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(row).toBeVisible();

  // Beside the list the newest entry is open without being asked for.
  await page.viewport(1500, 900);
  await expect.element(page.getByText("Fix the sidebar width")).toBeVisible();
  await page.getByRole("button", { name: "Open conversation" }).click();
  await expect.element(page.getByText("Answer 0 for thread-with-work.")).toBeVisible();

  await expect
    .element(page.getByRole("progressbar", { name: "Tasks" }))
    .toHaveAttribute("aria-valuenow", "1");
  await expect.element(page.getByText(/Check sidebar width/)).toBeVisible();
  await router.navigate({ to: "/work-record", search: { tab: "links" } });
  await expect.element(page.getByText("“Use this one”")).toBeVisible();
  await page.getByRole("button", { name: "Shared 2 times" }).click();
  await page.getByRole("button", { name: /Look at this/ }).click();
  await expect
    .poll(() => router.state.location)
    .toMatchObject({
      pathname: "/bots",
      search: { environment: ENVIRONMENT_ID, bot: "bot-ada", task: "task-1" },
    });
});
