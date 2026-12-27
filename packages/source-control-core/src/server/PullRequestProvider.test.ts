import { describe, expect, it } from "vite-plus/test";

import { tailLogLines } from "./PullRequestProvider.ts";

describe("tailLogLines", () => {
  it("reads only the end of a long log without changing where it is cut", () => {
    const early = "early line\n".repeat(10_000);

    expect(tailLogLines(`${early}a\nb\n`, 2)).toEqual({ log: "a\nb", truncated: true });

    const fits = `${"x".repeat(31_998)}\ny`;
    expect(tailLogLines(`${fits}\n`, 2)).toEqual({ log: fits, truncated: false });
    expect(tailLogLines(`${early}${fits}\n`, 2)).toEqual({ log: fits, truncated: true });
    expect(tailLogLines(`${early}${fits}\n`, 3)).toEqual({ log: fits, truncated: true });

    // The 32,000th character from the end is half of the emoji, so it is dropped.
    expect(tailLogLines(`${early}😄${"x".repeat(31_999)}\n`, 1)).toEqual({
      log: "x".repeat(31_999),
      truncated: true,
    });
  });
});
