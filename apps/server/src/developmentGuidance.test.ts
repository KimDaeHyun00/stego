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
    ["로그인 버그 수정하고 끝나면 알려줘", "Reproduce the failure"],
    ["사이드바 화면이 왜 깨지는지 설명하고 고쳐줘", "frontend-design"],
    ["성능 최적화해줘", "Measure the same workload"],
    ["Refactor the parser", "pstack:blast-radius"],
    ["Android 앱 만들어줘", "mobile-android-design"],
    ["Build an iOS app", "ios-hig-design"],
    ["Implement the backend endpoint", "error propagation"],
    ["결제 기능 구현해줘", "## Writing code"],
    ["이 부분 수정해줘야 할 것 같은데", "## Writing code"],
    ["이메일 발송 서버 코드를 수정해줘", "## Writing code"],
    ["Add dark mode", "## Writing code"],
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

  it("asks for the browser only when the user turned visual checks on", () => {
    expect(codingGuidance("Build a dashboard")).toContain("Do not open a browser unasked");
    const checked = codingGuidance("Build a dashboard", { visualChecks: true });
    expect(checked).toContain("open=false");
    expect(checked).not.toContain("Do not open a browser unasked");
    expect(codingGuidance("Fix the parser crash", { visualChecks: true })).not.toContain("preview");
  });
});

describe("makeGuidanceLedger", () => {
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
