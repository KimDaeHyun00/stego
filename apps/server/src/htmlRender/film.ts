/**
 * Films an HTML page with the headless Chrome that `html_preview` uses, and nothing else to install.
 * Setting the time by hand and taking a picture of every moment is how T3 Code's launch-video skill
 * (MIT) films a page; here three pages draw at once and Chrome's own encoder replaces FFmpeg.
 */
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { findTextProblems, INSPECT_TEXT, type TextSample } from "./filmText.ts";
import * as HeadlessChrome from "./headlessChrome.ts";
import { type FilmPicture, writeMp4 } from "./mp4.ts";

/** What the page itself got wrong, in words its author can act on. */
export class FilmPageError extends Schema.TaggedError<FilmPageError>()("FilmPageError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return `The page cannot be filmed: ${this.reason}`;
  }
}

const PICTURES_PER_SECOND = 30;
const DRAWING_PAGES = 3;
const MAX_TEXT_SAMPLES = 600;
const SHEET_SIZE = 1_536;
const SHEET_LABEL_HEIGHT = 26;

// Runs before the page's own scripts. Chance is seeded because three pages draw one film, and
// animations stand still because every picture is a moment the camera asks for.
const PREPARE_PAGE = `(() => {
  let state = 1;
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const still = new CSSStyleSheet();
  still.replaceSync("*, *::before, *::after { animation-play-state: paused !important; transition: none !important; pointer-events: auto !important; }");
  document.adoptedStyleSheets = [still];
  // An animation that is over leaves getAnimations(), but the camera also goes back in time.
  const animations = new Set(), backgrounds = new Map();
  const setTime = (animation, seconds) => {
    animations.add(animation);
    animation.pause();
    animation.currentTime = seconds * 1000;
  };
  window.__stegoFilmSeek = async (seconds, seek) => {
    for (const animation of document.getAnimations()) animations.add(animation);
    for (const animation of animations) {
      if (animation.playState === "idle") animations.delete(animation);
      else setTime(animation, seconds);
    }
    const drawn = seek?.(seconds);
    // A GSAP timeline, which seek may well return, has a then() that waits for the timeline's end.
    if (drawn instanceof Promise) await drawn;
    // What seek has just shown starts its CSS animations anew, and they too count from second 0.
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSAnimation && !animations.has(animation)) setTime(animation, seconds);
    }
    for (const svg of document.querySelectorAll("svg")) {
      svg.pauseAnimations();
      svg.setCurrentTime(seconds);
    }
    // Layout asks for the fonts this moment needs, but says nothing about background pictures.
    document.body.offsetHeight;
    for (const element of document.querySelectorAll("*")) {
      for (const [, url] of getComputedStyle(element).backgroundImage.matchAll(/url\\("([^"]+)"\\)/g)) {
        if (!backgrounds.has(url)) backgrounds.set(url, Object.assign(new Image(), { src: url }));
      }
    }
    if (document.fonts.status === "loading") await document.fonts.ready;
    await Promise.all([...document.images, ...backgrounds.values()].map((image) => {
      image.loading = "eager";
      return image.complete || image.decode().catch(() => {});
    }));
  };
})()`;

// A top-level `const seek` is visible to an expression, but is no property of window.
const PAGE_SEEK = `typeof seek === "function" ? seek : undefined`;

/** The page that puts pictures together: into the film, and into the sheet the agent looks at. */
const editingPage = (width: number, height: number) => `<!doctype html><script>
const width = ${width}, height = ${height};
const open = (png) => createImageBitmap(new Blob([Uint8Array.fromBase64(png)]));

const canvas = new OffscreenCanvas(width, height);
const paint = canvas.getContext("2d", { willReadFrequently: true });
// Left to itself the encoder writes full range colors, which many players show too dark or too light.
const toLimitedBt709 = (rgba) => {
  const pixels = new Uint32Array(rgba.buffer), size = width * height;
  const yuv = new Uint8Array(size * 1.5);
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      let r = 0, g = 0, b = 0;
      for (let corner = 0; corner < 4; corner++) {
        const at = (y + (corner >> 1)) * width + x + (corner & 1), pixel = pixels[at];
        const red = pixel & 255, green = (pixel >> 8) & 255, blue = (pixel >> 16) & 255;
        yuv[at] = (11966 * red + 40254 * green + 4064 * blue + 1081344) >> 16;
        r += red; g += green; b += blue;
      }
      const at = size + (y >> 1) * (width >> 1) + (x >> 1);
      yuv[at] = (-6596 * r - 22189 * g + 28784 * b + 33685504) >> 18;
      yuv[at + (size >> 2)] = (28784 * r - 26145 * g - 2639 * b + 33685504) >> 18;
    }
  }
  return yuv;
};

let encoder, config, failure, ready = [], count = 0;
const take = () => {
  if (failure) throw failure;
  const taken = ready;
  ready = [];
  return taken;
};
const addPicture = async (png) => {
  if (!encoder) {
    encoder = new VideoEncoder({
      output: (chunk, metadata) => {
        config ??= metadata?.decoderConfig;
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        ready.push([chunk.type === "key", bytes.toBase64()]);
      },
      error: (error) => { failure = error; },
    });
    encoder.configure({
      codec: "avc1.640028", width, height, framerate: ${PICTURES_PER_SECOND},
      bitrate: Math.round(width * height * 5), bitrateMode: "variable",
      // As camera video, the default, the encoder leaves specks where a drawn thing was before.
      contentHint: "detail",
      hardwareAcceleration: "prefer-software", avc: { format: "avc" },
    });
  }
  const picture = await open(png);
  paint.drawImage(picture, 0, 0);
  picture.close();
  const frame = new VideoFrame(toLimitedBt709(paint.getImageData(0, 0, width, height).data), {
    format: "I420", codedWidth: width, codedHeight: height,
    timestamp: Math.round((count * 1e6) / ${PICTURES_PER_SECOND}),
    colorSpace: { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false },
  });
  encoder.encode(frame, { keyFrame: count % ${PICTURES_PER_SECOND * 2} === 0 });
  frame.close();
  count += 1;
  while (!failure && encoder.encodeQueueSize > 2) {
    await new Promise((resolve) => encoder.addEventListener("dequeue", resolve, { once: true }));
  }
  return take();
};
const finishFilm = async () => {
  await encoder.flush();
  const pictures = take();
  return { config: new Uint8Array(config.description).toBase64(), pictures };
};

let sheet, pen, cell;
const openSheet = (columns, rows, cellWidth, cellHeight) => {
  cell = { columns, width: cellWidth, height: cellHeight };
  sheet = new OffscreenCanvas(columns * cellWidth, rows * cellHeight);
  pen = sheet.getContext("2d");
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, sheet.width, sheet.height);
  pen.fillStyle = "#000";
  pen.font = "bold 18px sans-serif";
  pen.imageSmoothingQuality = "high";
};
const addToSheet = async (index, label, png) => {
  const x = (index % cell.columns) * cell.width, y = Math.floor(index / cell.columns) * cell.height;
  pen.fillText(label, x + 2, y + 19);
  const picture = await open(png);
  pen.drawImage(picture, x, y + ${SHEET_LABEL_HEIGHT}, cell.width - 6, cell.height - ${SHEET_LABEL_HEIGHT + 6});
  picture.close();
};
const finishSheet = async () =>
  new Uint8Array(await (await sheet.convertToBlob({ type: "image/jpeg", quality: 0.85 })).arrayBuffer()).toBase64();
</script>`;

const Evaluated = Schema.Struct({
  result: Schema.Struct({ value: Schema.optional(Schema.Unknown) }),
  exceptionDetails: Schema.optional(HeadlessChrome.ExceptionDetails),
});
const Pictures = Schema.Array(Schema.Tuple([Schema.Boolean, Schema.String]));
const InspectedText = Schema.Struct({
  blocks: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      text: Schema.String,
      x: Schema.Number,
      y: Schema.Number,
      size: Schema.Number,
      cut: Schema.Boolean,
    }),
  ),
  clashes: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
});

type Browser = Effect.Success<ReturnType<typeof HeadlessChrome.launchBrowser>>;
type Page = Effect.Success<ReturnType<Browser["openPage"]>>;

const evaluate = Effect.fnUntraced(function* <A, E>(
  page: Page,
  expression: string,
  result: Schema.Decoder<A>,
  onException: (text: string) => E,
) {
  const reply = yield* page.command(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    Evaluated,
  );
  if (reply.exceptionDetails) {
    const { text, exception } = reply.exceptionDetails;
    // The error and where the page threw it; the rest of the stack is the camera's own code.
    const lines = (exception?.description ?? text).split("\n", 2);
    return yield* Effect.fail(onException(lines.join(" ").slice(0, 500)));
  }
  return yield* Schema.decodeUnknownEffect(result)(reply.result.value).pipe(
    Effect.mapError(
      (cause) =>
        new HeadlessChrome.HtmlRenderBrowserError({
          reason: "the page returned an unexpected result",
          cause,
        }),
    ),
  );
});

const edit = <A>(page: Page, expression: string, result: Schema.Decoder<A>) =>
  evaluate(
    page,
    expression,
    result,
    (cause) =>
      new HeadlessChrome.HtmlRenderBrowserError({ reason: "the film could not be encoded", cause }),
  );

/** One film draws at a time, so a page that is stuck must not wait for the limit of a whole film. */
const inTime = <A, E, R>(what: string, step: Effect.Effect<A, E, R>) =>
  step.pipe(
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () =>
        Effect.fail(
          new FilmPageError({
            reason: `${what} was not ready after 30 seconds. A promise, script, picture or font never arrived, or the page is far too heavy.`,
          }),
        ),
    }),
  );

/** Sets the page to a second and looks at it there. */
const atSecond = <A, E, R>(page: Page, seconds: number, look: Effect.Effect<A, E, R>) =>
  inTime(
    `the picture at ${seconds.toFixed(2)} s`,
    evaluate(
      page,
      `__stegoFilmSeek(${seconds}, ${PAGE_SEEK})`,
      HeadlessChrome.Ignored,
      (text) =>
        new FilmPageError({ reason: `at ${seconds.toFixed(2)} s its script failed. ${text}` }),
    ).pipe(Effect.andThen(look)),
  );

const takePicture = (page: Page) =>
  page
    .command(
      "Page.captureScreenshot",
      { format: "png", optimizeForSpeed: true },
      Schema.Struct({ data: Schema.String }),
    )
    .pipe(Effect.map(({ data }) => data));

/** The grid that shows `count` pictures as large as a square sheet allows. */
const sheetGrid = (count: number, aspectRatio: number) => {
  let best = { columns: 1, rows: count, width: 0, height: 0 };
  for (let columns = 1; columns <= count; columns += 1) {
    const rows = Math.ceil(count / columns);
    const width = Math.floor(
      Math.min(SHEET_SIZE / columns, (SHEET_SIZE / rows - SHEET_LABEL_HEIGHT) * aspectRatio),
    );
    const height = Math.round(width / aspectRatio) + SHEET_LABEL_HEIGHT;
    if (width > best.width) best = { columns, rows, width, height };
  }
  return best;
};

export interface Film {
  readonly sheet: { readonly jpeg: string; readonly width: number; readonly height: number };
  readonly problems: ReadonlyArray<string>;
  readonly consoleMessages: ReadonlyArray<HeadlessChrome.ConsoleMessage>;
  /** Missing when only a preview was asked for. */
  readonly mp4: Uint8Array | undefined;
}

export const filmPage = Effect.fn("film.filmPage")(
  function* (input: {
    readonly executable: string;
    readonly noSandbox: boolean;
    readonly html: string;
    readonly files: HeadlessChrome.PageFiles | undefined;
    readonly width: number;
    readonly height: number;
    readonly seconds: number;
    /** The part the sheet shows; the text is always checked from start to end. */
    readonly shown: { readonly from: number; readonly to: number };
    readonly preview: boolean;
  }) {
    const { width, height, seconds, shown } = input;
    const path = yield* Path.Path;
    const directory = yield* HeadlessChrome.scratchDirectory;
    const browser = yield* HeadlessChrome.launchBrowser({
      executable: input.executable,
      noSandbox: input.noSandbox,
      profileDirectory: path.join(directory, "profile"),
    });
    const openPage = Effect.fnUntraced(function* (html: string, files?: HeadlessChrome.PageFiles) {
      const page = yield* browser.openPage(width, "light", height, files);
      yield* page.command(
        "Page.addScriptToEvaluateOnNewDocument",
        { source: PREPARE_PAGE },
        HeadlessChrome.Ignored,
      );
      yield* inTime("its start", page.load(HeadlessChrome.pageBody(html), ""));
      return page;
    });
    const drawingPage = openPage(input.html, input.files);
    const [editor, first, ...others] = yield* Effect.all(
      [
        openPage(editingPage(width, height)),
        drawingPage,
        ...Array.from({ length: input.preview ? 0 : DRAWING_PAGES - 1 }, () => drawingPage),
      ],
      { concurrency: "unbounded" },
    );
    const moves = yield* evaluate(
      first,
      `typeof seek === "function" || document.getAnimations().length > 0`,
      Schema.Boolean,
      (text) => new FilmPageError({ reason: text }),
    );
    if (!moves) {
      const failed = first.consoleMessages().find(({ level }) => level === "error");
      return yield* new FilmPageError({
        reason: `nothing in it can be set to a time. Define window.seek(seconds), which draws the page as it is at that second, or use CSS animations.${failed === undefined ? "" : ` The page reported: ${failed.text}`}`,
      });
    }

    const lastPicture = seconds - 1 / PICTURES_PER_SECOND;
    const step = Math.max(0.1, seconds / MAX_TEXT_SAMPLES);
    const samples: Array<TextSample> = [];
    for (let index = 0; index * step < seconds - 0.001; index += 1) {
      const at = index * step;
      const text = yield* atSecond(
        first,
        at,
        evaluate(first, INSPECT_TEXT, InspectedText, (reason) => new FilmPageError({ reason })),
      );
      samples.push({ at, ...text });
    }

    const length = shown.to - shown.from;
    const count = Math.min(24, Math.max(12, Math.round(length * 2)));
    const grid = sheetGrid(count, width / height);
    yield* edit(
      editor,
      `openSheet(${grid.columns}, ${grid.rows}, ${grid.width}, ${grid.height})`,
      HeadlessChrome.Ignored,
    );
    for (let index = 0; index < count; index += 1) {
      const at = Math.min(lastPicture, shown.from + (length * index) / (count - 1));
      const png = yield* atSecond(first, at, takePicture(first));
      yield* edit(
        editor,
        `addToSheet(${index}, "${at.toFixed(length < 6 ? 2 : 1)} s", "${png}")`,
        HeadlessChrome.Ignored,
      );
    }
    const sheet = {
      jpeg: yield* edit(editor, "finishSheet()", Schema.String),
      width: grid.columns * grid.width,
      height: grid.rows * grid.height,
    };

    let mp4: Uint8Array | undefined;
    if (!input.preview) {
      const total = Math.round(seconds * PICTURES_PER_SECOND);
      const free = yield* Queue.unbounded<Page>();
      yield* Queue.offerAll(free, [first, ...others]);
      const pictures: Array<FilmPicture> = [];
      const keep = (encoded: typeof Pictures.Type) =>
        pictures.push(
          ...encoded.map(([key, data]) => ({ key, data: Buffer.from(data, "base64") })),
        );
      yield* Stream.range(0, total - 1).pipe(
        Stream.mapEffect(
          (number) =>
            Effect.acquireUseRelease(
              Queue.take(free),
              (page) => atSecond(page, number / PICTURES_PER_SECOND, takePicture(page)),
              (page) => Queue.offer(free, page),
            ),
          { concurrency: DRAWING_PAGES },
        ),
        Stream.runForEach((png) =>
          edit(editor, `addPicture("${png}")`, Pictures).pipe(Effect.map(keep)),
        ),
      );
      const end = yield* edit(
        editor,
        "finishFilm()",
        Schema.Struct({ config: Schema.String, pictures: Pictures }),
      );
      keep(end.pictures);
      if (pictures.length !== total) {
        return yield* new HeadlessChrome.HtmlRenderBrowserError({
          reason: `the encoder returned ${pictures.length} of ${total} pictures`,
        });
      }
      mp4 = writeMp4({
        width,
        height,
        picturesPerSecond: PICTURES_PER_SECOND,
        avcConfig: Buffer.from(end.config, "base64"),
        pictures,
      });
    }
    return {
      sheet,
      problems: findTextProblems(samples, { step, shortSide: Math.min(width, height) }),
      consoleMessages: [...first.consoleMessages(), ...browser.fakeIpNote()],
      mp4,
    } satisfies Film;
  },
  // A span per command would put thousands into the trace of one film.
  Effect.withTracerEnabled(false),
  Effect.scoped,
  (effect, { seconds }) =>
    effect.pipe(
      Effect.timeoutOrElse({
        // A WebGL page draws in software here and needed 215 s for a film of 10 s.
        duration: `${240 + Math.ceil(seconds * 20)} seconds`,
        orElse: () =>
          Effect.fail(
            new HeadlessChrome.HtmlRenderBrowserError({
              reason:
                "drawing it took too long. Make the page lighter: fewer blurs and filters, no WebGL, smaller pictures",
            }),
          ),
      }),
    ),
);
