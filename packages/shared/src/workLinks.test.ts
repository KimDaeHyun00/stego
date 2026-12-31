import { describe, expect, it } from "vite-plus/test";

import { describeWorkLink, extractWorkLinks } from "./workLinks.ts";

const only = (text: string) => {
  const links = extractWorkLinks(text);
  expect(links).toHaveLength(1);
  return links[0]!;
};

describe("extractWorkLinks", () => {
  it("keeps balanced path parentheses while stripping stacked punctuation", () => {
    expect(only("https://example.com/a(b(c)).)!)]").url).toBe("https://example.com/a(b(c))");
  });

  it("keeps the design intent after a blank line without borrowing another link's words", () => {
    const link = only("https://www.deployhq.com/guides/manus\n\n사이드 패널 체크리스트 참고");
    expect(link.excerpt).toBe("사이드 패널 체크리스트 참고");
    expect(extractWorkLinks("https://example.com\n\nhttps://example.org other")[0]?.excerpt).toBe(
      "",
    );
  });
  it.each([
    ["https://github.com/acme/tool.git 이거 써봐", "repository", "acme/tool"],
    ["https://github.com/acme/grill-me 이 스킬 설치해줘", "skill", "acme/grill-me"],
    ["https://github.com/acme/kit/tree/main/skills/pdf", "skill", "pdf"],
    ["https://github.com/acme/kit/blob/main/skills/pdf/SKILL.md", "skill", "pdf"],
    ["https://github.com/acme/tool/pull/12/files", "pull_request", "acme/tool#12"],
    ["https://github.com/acme/tool/issues/7#issuecomment-1", "issue", "acme/tool#7"],
    ["https://www.npmjs.com/package/@acme/tool", "package", "@acme/tool"],
    ["https://docs.acme.dev/guide/getting-started", "docs", "Getting started · docs.acme.dev"],
    ["https://www.figma.com/design/AbC123/Home", "design", "Home · figma.com"],
    ["https://acme.dev/files/report.pdf", "file", "report.pdf"],
    ["https://acme.dev", "page", "acme.dev"],
    ["소개 영상: https://youtu.be/dQw4w9WgXcQ", "video", "소개 영상"],
    ["[Design notes](https://acme.dev/p/8842117)", "page", "Design notes"],
    ["[23시간](https://x.com/ada/status/2136193758953976207)", "page", "@ada · X"],
  ])("reads %s as a %s", (text, kind, name) => {
    expect(only(text)).toMatchObject({ kind, name });
  });

  it.each([
    ["https://acme.dev/a를 참고해서 만들어줘", "https://acme.dev/a"],
    ["(https://acme.dev/a_(b))", "https://acme.dev/a_(b)"],
    ["see https://acme.dev/a.", "https://acme.dev/a"],
    ["https://ko.wikipedia.org/wiki/한국 봐줘", "https://ko.wikipedia.org/wiki/%ED%95%9C%EA%B5%AD"],
  ])("ends the URL where the page's address ends in %s", (text, url) => {
    expect(only(text).url).toBe(url);
  });

  it("keeps one entry for every spelling of a page", () => {
    const spellings = [
      "https://github.com/Acme/Tool",
      "http://www.github.com/acme/tool/",
      "https://github.com/acme/tool/tree/main",
      "https://github.com/acme/tool?utm_source=x#readme",
    ];
    expect(new Set(spellings.map((url) => only(url).key)).size).toBe(1);
    expect(only("https://youtu.be/abc?si=x").key).toBe(
      only("https://www.youtube.com/watch?v=abc").key,
    );
  });

  it("never keeps sign-in details, and skips webhooks and addresses only this machine opens", () => {
    expect(only("https://me:pw@acme.dev/a?token=abc&page=2#access_token=xyz").url).toBe(
      "https://acme.dev/a?page=2",
    );
    expect(
      extractWorkLinks(
        "http://localhost:3773/pair#token=abc http://192.168.0.2/x https://box.ts.net/pair\n```\nhttps://acme.dev/log\n```",
      ),
    ).toEqual([]);
    expect(
      extractWorkLinks(
        "https://hooks.acme.dev/services/T0/B0/x1 https://acme.dev/api/webhooks/12/x1",
      ),
    ).toEqual([]);
    expect(only("https://docs.acme.dev/en/webhooks/about").kind).toBe("docs");
  });

  it("prefers the nearest note and never crosses another address", () => {
    expect(only("설치 문서\nhttps://acme.dev/a\n\n디자인 참고").excerpt).toBe("설치 문서");
    expect(
      extractWorkLinks("https://acme.dev/a\nhttps://acme.dev/b\n다른 링크 설명")[0]?.excerpt,
    ).toBe("");
  });

  it("keeps the user's words next to the link", () => {
    expect(only("이 도구로 PDF를 바꿔줘 https://acme.dev/a").excerpt).toBe(
      "이 도구로 PDF를 바꿔줘",
    );
    expect(only("https://acme.dev/a\n문서 변환 도구야").excerpt).toBe("문서 변환 도구야");
    expect(
      only("1. 2차부터 참고 https://acme.dev/a ![image.png](t3-context://v1/image/a)").excerpt,
    ).toBe("2차부터 참고");
  });
});

describe("describeWorkLink", () => {
  const link = { key: "github.com/acme/tool", name: "acme/tool" };

  it("takes the sentence that says what the link is", () => {
    expect(
      describeWorkLink(
        "acme/tool을 먼저 살펴보겠습니다.\n\n- **acme/tool**: PDF를 마크다운으로 바꾸는 CLI입니다. 설치는 쉽습니다.",
        link,
      ),
    ).toBe("acme/tool: PDF를 마크다운으로 바꾸는 CLI입니다.");
  });

  it("says nothing when the answer never describes it", () => {
    expect(describeWorkLink("Installed acme/tool. All tests pass.", link)).toBeNull();
  });
});
