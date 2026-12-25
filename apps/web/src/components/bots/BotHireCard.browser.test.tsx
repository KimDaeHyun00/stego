import {
  type Bot,
  type BotHire,
  type BotHireMember,
  BotId,
  BotSuggestionId,
  BotTaskId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
} from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { BotHireCard } from "./BotHireCard";

const environmentId = EnvironmentId.make("env-test");
const shop = ProjectId.make("project-shop");
const blog = ProjectId.make("project-blog");
const suggestionId = BotSuggestionId.make("proposal-team");

const state = vi.hoisted(() => ({
  answers: [] as Array<readonly [answer: string, input: unknown]>,
}));

vi.mock("~/state/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/server")>();
  return {
    ...original,
    serverEnvironment: {
      ...original.serverEnvironment,
      startBotSuggestion: "start",
      dismissBotSuggestion: "dismiss",
    },
  };
});

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand:
    (answer: string) =>
    async ({ input }: { readonly input: unknown }) => {
      state.answers.push([answer, input]);
      return { _tag: "Success", value: undefined };
    },
}));

vi.mock("~/state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/entities")>()),
  useProjects: () => [
    { id: "project-shop", environmentId: "env-test", title: "Shop" },
    { id: "project-blog", environmentId: "env-test", title: "Blog" },
  ],
  useQuietThreadShell: () => null,
}));

vi.mock("~/hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@stego-dev/contracts/settings");
  return {
    useClientSettings: <T,>(selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => T) =>
      selector ? selector(DEFAULT_CLIENT_SETTINGS) : DEFAULT_CLIENT_SETTINGS,
    useEnvironmentSettings: () => ({ providerPools: {}, providerInstances: {} }),
  };
});

vi.mock("./BotModelPicker", () => ({ BotModelPicker: () => null }));

const member = (name: string, projectId: ProjectId): BotHireMember => ({
  name,
  purpose: `What ${name} does.`,
  projectId,
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  soul: `# ${name}\nHow ${name} works.`,
  reason: "It is quick.",
  avatarHue: 200,
});
const mina = member("Mina", shop);
const nuri = member("Nuri", shop);
const dan = member("Dan", blog);

const chief = {
  id: BotId.make("bot-chief"),
  name: "Ada",
  role: "chief",
  projectId: ProjectId.make("project-private"),
  archivedAt: null,
} as Bot;

const card = (hire: Partial<BotHire>) => {
  state.answers = [];
  return (
    <BotHireCard
      environmentId={environmentId}
      request={{
        id: suggestionId,
        botId: chief.id,
        title: "Mina, Nuri, Dan",
        why: "Both projects have nobody.",
        ask: "Yes, add them.",
        link: null,
        hire: {
          name: "Mina",
          purpose: "What Mina does.",
          projectId: shop,
          modelSelection: null,
          forTaskId: BotTaskId.make("task-asking"),
          ...hire,
        },
        status: "pending",
        createdAt: "2026-01-01T00:00:00.000Z",
        decidedAt: null,
      }}
      bot={chief}
      bots={[chief]}
      canDecide
    />
  );
};

describe("BotHireCard", () => {
  it("creates exactly the team the owner left on the card", async () => {
    await using screen = await render(card({ members: [mina, nuri, dan] }));
    await expect.element(screen.getByRole("button", { name: /^Mina Captain/ })).toBeVisible();

    await expect.element(screen.getByText("Nothing is created until you approve.")).toBeVisible();
    await screen.getByRole("checkbox", { name: "Mina" }).click();
    await expect
      .element(screen.getByText("Your changes only apply if you approve here, not in the chat."))
      .toBeVisible();
    // Without its captain, the next one leads the project.
    await screen.getByRole("button", { name: /^Nuri Captain/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Nari");
    await dialog.getByRole("button", { name: "Edit" }).click();
    const soul = dialog.getByRole("textbox", { name: "Edit SOUL.md" });
    await expect.element(soul).toHaveValue("# Nari\nHow Nuri works.");
    await soul.fill("# Nari\nTries every change first.");
    await dialog.getByRole("button", { name: "Done" }).click();
    await screen.getByRole("button", { name: "Create 2 bots" }).click();

    expect(state.answers).toEqual([
      [
        "start",
        {
          id: suggestionId,
          members: [{ ...nuri, name: "Nari", soul: "# Nari\nTries every change first." }, dan],
          message: "Yes, but without Mina. Start the work. I changed Nuri.",
        },
      ],
    ]);
  });

  it("sends the owner's wish back to the bot instead of a refusal", async () => {
    await using screen = await render(card({ members: [mina, nuri, dan] }));
    await screen.getByRole("button", { name: "Ask for changes" }).click();
    await userEvent.type(
      screen.getByRole("textbox", { name: "What should be different?" }),
      "Without Nuri, please.{Enter}",
    );
    expect(state.answers).toEqual([
      ["dismiss", { id: suggestionId, message: "Without Nuri, please." }],
    ]);
  });

  it("only takes or leaves a request that names one bot and nothing more", async () => {
    await using screen = await render(card({}));
    await expect.element(screen.getByRole("checkbox")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: /^Mina Captain/ }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("textbox", { name: "Name" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Done" }).click();
    await screen.getByRole("button", { name: "Add bot" }).click();
    expect(state.answers).toMatchObject([
      ["start", { id: suggestionId, message: "Yes, add Mina. Go on with the work it is for." }],
    ]);
  });
});
