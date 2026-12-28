import { describe, expect, it } from "@effect/vitest";

import { writeMp4 } from "./mp4.ts";

/** The boxes inside `bytes`, by name; a film has one of each. */
const boxesIn = (bytes: Buffer): Map<string, Buffer> => {
  const found = new Map<string, Buffer>();
  for (let at = 0; at < bytes.length; at += bytes.readUInt32BE(at)) {
    found.set(
      bytes.toString("latin1", at + 4, at + 8),
      bytes.subarray(at + 8, at + bytes.readUInt32BE(at)),
    );
  }
  return found;
};
const inside = (bytes: Buffer, ...path: ReadonlyArray<string>) =>
  path.reduce((current, name) => boxesIn(current).get(name)!, bytes);
/** The 32-bit numbers after a full box's version and flags. */
const numbersOf = (body: Buffer) =>
  Array.from({ length: body.length / 4 - 1 }, (_, index) => body.readUInt32BE(index * 4 + 4));

describe("writeMp4", () => {
  // 7 pictures at 3 a second: two full chunks and a rest of one.
  const pictures = Array.from({ length: 7 }, (_, index) => ({
    key: index % 3 === 0,
    data: Buffer.alloc(index + 1, index),
  }));
  const film = writeMp4({
    width: 1920,
    height: 1080,
    picturesPerSecond: 3,
    avcConfig: Buffer.from([1, 100, 0, 40]),
    pictures,
  });
  const samples = inside(film, "moov", "trak", "mdia", "minf", "stbl");

  it("puts the index before the pictures and every picture where the index says", () => {
    expect([...boxesIn(film).keys()]).toEqual(["ftyp", "moov", "mdat"]);
    const [, count, ...sizes] = numbersOf(inside(samples, "stsz"));
    expect(count).toBe(7);
    expect(sizes).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const [chunks, ...starts] = numbersOf(inside(samples, "stco"));
    expect(chunks).toBe(3);
    expect(starts.map((start) => film[start])).toEqual([0, 3, 6]);
    expect(numbersOf(inside(samples, "stsc"))).toEqual([2, 1, 3, 1, 3, 1, 1]);
    expect(inside(film, "mdat")).toEqual(Buffer.concat(pictures.map((picture) => picture.data)));
  });

  it("lists the pictures a player can start from and how long the film is", () => {
    expect(numbersOf(inside(samples, "stss"))).toEqual([3, 1, 4, 7]);
    const [, , timescale, duration] = numbersOf(inside(film, "moov", "trak", "mdia", "mdhd"));
    expect(duration! / timescale!).toBeCloseTo(7 / 3);
  });
});
