import { BotId, type Bot, type McpServerConfig } from "@stego-dev/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { MarketplaceBotAccess } from "./MarketplaceBotAccess";

const bot = (id: string, name: string) =>
  ({ id: BotId.make(id), name, avatarHue: 210, archivedAt: null }) as Bot;
const bots = [bot("bot-1", "Reviewer"), bot("bot-2", "Writer")];

function config(allowedBots: ReadonlyArray<BotId> | null): McpServerConfig {
  return {
    enabled: true,
    transport: { type: "http", url: "https://example.com/mcp", headers: [] },
    allowedBots,
  };
}

it("limits a server to the bots its owner picks", async () => {
  const onChange = vi.fn();
  const access = (allowedBots: ReadonlyArray<BotId> | null) => (
    <MarketplaceBotAccess
      serverName="wiki"
      config={config(allowedBots)}
      bots={bots}
      canChange
      pending={false}
      onChange={onChange}
    />
  );
  await using screen = await render(access(null));

  await userEvent.click(screen.getByRole("button", { name: "Choose which bots can use wiki" }));
  await userEvent.click(
    screen.getByRole("menuitemcheckbox", { name: "Limit access to selected bots" }),
  );
  expect(onChange).toHaveBeenLastCalledWith([]);

  await screen.rerender(access([]));
  await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Writer" }));
  expect(onChange).toHaveBeenLastCalledWith([bots[1]?.id]);
});
