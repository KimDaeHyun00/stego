import type { ContextWindowSnapshot } from "@stego-dev/client-runtime/state/context-window";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerContextRing } from "./ComposerContextRing";

function makeUsage(overrides: Partial<ContextWindowSnapshot> = {}): ContextWindowSnapshot {
  return {
    usedTokens: 160_000,
    totalProcessedTokens: null,
    maxTokens: 1_000_000,
    remainingTokens: 840_000,
    usedPercentage: 16,
    remainingPercentage: 84,
    inputTokens: 150_000,
    cachedInputTokens: 100_000,
    outputTokens: 10_000,
    reasoningOutputTokens: 0,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: true,
    autoCompactThreshold: null,
    cost: null,
    updatedAt: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

describe("ComposerContextRing", () => {
  it("opens usage popover against effective auto-compact limit and runs compact/reset actions", async () => {
    const onCompact = vi.fn();
    const onResetContext = vi.fn();

    const screen = await render(
      <ComposerContextRing
        usage={makeUsage()}
        effectiveAutoCompactLimit={200_000}
        canCompact
        onCompact={onCompact}
        canResetContext
        onResetContext={onResetContext}
      />,
    );

    try {
      const trigger = page.getByRole("button", { name: /Context:.*80% used/i });
      await expect.element(trigger).toBeVisible();
      await userEvent.click(trigger);

      await expect.element(page.getByText("Context window")).toBeVisible();
      await expect.element(page.getByText(/200,000/)).toBeVisible();

      await userEvent.click(page.getByRole("button", { name: "Compact now" }));
      expect(onCompact).toHaveBeenCalledTimes(1);

      await userEvent.click(trigger);
      await userEvent.click(page.getByRole("button", { name: "Fresh thread" }));
      expect(onResetContext).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
    }
  });

  it("renders nothing when no context snapshot is available yet", async () => {
    const screen = await render(<ComposerContextRing usage={null} />);
    try {
      await expect.element(page.getByRole("button")).not.toBeInTheDocument();
    } finally {
      await screen.unmount();
    }
  });
});
