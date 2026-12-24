import { ThreadId } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { sidebarSubagentGroups, type SidebarSubagentView } from "./sidebarSubagents.logic";

const root = ThreadId.make("root");
const thread = (id: string, parent: string | null, working = false) =>
  makeThreadFixture({
    id: ThreadId.make(id),
    title: id,
    lineage: {
      rootThreadId: root,
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      relationshipToParent: parent === null ? null : "subagent",
    },
    ...(working ? { runtime: { status: "running", activeRunId: null } } : {}),
  } as Parameters<typeof makeThreadFixture>[0]);
const keyOf = (id: string) => `environment-test:${id}`;
const group = (
  threads: ReadonlyArray<ReturnType<typeof thread>>,
  view?: SidebarSubagentView,
  openKey: string | null = null,
) =>
  sidebarSubagentGroups({
    threads,
    openKey,
    views: new Map(view === undefined ? [] : [[keyOf("root"), view]]),
  }).get(keyOf("root"));

describe("sidebarSubagentGroups", () => {
  const done = [thread("root", null), thread("a", "root"), thread("b", "a")];

  it("folds finished subagents away and shows them while one works or is open", () => {
    expect(group(done)).toMatchObject({ count: 2, workingCount: 0, expanded: false, rows: [] });
    expect(group(done, undefined, keyOf("b"))?.rows.map(({ key }) => key)).toEqual([
      keyOf("a"),
      keyOf("b"),
    ]);
    const working = [thread("root", null), thread("a", "root"), thread("b", "a", true)];
    expect(group(working)).toMatchObject({ workingCount: 1, expanded: true });
    expect(group(working, "closed")?.rows).toEqual([]);
  });

  it("draws a line on every level that goes on below a row", () => {
    const rows = group([...done, thread("c", "root")], "open")?.rows ?? [];
    const rails = Object.fromEntries(rows.map(({ key, rails }) => [key, rails]));
    const [first, last] = rows.filter(({ rails }) => rails.length === 1);
    expect(rails[first!.key]).toEqual([true]);
    expect(rails[last!.key]).toEqual([false]);
    expect(rails[keyOf("b")]).toEqual([first!.key === keyOf("a"), false]);
  });

  it("keeps a working subagent in the short list of a large family", () => {
    const many = Array.from({ length: 8 }, (_, index) => thread(`s${index}`, "root"));
    const rows = (view: SidebarSubagentView) =>
      group([thread("root", null), ...many, thread("busy", "root", true)], view)?.rows ?? [];
    expect(rows("open")).toHaveLength(5);
    expect(rows("open")[0]?.key).toBe(keyOf("busy"));
    expect(rows("all")).toHaveLength(9);
  });
});
