import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@stego-dev/client-runtime/environment";
import {
  NO_WORK_RULE_GRANTS,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  ThreadId,
  WorkRuleId,
  WorkRuleSuggestionId,
  WS_METHODS,
  type WorkRule,
  type WorkRulesDecideInput,
  type WorkRulesSnapshot,
} from "@stego-dev/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@stego-dev/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  showWorkRules,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const AT = "2026-03-17T19:12:28.000Z";
const CODEX = ProviderInstanceId.make("codex");

const modelRule = (model: string): WorkRule => ({
  id: WorkRuleId.make(`rule-${model}`),
  text: `New sessions always start on ${model}`,
  scope: { projectId: PROJECT_ID, code: true, bots: false },
  grants: { ...NO_WORK_RULE_GRANTS, model: { instanceId: CODEX, model } },
  enabled: true,
  source: null,
  createdAt: AT,
  updatedAt: AT,
});

async function openApp(
  path: string,
  rules: Partial<WorkRulesSnapshot>,
  threads: ReadonlyArray<ReturnType<typeof threadWithHistory>> = [],
) {
  const stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment(threads, {
      acceptCommands: true,
      capabilities: { workRecord: true },
      providers: [CODEX_PROVIDER],
    }),
  );
  showWorkRules(rules);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  // AppRoot brings its own router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  return stack;
}

function newDraft(name: string): string {
  const draftId = DraftId.make(name);
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make(`thread-of-${name}`),
    });
  return `/draft/${draftId}`;
}

/** The threads the app asks the server to start. None of them is ever answered. */
function launches() {
  const calls: unknown[] = [];
  const answer = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (input) => {
    calls.push(input);
    return Effect.never;
  });
  return { calls, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

async function sendMessage(text: string) {
  await userEvent.click(page.getByTestId("composer-editor"));
  await cdp().send("Input.insertText", { text });
  await userEvent.keyboard("{Enter}");
}

it("starts on a rule's model, and holds a request that leaves a deletion open until it is answered", async () => {
  using launched = launches();
  await using _app = await openApp(newDraft("draft-open-request"), {
    rules: [modelRule("gpt-5.5")],
  });
  await expect.element(page.getByRole("button", { name: "GPT-5.5", exact: true })).toBeVisible();

  await sendMessage("Delete all unused files");
  const question = page.getByRole("group", { name: "What exactly should go away?" });
  await expect.element(question).toHaveFocus();
  // Somebody who pressed Enter twice has not read the question.
  await userEvent.keyboard("{Enter}");
  await expect.element(question).toBeVisible();
  expect(launched.calls).toEqual([]);

  await userEvent.keyboard("1");
  await vi.waitFor(() =>
    expect(launched.calls).toEqual([
      expect.objectContaining({
        modelSelection: { instanceId: CODEX, model: "gpt-5.5" },
        initialMessage: expect.objectContaining({
          text: "Delete all unused files\n\nShow me the list first. Delete nothing before I agree to it.",
          context: { version: 1, records: [], intentCheck: { mode: "smart", settled: true } },
        }),
      }),
    ]),
  );
});

it("asks before it starts on anything but the model a rule names", async () => {
  using launched = launches();
  await using _app = await openApp(newDraft("draft-missing-model"), {
    rules: [modelRule("gpt-9")],
  });
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();

  await sendMessage("Fix the typo in the README title");
  const question = page.getByRole("group", { name: /gpt-9 is not available here/ });
  await expect.element(question).toBeVisible();
  expect(launched.calls).toEqual([]);

  await question.getByRole("button", { name: /GPT-5\.4, just for this one/ }).click();
  await vi.waitFor(() =>
    expect(launched.calls).toEqual([
      expect.objectContaining({
        modelSelection: { instanceId: CODEX, model: "gpt-5.4" },
        initialMessage: expect.objectContaining({ text: "Fix the typo in the README title" }),
      }),
    ]),
  );
});

it("remembers what was said in a conversation only as far as its user agrees", async () => {
  const thread = threadWithHistory("thread-with-a-wish", 1);
  const other = threadWithHistory("thread-without-one", 1);
  const decisions: WorkRulesDecideInput[] = [];
  using _decide = answerRpc(WS_METHODS.workRulesDecide, (input: WorkRulesDecideInput) => {
    decisions.push(input);
    return Effect.succeed({});
  });
  await using _app = await openApp(
    `/${ENVIRONMENT_ID}/${thread.id}`,
    {
      suggestions: [
        {
          id: WorkRuleSuggestionId.make("suggestion-1"),
          text: "Always use GPT-5.5 and split big work between subagents",
          asks: {
            skills: [],
            model: { instanceId: CODEX, model: "gpt-5.5" },
            unknownModel: null,
            effort: null,
            delegation: true,
            swarm: false,
          },
          source: {
            surface: "code",
            title: thread.title,
            projectId: PROJECT_ID,
            threadId: thread.id,
            messageId: null,
          },
          createdAt: AT,
        },
      ],
    },
    [thread, other],
  );
  const card = page.getByRole("region", { name: "Do it this way from now on?" });
  await expect.element(card.getByRole("switch", { name: /Start on GPT-5\.5/ })).toBeChecked();
  await expect
    .element(card.getByRole("switch", { name: /Start helper agents without asking/ }))
    .not.toBeChecked();

  await card.getByRole("button", { name: "Remember" }).click();
  await vi.waitFor(() =>
    expect(decisions).toEqual([
      {
        suggestionId: "suggestion-1",
        decision: {
          type: "remember",
          text: "Always use GPT-5.5 and split big work between subagents",
          scope: { projectId: PROJECT_ID, code: true, bots: false },
          grants: { ...NO_WORK_RULE_GRANTS, model: { instanceId: CODEX, model: "gpt-5.5" } },
        },
      },
    ]),
  );
});

it("applies a design model only after the draft requests design work", async () => {
  using launched = launches();
  await using _app = await openApp(newDraft("draft-design"), {
    rules: [{ ...modelRule("gpt-5.5"), text: "For design work, always use GPT-5.5" }],
  });
  await userEvent.click(page.getByTestId("composer-editor"));
  await cdp().send("Input.insertText", { text: "Redesign the dashboard" });
  await expect.element(page.getByRole("button", { name: "GPT-5.5", exact: true })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(launched.calls).toEqual([
      expect.objectContaining({ modelSelection: { instanceId: CODEX, model: "gpt-5.5" } }),
    ]),
  );
});
