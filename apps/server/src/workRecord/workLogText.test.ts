import { describe, expect, it } from "vite-plus/test";

import { carriesOn, closingWords, isHousekeeping } from "./workLogText.ts";

describe("carriesOn", () => {
  it.each([
    "네",
    "네, 진행해줘",
    "ㅇㅇ 계속",
    "2번으로",
    "일단 이쪽은 그대로 두자",
    "이어서 진행해줘 그 전에 하던거",
    "Go on!",
    "ok, sounds good",
    "yes please",
  ])("takes %j as part of the work before it", (text) => expect(carriesOn(text)).toBe(true));

  it.each([
    "로그인 고쳐줘",
    "계속 실패하는 테스트 고쳐줘",
    "Fix it",
    "yes, and add a dark mode toggle",
    "2번 화면 색 바꿔줘",
  ])("keeps %j as work of its own", (text) => expect(carriesOn(text)).toBe(false));
});

describe("isHousekeeping", () => {
  it.each(["/compact", " /Compact keep the API notes", "/goal pause", "/clear"])(
    "leaves %j out of the work",
    (text) => expect(isHousekeeping(text)).toBe(true),
  );

  it.each(["/goal Fix every lint error", "/goal resume", "/review", "clear the cache"])(
    "keeps %j",
    (text) => expect(isHousekeeping(text)).toBe(false),
  );
});

describe("closingWords", () => {
  it("takes the opening result and leaves out headings, tables and code", () => {
    expect(
      closingWords(
        "## 결과\n\n| 파일 | 상태 |\n|---|---|\n\n**요약**\n\n완료했습니다. `login.ts`의 만료 처리를 고치고 테스트 3개를 추가했습니다.\n\n```ts\nconst a = 1;\n```\n나머지는 그대로입니다.",
      ),
    ).toBe("완료했습니다. login.ts의 만료 처리를 고치고 테스트 3개를 추가했습니다.");
  });

  it("stops after one sentence that says enough, and never runs past two lines", () => {
    expect(
      closingWords(
        "- Sign-in now refreshes an expired session before it asks again. More follows.",
      ),
    ).toBe("Sign-in now refreshes an expired session before it asks again.");
    expect(closingWords("가".repeat(500))).toHaveLength(200);
    expect(closingWords("```\nonly code\n```")).toBeNull();
  });
});
