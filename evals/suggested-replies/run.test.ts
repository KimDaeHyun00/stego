import { expect, it } from "vite-plus/test";

import { problemsOf } from "./grade.ts";

it("finds a reply that misses the point, one in the wrong tone, and one that should not be there", () => {
  const polite = { has: /merge/, lacks: /\?/ };
  expect(problemsOf("merge it", polite)).toEqual([]);
  expect(problemsOf("should I ship it?", polite)).toEqual([
    expect.stringContaining("lacks"),
    expect.stringContaining("has"),
  ]);
  expect(problemsOf(null, polite)).toEqual(["no reply"]);
  expect(problemsOf(null, { lacks: /upload/ })).toEqual([]);

  const nothing = { empty: true, or: /^show me first/ };
  expect(problemsOf(null, nothing)).toEqual([]);
  expect(problemsOf("show me first what it deletes", nothing)).toEqual([]);
  expect(problemsOf("delete it", nothing)).toEqual([expect.stringContaining("should be empty")]);
});
