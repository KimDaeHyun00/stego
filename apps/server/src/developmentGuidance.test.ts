import { describe, expect, it } from "vite-plus/test";

import {
  codingGuidance,
  developmentContextParts,
  makeGuidanceLedger,
} from "./developmentGuidance.ts";

const skills = [
  "frontend-design",
  "pstack:tdd",
  "pstack:blast-radius",
  "ios-hig-design",
  "mobile-android-design",
].map((name) => ({ name }));
const context = (prompt: string) => developmentContextParts(prompt, { skills }).join("\n");

describe("developmentContextParts", () => {
  it.each([
    ["대시보드에 버튼을 추가해줘", "frontend-design"],
    ["Fix a crash in the API", "pstack:tdd"],
    ["로그인 버그 수정하고 끝나면 알려줘", "make it fail first"],
    ["사이드바 화면이 왜 깨지는지 설명하고 고쳐줘", "frontend-design"],
    ["성능 최적화해줘", "measure the same way again"],
    ["Refactor the parser", "pstack:blast-radius"],
    ["Android 앱 만들어줘", "mobile-android-design"],
    ["Build an iOS app", "ios-hig-design"],
    ["Implement the backend endpoint", "error propagation"],
    ["결제 기능 구현해줘", "PONYTAIL MODE ACTIVE"],
    ["이 부분 수정해줘야 할 것 같은데", "PONYTAIL MODE ACTIVE"],
    ["이메일 발송 서버 코드를 수정해줘", "PONYTAIL MODE ACTIVE"],
    ["검색 기능 코드 작성해줘", "PONYTAIL MODE ACTIVE"],
    ["Add dark mode", "PONYTAIL MODE ACTIVE"],
  ])("guides %s", (prompt, expected) => {
    expect(context(prompt)).toContain(expected);
  });

  it.each([
    "/plan build an app",
    "화면 수정 방법만 알려줘",
    "코드 수정하지 말고 버그 원인만 찾아줘",
    "Compare UI performance",
    "Show me the server logs",
    "안녕하세요",
    "Write a poem",
    "이메일 문구 만들어줘",
    "버그가 왜 생기는지 알려줘",
  ])("leaves %s alone", (prompt) => {
    expect(context(prompt)).toBe("");
  });

  it("names only skills the agent has, and never the other platform's", () => {
    expect(developmentContextParts("Build a dashboard").join("\n")).not.toContain(
      "frontend-design",
    );
    expect(context("Build an Android app")).not.toContain("ios-hig-design");
    expect(codingGuidance("Build a dashboard SECRET_EXAMPLE", { skills })).not.toContain(
      "SECRET_EXAMPLE",
    );
  });

  it.each([
    "Fix the Android login button",
    "브라우저 열지 말고 화면 수정해줘",
    "Fix the sidebar without a browser",
  ])("skips automatic preview for %s", (prompt) => {
    expect(developmentContextParts(prompt, { visualChecks: true }).join("\n")).not.toContain(
      "preview_open",
    );
  });

  it("uses the official Full rules once per session and honors both setting changes", () => {
    const ledger = makeGuidanceLedger();
    const session = { threadId: "plugin", nativeId: "s" };
    const turn = (ordinal: number, on?: boolean) => {
      const parts = developmentContextParts("Fix the sidebar", {
        ponytail: on,
        playbook: on,
        visualChecks: true,
      });
      const sent = ledger.unsent(session, ordinal, parts);
      ledger.sent(session, ordinal, sent);
      return sent.join("\n");
    };
    const first = turn(1);
    expect(first).toContain("level: full");
    expect(first).toContain("## Before you write");
    expect(first).toContain("## How to work");
    expect(first).toContain("preview_snapshot");
    expect(first).not.toContain("Active for the whole session");
    expect(first).not.toContain("## Writing code");
    expect(turn(2)).not.toMatch(/PONYTAIL MODE ACTIVE|## How to work/);
    const off = turn(3, false);
    expect(off).toContain("## Writing code");
    expect(off).not.toContain("## How to work");
    const on = turn(4, true);
    expect(on).toContain("PONYTAIL MODE ACTIVE");
    expect(on).toContain("## How to work");
    expect(on).toContain("second look");
  });

  it("leaves the second look and the report to the agent the user talks to", () => {
    const task = "Fix the parser crash";
    expect(codingGuidance(task)).toContain("second look");
    const helper = codingGuidance(task, { helper: true });
    expect(helper).toContain("## How to work");
    expect(helper).not.toContain("second look");
    // The playbook has an order for this kind of job already.
    expect(helper).not.toContain("Reproduce the failure");
    expect(codingGuidance(task, { playbook: false })).toContain("Reproduce the failure");
  });

  it("asks for the browser only when the user turned visual checks on", () => {
    expect(codingGuidance("Build a dashboard")).toContain("Do not open a browser unasked");
    const checked = codingGuidance("Build a dashboard", { visualChecks: true });
    expect(checked).toContain("open=false");
    expect(checked).not.toContain("Do not open a browser unasked");
    expect(codingGuidance("Fix the parser crash", { visualChecks: true })).not.toContain("preview");
  });
});

describe("makeGuidanceLedger", () => {
  it("keeps visual checks scoped to each UI edit and honors setting changes", () => {
    const ledger = makeGuidanceLedger();
    const session = { threadId: "a", nativeId: "n" };
    const turn = (ordinal: number, visualChecks: boolean) => {
      const parts = developmentContextParts("웹페이지 수정해줘", { visualChecks });
      const next = ledger.unsent(session, ordinal, parts);
      ledger.sent(session, ordinal, next);
      return next.join("\n");
    };
    expect(turn(1, false)).toContain("Do not open");
    expect(turn(2, true)).toContain("preview_snapshot");
    expect(turn(3, true)).toContain("networkEntries");
    expect(turn(4, false)).toContain("Do not open");
    expect(turn(5, false)).toBe("");
  });

  it("sends each part once per native session and again after many runs", () => {
    const ledger = makeGuidanceLedger();
    const first = { threadId: "a", nativeId: undefined };
    expect(ledger.unsent(first, 1, ["rules", "ui"])).toEqual(["rules", "ui"]);
    ledger.sent(first, 1, ["rules", "ui"]);
    const known = { threadId: "a", nativeId: "n1" };
    expect(ledger.unsent(known, 2, ["rules", "bug"])).toEqual(["bug"]);
    ledger.sent(known, 2, ["bug"]);
    expect(ledger.unsent(known, 11, ["rules", "bug"])).toEqual(["rules"]);
    expect(ledger.unsent({ threadId: "a", nativeId: "n2" }, 3, ["bug"])).toEqual(["bug"]);
    expect(ledger.unsent({ threadId: "b", nativeId: "n1" }, 3, ["bug"])).toEqual(["bug"]);
  });
});
