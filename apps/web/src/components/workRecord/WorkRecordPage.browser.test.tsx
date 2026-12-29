import { createMemoryHistory } from "@tanstack/react-router";
import {
  BotId,
  BotTaskId,
  MessageId,
  WorkLinkId,
  WS_METHODS,
  type WorkSource,
} from "@stego-dev/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@stego-dev/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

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
  const thread = threadWithHistory("thread-with-work", 1);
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
  using _environment = installFakeEnvironment([thread], { capabilities: { workRecord: true } });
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

  await page.getByRole("button", { name: /Fix the sidebar width.*Failed/ }).click();
  await expect.element(page.getByText("Answer 0 for thread-with-work.")).toBeVisible();

  await router.navigate({ to: "/work-record", search: { tab: "links" } });
  await page.getByRole("button", { name: "Shared 2 times" }).click();
  await page.getByRole("button", { name: /Look at this/ }).click();
  await expect
    .poll(() => router.state.location)
    .toMatchObject({
      pathname: "/bots",
      search: { environment: ENVIRONMENT_ID, bot: "bot-ada", task: "task-1" },
    });
});
