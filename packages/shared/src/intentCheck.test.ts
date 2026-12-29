import { describe, expect, it } from "vite-plus/test";

import { findIntentGap } from "./intentCheck.ts";

describe("findIntentGap", () => {
  it.each([
    ["안 쓰는 파일 전부 지워줘", "deletion"],
    ["오래된 브랜치 정리해줘", "deletion"],
    ["안 쓰는 파일 지우고 커밋해줘", "deletion"],
    ["다 지워버려", "deletion"],
    ["delete everything we don't need", "deletion"],
    ["Get rid of old files that nobody uses", "deletion"],
    ["이제 배포해줘", "release"],
    ["로그인 버그 고치고 배포해줘", "release"],
    ["ship it", "release"],
    ["마이그레이션 돌려줘", "database"],
    ["users 테이블 삭제해줘", "database"],
    ["reset the database", "database"],
    ["전체적으로 리팩토링해줘", "rewrite"],
    ["rewrite the whole thing", "rewrite"],
    ["UI 좀 더 예쁘게 해줘", "direction"],
    ["개선해줘", "direction"],
    ["make it better", "direction"],
  ])("asks about %s", (request, gap) => {
    expect(findIntentGap(request)).toBe(gap);
  });

  it.each([
    // Says what or where.
    "`src/old` 폴더 전부 지워줘",
    "src/legacy/ 전부 삭제해줘",
    "안 쓰는 파일만 지워줘",
    "스테이징에 배포해줘",
    "로컬 DB 초기화해줘",
    "[screenshot.png](t3-context:image-1) 고쳐줘",
    // Speaks of a deletion, a release or a table without asking for one.
    "모든 세션에 삭제 버튼 추가해줘",
    "Add a delete button to every row",
    "설정 초기화하면 다 지워지는 버그 고쳐줘",
    "이거 전부 지워도 돼?",
    "should we delete everything?",
    "배포 스크립트 고쳐줘",
    "배포해도 되는지 봐줘",
    "Release the lock when the job ends",
    "테이블 헤더 색 바꿔줘",
    "마이그레이션 파일 추가해줘",
    // Broad, but nothing about it is open or lost.
    "안 쓰는 import 지워줘",
    "Remove the shadow from every card",
    "모든 카드에서 이미지 없애줘",
    "fix all type errors",
    "모든 버튼 색을 파란색으로 바꿔줘",
    "오늘 한 일 전부 정리해줘",
    "README 처음부터 다시 써줘",
    "로고 처음부터 다시 만들어줘",
    "/plan 전체적으로 리팩토링해줘",
    "계속 진행해",
  ])("starts right away on %s", (request) => {
    expect(findIntentGap(request)).toBeNull();
  });
});
