import {
  BotId,
  EnvironmentId,
  ProjectId,
  type Bot,
  type EnvironmentIdentificationMode,
} from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { BotsHome } from "./BotsHome";

const mocks = vi.hoisted(() => ({
  mode: "artwork" as EnvironmentIdentificationMode,
}));

vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  useEnvironmentIdentificationMode: () => mocks.mode,
}));
vi.mock("~/state/entities", () => ({
  useQuietThreadShells: () => [],
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (_command: unknown, options?: { readonly label?: string }) => async () => ({
    _tag: "Success",
    value:
      options?.label === "bots home usage board"
        ? { timeZone: "UTC", days: [], bots: [] }
        : undefined,
  }),
}));
vi.mock("~/state/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/server")>();
  const { Atom } = await import("effect/reactivity");
  const canEnqueue = Atom.make(true);
  return {
    ...original,
    serverEnvironment: {
      ...original.serverEnvironment,
      enqueueBotTask: {
        permissionAtom: () => canEnqueue,
      },
    },
  };
});

const environmentId = EnvironmentId.make("env-test");

function makeBot(): Bot {
  return {
    id: BotId.make("bot-alpha"),
    name: "Alpha",
    purpose: "Test assistant",
    avatarSeed: "bot-alpha",
    avatarHue: 210,
    projectId: ProjectId.make("project-test"),
    role: "teammate",
    modelSelection: null,
    planGate: false,
    reviewGate: false,
    runtimeMode: "full-access",
    lookAround: {
      enabled: false,
      every: "every-4h",
      weekdaysOnly: true,
      focus: "",
      lastRunAt: null,
      nextRunAt: null,
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
  };
}

function renderHome() {
  return render(
    <div className="flex min-h-screen flex-col">
      <BotsHome environmentId={environmentId} bots={[makeBot()]} tasks={[]} suggestions={[]} />
    </div>,
    { router: "/bots" },
  );
}

type Rgba = readonly [red: number, green: number, blue: number, alpha: number];

function readCssColor(color: string): Rgba {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) throw new Error("Could not create a color probe.");
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0, alpha = 255] = context.getImageData(0, 0, 1, 1).data;
  return [red, green, blue, alpha];
}

function compositeOver(foreground: Rgba, background: Rgba): Rgba {
  const alpha = foreground[3] / 255;
  return [
    foreground[0] * alpha + background[0] * (1 - alpha),
    foreground[1] * alpha + background[1] * (1 - alpha),
    foreground[2] * alpha + background[2] * (1 - alpha),
    255,
  ];
}

function relativeLuminance([red, green, blue]: Rgba): number {
  const channel = (value: number) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
}

function contrastRatio(foregroundColor: string, backgroundColor: string): number {
  const background = readCssColor(backgroundColor);
  const foreground = compositeOver(readCssColor(foregroundColor), background);
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
}

function measureCssLength(length: string): number {
  const probe = document.createElement("div");
  probe.style.height = length;
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  document.body.append(probe);
  try {
    return probe.getBoundingClientRect().height;
  } finally {
    probe.remove();
  }
}

describe("BotsHome", () => {
  it("keeps the default banner compact and legible at narrow widths", async () => {
    mocks.mode = "artwork";
    await page.viewport(320, 700);
    await using screen = await renderHome();

    const artwork = screen.container.querySelector<HTMLElement>('[data-stego-horizon="banner"]');
    const header = screen.container.querySelector<HTMLElement>("header");
    expect(artwork).not.toBeNull();
    expect(header).not.toBeNull();
    expect(header!.contains(artwork)).toBe(true);
    const narrowArtworkBox = artwork!.getBoundingClientRect();
    const headerBox = header!.getBoundingClientRect();
    expect(narrowArtworkBox.height).toBeLessThanOrEqual(headerBox.height * 0.55);

    const heading = screen.getByRole("heading", { name: "Bots" });
    const description = screen.getByText(/named teammates/);
    await expect.element(heading).toBeVisible();
    await expect.element(description).toBeVisible();

    const descriptionElement = description.element() as HTMLElement;
    const descriptionStyle = getComputedStyle(descriptionElement);
    expect(descriptionStyle.wordBreak).toBe("keep-all");
    expect(
      contrastRatio(descriptionStyle.color, getComputedStyle(header!).backgroundColor),
    ).toBeGreaterThanOrEqual(4.5);

    const content = header!.parentElement;
    const scroller = content?.parentElement;
    expect(scroller).not.toBeNull();
    const toolbarHeight = measureCssLength("var(--workspace-topbar-height)");
    expect(toolbarHeight).toBeGreaterThan(0);
    expect(Number.parseFloat(getComputedStyle(scroller!).paddingTop)).toBeCloseTo(toolbarHeight, 1);
    expect(Number.parseFloat(getComputedStyle(content!).paddingTop)).toBeCloseTo(24, 1);

    const headingBox = (heading.element() as HTMLElement).getBoundingClientRect();
    const descriptionBox = descriptionElement.getBoundingClientRect();
    expect(headerBox.left).toBeGreaterThanOrEqual(-1);
    expect(headerBox.right).toBeLessThanOrEqual(window.innerWidth + 1);
    expect(headerBox.height).toBeLessThanOrEqual(220);
    for (const box of [headingBox, descriptionBox]) {
      expect(box.left).toBeGreaterThanOrEqual(headerBox.left - 1);
      expect(box.right).toBeLessThanOrEqual(headerBox.right + 1);
      expect(box.top).toBeGreaterThanOrEqual(headerBox.top - 1);
      expect(box.bottom).toBeLessThanOrEqual(headerBox.bottom + 1);
    }
  });

  it("fills the heading with the banner at wider widths", async () => {
    mocks.mode = "artwork";
    await page.viewport(800, 700);
    await using screen = await renderHome();

    const artwork = screen.container.querySelector<HTMLElement>('[data-stego-horizon="banner"]');
    const header = screen.container.querySelector<HTMLElement>("header");
    expect(artwork).not.toBeNull();
    expect(header).not.toBeNull();
    const artworkBox = artwork!.getBoundingClientRect();
    const headerBox = header!.getBoundingClientRect();
    expect(Math.abs(artworkBox.width - headerBox.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(artworkBox.height - headerBox.height)).toBeLessThanOrEqual(2);
    const content = header!.parentElement!;
    const scroller = content.parentElement!;
    expect(Number.parseFloat(getComputedStyle(scroller).paddingTop)).toBeCloseTo(0, 1);
    expect(Number.parseFloat(getComputedStyle(content).paddingTop)).toBeCloseTo(40, 1);
  });

  it("omits the banner when artwork is disabled", async () => {
    mocks.mode = "none";
    await page.viewport(800, 700);
    await using screen = await renderHome();

    expect(screen.container.querySelector('[data-stego-horizon="banner"]')).toBeNull();
    await expect.element(screen.getByRole("heading", { name: "Bots" })).toBeVisible();
    await expect.element(screen.getByText(/named teammates/)).toBeVisible();
  });
});
