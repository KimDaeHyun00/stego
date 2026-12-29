import { describe, expect, it } from "@effect/vitest";

import { findTextProblems, type TextBlock, type TextSample } from "./filmText.ts";

const STEP = 0.1;
const film = { step: STEP, shortSide: 1_080 };

/** What the page showed in every tenth of a second, from the blocks each second has. */
const filmed = (
  seconds: number,
  at: (second: number) => {
    readonly blocks: ReadonlyArray<Partial<TextBlock> & { readonly id: number; text: string }>;
    readonly clashes?: TextSample["clashes"];
  },
): ReadonlyArray<TextSample> =>
  Array.from({ length: Math.round(seconds / STEP) }, (_, index) => {
    const { blocks, clashes = [] } = at(index * STEP);
    return {
      at: index * STEP,
      blocks: blocks.map((block) => ({ x: 100, y: 100, size: 60, cut: false, ...block })),
      clashes,
    };
  });

describe("findTextProblems", () => {
  it("names text that leaves before it is read, once per stay", () => {
    const line = { id: 1, text: "여섯 단어로 된 문장을 금방 지웁니다" };
    const problems = findTextProblems(
      filmed(4, (second) => ({ blocks: second >= 1 && second < 1.95 ? [line] : [] })),
      film,
    );
    expect(problems).toEqual([
      '1.0–2.0 s: "여섯 단어로 된 문장을 금방 지웁니다" stays 1.0 s; reading it takes 1.7 s or more.',
    ]);
    expect(
      findTextProblems(
        filmed(2, () => ({ blocks: [line] })),
        film,
      ),
    ).toEqual([]);
  });

  it("reads typed text and a counting number as one line", () => {
    const sentence = "Typed out letter by letter for you";
    const samples = filmed(4, (second) => ({
      blocks: [
        { id: 1, text: sentence.slice(0, 1 + Math.floor(second * 15)) },
        { id: 2, text: `${Math.min(900, Math.floor(second * 450))} people` },
      ],
    }));
    expect(findTextProblems(samples, film)).toEqual([]);
  });

  it("follows the words of a page that makes new elements for every picture", () => {
    const caption = "여섯 단어로 된 문장을 금방 지웁니다";
    const redrawn = (seconds: number) =>
      findTextProblems(
        filmed(4, (second) => {
          const picture = Math.round(second / STEP) * 10;
          return {
            blocks: [
              { id: picture + 1, text: `${Math.floor(second * 60)}초`, y: 700 },
              ...(second < seconds - 0.01 ? [{ id: picture + 2, text: caption }] : []),
            ],
          };
        }),
        film,
      );
    expect(redrawn(3)).toEqual([]);
    expect(redrawn(1)).toEqual([
      `0.0–1.0 s: "${caption}" stays 1.0 s; reading it takes 1.7 s or more.`,
    ]);
  });

  it("counts the time a word is up in another line, as a marked word is", () => {
    const samples = filmed(4, (second) => ({
      blocks: [
        { id: 1, text: "내일 오후 3시 치과 예약" },
        ...(second >= 1 && second < 1.3 ? [{ id: 2, text: "내일 오후 3시" }] : []),
      ],
    }));
    expect(findTextProblems(samples, film)).toEqual([]);
  });

  it("says when there was no text it could check", () => {
    expect(
      findTextProblems(
        filmed(2, () => ({ blocks: [] })),
        film,
      ),
    ).toEqual([expect.stringContaining("none was checked")]);
  });

  it("names text that is never whole while it rests, but not text that slides in or is covered later", () => {
    const problems = findTextProblems(
      filmed(3, (second) => ({
        blocks: [
          { id: 1, text: "Hangs over the edge", cut: true },
          { id: 2, text: "Slides in", cut: second < 1, x: second * 400 },
          { id: 3, text: "Covered at the end", cut: second > 1.5 },
          { id: 4, text: "Pushed slowly", cut: true, x: 500 + second * 16 },
        ],
      })),
      film,
    );
    expect(problems).toEqual([
      '0.0–3.0 s: "Hangs over the edge" is cut off or partly covered.',
      '0.0–3.0 s: "Pushed slowly" is cut off or partly covered.',
    ]);
  });

  it("names lines that lie on each other for longer than a crossfade", () => {
    const blocks = [
      { id: 1, text: "One line" },
      { id: 2, text: "Another line" },
    ];
    const overlap = (seconds: number) =>
      findTextProblems(
        filmed(3, (second) => ({
          blocks,
          clashes: second >= 1 && second < 1 + seconds - 0.01 ? [[1, 2]] : [],
        })),
        film,
      );
    expect(overlap(0.2)).toEqual([]);
    expect(overlap(0.5)).toEqual(['1.0–1.5 s: "One line" and "Another line" lie on each other.']);
  });

  it("keeps a cut title in the list when scenery has more faults than the list can hold", () => {
    const problems = findTextProblems(
      filmed(10, (second) => {
        const receipt = Math.floor(second * 2 + 0.01);
        return {
          blocks: [
            { id: receipt, text: `${receipt}번 영수증 합계 금액`, x: receipt * 90, size: 90 },
            ...Array.from({ length: 14 }, (_, index) => ({
              id: 50 + index,
              text: `Pile ${index}`,
              cut: true,
              y: 200 + index * 40,
              size: 30,
            })),
            ...(second > 8 ? [{ id: 99, text: "The title", cut: true, y: 900, size: 120 }] : []),
          ],
        };
      }),
      film,
    );
    expect(problems).toHaveLength(13);
    expect(problems[11]).toContain('"The title" is cut off');
    expect(problems.join()).not.toContain("영수증");
  });

  it("collects text too small to read in one line, whatever the size of the film", () => {
    const samples = filmed(2, () => ({
      blocks: [1, 2, 3, 4].map((id) => ({ id, text: `Fine print ${id}`, size: 20 })),
    }));
    expect(findTextProblems(samples, film)).toHaveLength(1);
    expect(findTextProblems(samples, film)[0]).toContain("under 28 px");
    expect(findTextProblems(samples, film)[0]).toContain("and 1 more");
    expect(findTextProblems(samples, { ...film, shortSide: 480 })).toEqual([]);
  });
});
