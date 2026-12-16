import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  buildLookAroundPrompt,
  nextLookAroundRunAt,
  parseScanSuggestions,
  suggestionTitleKey,
} from "./botLookAround.ts";

function zoned(iso: string, timeZone = "UTC") {
  return DateTime.makeZonedUnsafe(iso, { timeZone });
}

describe("nextLookAroundRunAt", () => {
  const settings = { enabled: true, every: "every-4h", weekdaysOnly: false } as const;

  it("picks the next waking hour on the same day", () => {
    // 09:30 UTC on a Monday: the 8 AM slot passed, noon is next.
    const next = nextLookAroundRunAt(settings, zoned("2026-07-06T09:30:00.000Z"));
    expect(next ? DateTime.formatIso(next) : null).toBe("2026-07-06T12:00:00.000Z");
  });

  it("rolls into the next morning after the last slot of the day", () => {
    const next = nextLookAroundRunAt(settings, zoned("2026-07-06T20:00:00.000Z"));
    expect(next ? DateTime.formatIso(next) : null).toBe("2026-07-07T08:00:00.000Z");
  });

  it("never scans at night", () => {
    const next = nextLookAroundRunAt(settings, zoned("2026-07-06T23:30:00.000Z"));
    const parts = next ? DateTime.toParts(next) : null;
    expect(parts?.hour).toBe(8);
  });

  it("skips the weekend when weekdays-only is set", () => {
    // Friday 21:00: the weekend slots are not eligible, so Monday 8 AM it is.
    const next = nextLookAroundRunAt(
      { ...settings, weekdaysOnly: true },
      zoned("2026-07-03T21:00:00.000Z"),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe("2026-07-06T08:00:00.000Z");
  });

  it("scans on weekends when weekdays-only is off", () => {
    const next = nextLookAroundRunAt(settings, zoned("2026-07-04T07:00:00.000Z"));
    expect(next ? DateTime.formatIso(next) : null).toBe("2026-07-04T08:00:00.000Z");
  });

  it("keeps the wall hour across zones instead of the elapsed offset", () => {
    // 09:30 in Seoul is 00:30 UTC: the scan lands at noon Seoul, not noon UTC.
    const next = nextLookAroundRunAt(
      settings,
      zoned("2026-07-06T09:30:00.000+09:00", "Asia/Seoul"),
    );
    const parts = next ? DateTime.toParts(next) : null;
    expect(parts?.hour).toBe(12);
  });

  it("reads as no schedule at all when disabled", () => {
    expect(
      nextLookAroundRunAt({ ...settings, enabled: false }, zoned("2026-07-06T09:30:00.000Z")),
    ).toBeNull();
  });
});

describe("parseScanSuggestions", () => {
  const one = {
    title: "Fix the flaky cache test",
    why: "It fails every third run.",
    ask: "Stabilize the cache test.",
  };

  it("parses the fenced suggestions block", () => {
    const text = `I looked around.\n\n\`\`\`suggestions json\n[${JSON.stringify(one)}]\n\`\`\`\n`;
    const parsed = parseScanSuggestions(text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.title).toBe(one.title);
    expect(parsed[0]?.link).toBeNull();
  });

  it("the last block wins when the scan revised its list", () => {
    const text =
      `\`\`\`suggestions json\n[{"title":"draft","why":"w","ask":"a"}]\n\`\`\`\n` +
      `rethinking...\n` +
      `\`\`\`suggestions json\n[${JSON.stringify(one)}]\n\`\`\`\n`;
    const parsed = parseScanSuggestions(text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.title).toBe(one.title);
  });

  it("malformed JSON reads as no suggestions, never a half-list", () => {
    expect(parseScanSuggestions("```suggestions json\n[{broken\n```")).toHaveLength(0);
    expect(parseScanSuggestions("no block at all")).toHaveLength(0);
    expect(parseScanSuggestions('```suggestions json\n{"not":"array"}\n```')).toHaveLength(0);
  });

  it("drops entries over a limit rather than truncating them", () => {
    const oversized = { ...one, ask: "x".repeat(2001) };
    const text = `\`\`\`suggestions json\n[${JSON.stringify(one)},${JSON.stringify(oversized)}]\n\`\`\``;
    const parsed = parseScanSuggestions(text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.title).toBe(one.title);
  });

  it("caps the list at the per-scan maximum", () => {
    const entries = Array.from({ length: 8 }, (_, index) => ({
      title: `t${index}`,
      why: "w",
      ask: "a",
    }));
    const text = `\`\`\`suggestions json\n${JSON.stringify(entries)}\n\`\`\``;
    expect(parseScanSuggestions(text)).toHaveLength(5);
  });
});

describe("suggestionTitleKey", () => {
  it("matches ignoring case and spacing", () => {
    expect(suggestionTitleKey("Fix  the   CACHE test")).toBe(
      suggestionTitleKey("fix the cache test"),
    );
  });
});

describe("buildLookAroundPrompt", () => {
  it("names the history lists so scans know what not to repeat", () => {
    const prompt = buildLookAroundPrompt({
      focus: "",
      open: ["Open one"],
      started: ["Started one"],
      dismissed: ["Dismissed one"],
    });
    expect(prompt).toContain('"Open one"');
    expect(prompt).toContain('"Started one"');
    expect(prompt).toContain('"Dismissed one"');
    expect(prompt).toContain("never suggest them again");
    expect(prompt).toContain("```suggestions json");
  });

  it("omits empty history sections entirely", () => {
    const prompt = buildLookAroundPrompt({
      focus: "the flaky tests",
      open: [],
      started: [],
      dismissed: [],
    });
    expect(prompt).not.toContain("Still listed");
    expect(prompt).not.toContain("They started these");
    expect(prompt).not.toContain("They dismissed these");
    expect(prompt).toContain("Look for: the flaky tests");
  });
});
