import { createMemoryHistory } from "@tanstack/react-router";
import { NO_WORK_RULE_GRANTS, WorkRuleId, WS_METHODS, type WorkRule } from "@stego-dev/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@stego-dev/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// A switch has no size of its own without the styles, so nothing could click it.
import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The chat behind the settings loads ChatView lazily, and its first transform (React Compiler
// over ~4k lines) takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  installFakeEnvironment,
  showWorkRules,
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

const rule: WorkRule = {
  id: WorkRuleId.make("rule-1"),
  text: "Write commit messages in Korean",
  scope: { projectId: null, code: true, bots: true },
  grants: NO_WORK_RULE_GRANTS,
  enabled: true,
  source: null,
  createdAt: AT,
  updatedAt: AT,
};

it("turns a rule off at once, and deletes it only after its user says so", async () => {
  const calls: Array<{ readonly method: string; readonly input: unknown }> = [];
  using _environment = installFakeEnvironment([], { capabilities: { workRecord: true } });
  using _update = answerRpc(WS_METHODS.workRulesUpdate, (input) => {
    calls.push({ method: "update", input });
    const stopped = { ...rule, enabled: false };
    showWorkRules({ rules: [stopped] });
    return Effect.succeed(stopped);
  });
  using _delete = answerRpc(WS_METHODS.workRulesDelete, (input) => {
    calls.push({ method: "delete", input });
    showWorkRules({});
    return Effect.succeed({});
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  showWorkRules({ rules: [rule] });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/settings/work-rules"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const follow = page.getByRole("switch", {
    name: "Follow this rule: Write commit messages in Korean",
  });
  await expect.element(follow).toBeChecked();
  await follow.click();
  await expect.element(follow).not.toBeChecked();
  await expect.element(follow).toBeEnabled();

  const askToDelete = async () => {
    await page.getByRole("button", { name: /More actions for this rule/ }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
  };
  const dialog = page.getByRole("alertdialog");
  await askToDelete();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await askToDelete();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect.element(page.getByText("No rules yet")).toBeVisible();
  expect(calls).toEqual([
    { method: "update", input: { id: "rule-1", enabled: false } },
    { method: "delete", input: { id: "rule-1" } },
  ]);
});
