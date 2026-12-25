import { EnvironmentId, ProviderInstanceId, ThreadId } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { previewThreads } from "../threadRowPreviewThreads.ts";
// Through the entry apps import, which evaluates threadListV2.ts before threadList.ts.
import { buildThreadListV2Items, buildThreadListV2ListItems } from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const [pinned, active, working, settledOpen, settledOther] = previewThreads({
  environmentId: EnvironmentId.make("environment-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
}).map((sample) => ({ ...sample.thread, pinnedAt: null, settledOverride: null }));

describe("buildThreadListV2Items", () => {
  it("starts each shelf where its rows begin and keeps the open thread under a collapsed one", () => {
    const threads = [
      { ...settledOther!, settledOverride: "settled" as const },
      working!,
      active!,
      { ...settledOpen!, settledOverride: "settled" as const },
      { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const layout = buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (thread) => thread.id === working!.id,
      workingShelfExpanded: true,
      settledShelfExpanded: false,
      selectedThreadKey: `${settledOpen!.environmentId}:${settledOpen!.id}`,
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant, item.pinned])).toEqual([
      [pinned!.id, "card", true],
      [active!.id, "card", false],
      [working!.id, "card", false],
      [settledOpen!.id, "slim", false],
    ]);
    expect(layout).toMatchObject({
      workingCount: 1,
      workingShelfHeaderIndex: 2,
      snoozedShelfHeaderIndex: null,
      settledCount: 2,
      settledShelfHeaderIndex: 3,
    });

    const rows = buildThreadListV2ListItems({
      ...layout,
      pendingTasks: [],
      workingShelfExpanded: true,
      settledShelfExpanded: false,
    });
    expect(rows.map((row) => (row.type === "v2-thread" ? row.item.thread.id : row.type))).toEqual([
      pinned!.id,
      active!.id,
      "v2-working-shelf",
      working!.id,
      "v2-settled-shelf",
      settledOpen!.id,
    ]);
  });

  it("lists nothing in a closed project folder, and the open thread past an open one's preview", () => {
    const layoutOf = (threadCount: number, collapsed: boolean) =>
      buildThreadListV2Items({
        threads: Array.from({ length: threadCount }, (_, index) => ({
          ...active!,
          id: ThreadId.make(`thread-${index}`),
          latestUserMessageAt: `2026-06-01T00:0${9 - index}:00.000Z`,
        })),
        environmentId: null,
        searchQuery: "",
        now: NOW,
        projectFolders: {
          groups: [{ key: "project", memberProjectRefs: [active!] }],
          collapsedKeys: new Set(collapsed ? ["project"] : []),
          showAllKeys: new Set(),
        },
        selectedThreadKey: `${active!.environmentId}:thread-${threadCount - 1}`,
      });

    const closed = layoutOf(1, true);
    expect(closed.items).toEqual([]);
    // The open thread asks for input, so the folder that hides it says so.
    expect(closed.projectFolders).toMatchObject([
      { rowCount: 0, hiddenCount: 1, dot: "attention" },
    ]);

    const open = layoutOf(8, false);
    expect(open.items.map((item) => item.thread.id)).toEqual(
      [0, 1, 2, 3, 4, 5, 7].map((index) => `thread-${index}`),
    );
    expect(open.projectFolders).toMatchObject([{ rowCount: 7, hiddenCount: 1 }]);
  });
});
