/**
 * Writes a silent H.264 film as an mp4, with its index first so a player starts at once.
 * The boxes are the ones mp4-muxer (MIT, Copyright (c) 2023 Vanilagy) writes for one video track,
 * cut down to a film whose pictures all last equally long.
 */
export interface FilmPicture {
  /** A picture a player can start from. */
  readonly key: boolean;
  readonly data: Uint8Array;
}

const TICKS_PER_PICTURE = 1_000;

const numbers = (bytes: 1 | 2 | 4, values: ReadonlyArray<number>) => {
  const buffer = Buffer.alloc(values.length * bytes);
  values.forEach((value, index) => buffer.writeUIntBE(value, index * bytes, bytes));
  return buffer;
};
const u8 = (...values: ReadonlyArray<number>) => numbers(1, values);
const u16 = (...values: ReadonlyArray<number>) => numbers(2, values);
const u32 = (...values: ReadonlyArray<number>) => numbers(4, values);
const ascii = (text: string) => Buffer.from(text, "latin1");

const box = (type: string, ...contents: ReadonlyArray<Uint8Array>) => {
  const body = Buffer.concat(contents);
  return Buffer.concat([u32(body.length + 8), ascii(type), body]);
};
/** A box that starts with a version, always 0 here, and flags. */
const fullBox = (type: string, flags: number, ...contents: ReadonlyArray<Uint8Array>) =>
  box(type, u32(flags), ...contents);

const IDENTITY_MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

export function writeMp4(film: {
  readonly width: number;
  readonly height: number;
  readonly picturesPerSecond: number;
  /** The encoder's `AVCDecoderConfigurationRecord`. */
  readonly avcConfig: Uint8Array;
  readonly pictures: ReadonlyArray<FilmPicture>;
}): Buffer {
  const { width, height, picturesPerSecond, pictures } = film;
  const timescale = picturesPerSecond * TICKS_PER_PICTURE;
  const duration = pictures.length * TICKS_PER_PICTURE;
  // One second of pictures per chunk; the last chunk holds the rest.
  const chunks = Math.ceil(pictures.length / picturesPerSecond);
  const rest = pictures.length % picturesPerSecond;

  const sampleEntry = box(
    "avc1",
    Buffer.alloc(6),
    u16(1), // data reference
    Buffer.alloc(16),
    u16(width, height),
    u32(0x480000, 0x480000, 0), // 72 dpi
    u16(1), // pictures per sample
    Buffer.alloc(32), // compressor name
    u16(24, 0xffff), // depth
    box("avcC", film.avcConfig),
    // BT.709 in limited range, which is what the encoder is given.
    box("colr", ascii("nclx"), u16(1, 1, 1), u8(0)),
  );

  const index = (dataStart: number) => {
    let at = dataStart;
    const chunkStarts = pictures.flatMap((picture, number) => {
      const start = at;
      at += picture.data.length;
      return number % picturesPerSecond === 0 ? [start] : [];
    });
    return box(
      "moov",
      fullBox(
        "mvhd",
        0,
        u32(0, 0, timescale, duration, 0x10000),
        u16(0x100, 0),
        u32(0, 0),
        IDENTITY_MATRIX,
        Buffer.alloc(24),
        u32(2), // next track
      ),
      box(
        "trak",
        fullBox(
          "tkhd",
          3, // enabled and shown
          u32(0, 0, 1, 0, duration, 0, 0),
          u16(0, 0, 0, 0),
          IDENTITY_MATRIX,
          u32(width * 0x10000, height * 0x10000),
        ),
        box(
          "mdia",
          fullBox("mdhd", 0, u32(0, 0, timescale, duration), u16(0x55c4, 0)), // no language
          fullBox("hdlr", 0, u32(0), ascii("vide"), Buffer.alloc(12), ascii("video\0")),
          box(
            "minf",
            fullBox("vmhd", 1, Buffer.alloc(8)),
            box("dinf", fullBox("dref", 0, u32(1), fullBox("url ", 1))),
            box(
              "stbl",
              fullBox("stsd", 0, u32(1), sampleEntry),
              fullBox("stts", 0, u32(1, pictures.length, TICKS_PER_PICTURE)),
              fullBox(
                "stss",
                0,
                u32(
                  pictures.filter((picture) => picture.key).length,
                  ...pictures.flatMap((picture, number) => (picture.key ? [number + 1] : [])),
                ),
              ),
              fullBox(
                "stsc",
                0,
                rest === 0 || chunks === 1
                  ? u32(1, 1, rest || picturesPerSecond, 1)
                  : u32(2, 1, picturesPerSecond, 1, chunks, rest, 1),
              ),
              fullBox(
                "stsz",
                0,
                u32(0, pictures.length, ...pictures.map((picture) => picture.data.length)),
              ),
              fullBox("stco", 0, u32(chunkStarts.length, ...chunkStarts)),
            ),
          ),
        ),
      ),
    );
  };

  const type = box("ftyp", ascii("isom"), u32(0x200), ascii("isomiso2avc1mp41"));
  // The index has the same length whatever the offsets in it are.
  const dataStart = type.length + index(0).length + 8;
  return Buffer.concat([
    type,
    index(dataStart),
    box("mdat", ...pictures.map((picture) => picture.data)),
  ]);
}
