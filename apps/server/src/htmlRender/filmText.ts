/**
 * Finds text in a film that a viewer cannot read: words over words, words cut off or covered,
 * and lines that leave before they are read. Measured in the page, because a contact sheet hides
 * all three. The approach is HyperFrames' layout audit (Apache-2.0); it asks Chrome what is
 * painted at a point instead of working out every clip, mask and transform.
 */
export interface TextBlock {
  readonly id: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  /** Font size on screen, in film pixels. */
  readonly size: number;
  /** Part of it is outside the picture, clipped, or under something else. */
  readonly cut: boolean;
}

export interface TextSample {
  readonly at: number;
  readonly blocks: ReadonlyArray<TextBlock>;
  /** Ids of blocks whose words lie on each other. */
  readonly clashes: ReadonlyArray<readonly [number, number]>;
}

/** An expression for the page: the text painted right now, as a {@link TextSample} without `at`. */
export const INSPECT_TEXT = `(() => {
  const ids = (window.__stegoFilmText ??= { of: new WeakMap(), last: 0 });
  const idOf = (element) => ids.of.get(element) ?? (ids.of.set(element, ++ids.last), ids.last);
  const opacities = new Map([[null, 1]]);
  const opacityOf = (element) => {
    if (!opacities.has(element)) {
      const { opacity, mixBlendMode, maskImage } = getComputedStyle(element);
      // What lies behind a blended or masked layer shines through it.
      const solid = mixBlendMode === "normal" && maskImage === "none" ? 1 : 0.5;
      opacities.set(element, opacityOf(element.parentElement) * opacity * solid);
    }
    return opacities.get(element);
  };
  const seeThrough = /rgba\\(|\\/|transparent/;
  const covers = (element) => {
    const style = getComputedStyle(element);
    if (opacityOf(element) < 0.9 || style.visibility !== "visible") return false;
    if (element instanceof SVGGeometryElement) {
      // Chrome hits a shape only where it is painted.
      return [[style.fill, style.fillOpacity], [style.stroke, style.strokeOpacity]].some(
        ([paint, opacity]) => paint !== "none" && opacity >= 0.9 && !seeThrough.test(paint),
      );
    }
    const image = style.backgroundImage.replace(/url\\([^)]*\\)/g, "url");
    return (
      /^(IMG|VIDEO)$/.test(element.tagName) ||
      !seeThrough.test(style.backgroundColor) ||
      (image !== "none" && !seeThrough.test(image))
    );
  };
  const painted = (host, x, y) => {
    const stack = document.elementsFromPoint(x, y);
    const at = stack.findIndex((element) => host.contains(element));
    return at !== -1 && !stack.slice(0, at).some((element) => !element.contains(host) && covers(element));
  };
  const blocks = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let space = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const host = node.parentElement;
    if (!node.data.trim()) {
      space = " ";
      continue;
    }
    if (!host.checkVisibility({ visibilityProperty: true }) || opacityOf(host) < 0.3) continue;
    if (host.closest('[aria-hidden="true"]')) continue;
    let owner = host;
    while (/^(inline|contents)/.test(getComputedStyle(owner).display) && owner.parentElement) {
      owner = owner.parentElement;
    }
    let block = blocks.get(owner);
    if (!block) blocks.set(owner, (block = { text: "", lines: [], seen: 0, lost: 0, size: 0 }));
    block.text += space + node.data;
    space = "";
    const range = document.createRange();
    range.selectNodeContents(node);
    // How far the line runs along and across the picture per pixel of its own: scale and turn. The
    // box on the page and the upright box around it on the screen give both for HTML.
    const { width, height } = owner.getBoundingClientRect();
    const w = owner.offsetWidth, h = owner.offsetHeight, matrix = owner.getScreenCTM?.();
    const [along, across] = matrix
      ? [matrix.a, matrix.b]
      : w && w !== h
        ? [(w * width - h * height) / (w * w - h * h), (w * height - h * width) / (w * w - h * h)]
        : [1, 0];
    const turned = Math.abs(across) > Math.abs(along) * 0.05;
    for (const box of range.getClientRects()) {
      if (box.width < 1 || box.height < 1) continue;
      const edge = Math.min(box.width * 0.1, box.height * 0.25);
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      // Line boxes are taller than letters, so only their middle counts.
      const top = box.top + box.height * 0.28;
      const bottom = box.bottom - box.height * 0.28;
      const third = box.width * 0.3;
      // Around a turned line the upright box has corners without letters.
      const points = turned
        ? [[x, y]]
        : [[box.left + edge, y], [box.left + third, y], [x, y], [box.right - third, y], [box.right - edge, y], [x, top], [x, bottom]];
      for (const point of points) {
        if (painted(host, point[0], point[1])) block.seen += 1;
        else block.lost += 1;
      }
      // The points above lie inside the letters and miss a last letter that is only half there.
      const margin = box.height * 0.08;
      if (box.left < -margin || box.right > innerWidth + margin) block.lost += 1;
      block.lines.push({ host, left: box.left, right: box.right, top, bottom });
    }
    block.size = Math.max(block.size, parseFloat(getComputedStyle(host).fontSize) * Math.hypot(along, across));
  }
  const shown = [...blocks]
    .filter(([, block]) => block.seen > 0)
    .map(([owner, block]) => ({ ...block, id: idOf(owner), text: block.text.replace(/\\s+/g, " ").trim() }));
  const areaOf = (lines) => lines.reduce((sum, line) => sum + (line.right - line.left) * (line.bottom - line.top), 0);
  const clashes = [];
  shown.forEach((one, index) => {
    for (const other of shown.slice(index + 1)) {
      // The same words twice are one line with an effect, such as an outline or a marked word.
      if (one.text.includes(other.text) || other.text.includes(one.text)) continue;
      let shared = 0;
      for (const a of one.lines) {
        for (const b of other.lines) {
          const left = Math.max(a.left, b.left), right = Math.min(a.right, b.right);
          const top = Math.max(a.top, b.top), bottom = Math.min(a.bottom, b.bottom);
          if (right - left < 1 || bottom - top < 1) continue;
          const x = (left + right) / 2, y = (top + bottom) / 2;
          if (painted(a.host, x, y) && painted(b.host, x, y)) shared += (right - left) * (bottom - top);
        }
      }
      if (shared > Math.min(areaOf(one.lines), areaOf(other.lines)) * 0.15) clashes.push([one.id, other.id]);
    }
  });
  return {
    blocks: shown.map((block) => ({
      id: block.id,
      text: block.text.slice(0, 300),
      x: block.lines[0].left,
      y: block.lines[0].top,
      size: block.size,
      cut: block.lost > 0,
    })),
    clashes,
  };
})()`;

/** Text this much of the short side or larger is meant to be read: 28 px at 1080. */
const READABLE_SHARE = 0.026;
const MAX_PROBLEMS = 12;
const SLOW_PIXELS_PER_SECOND = 30;

/** One stay of one block on screen. */
interface Stay {
  readonly from: number;
  to: number;
  /** The longest text it showed, since typed and counted text grows while it is read. */
  text: string;
  now: string;
  nowSince: number;
  size: number;
  whole: boolean;
  cutAtRest: number;
  x: number;
  y: number;
}

const wordsIn = (text: string) =>
  [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)].filter(
    (segment) => segment.isWordLike,
  ).length;

/** The least time a line needs, from bloodshot (MIT): 3.5 words a second, and never under 0.6 s. */
const secondsToRead = (text: string) => Math.max(0.6, wordsIn(text) / 3.5);

const quoted = (text: string) => `"${text.length > 40 ? `${text.slice(0, 40).trimEnd()}…` : text}"`;
const span = (from: number, to: number) => `${from.toFixed(1)}–${to.toFixed(1)} s`;

/**
 * The samples with one id per line of text for as long as it is up. A page that draws its words
 * anew for every picture gives each of them a new element, and so a new id, every time.
 */
const followRedrawn = (samples: ReadonlyArray<TextSample>): ReadonlyArray<TextSample> => {
  const ids = new Map<number, number>();
  let before: ReadonlyArray<TextBlock> = [];
  return samples.map(({ at, blocks, clashes }) => {
    const here = new Set(blocks.map(({ id }) => id));
    const gone = before.filter(({ id }) => !here.has(id));
    for (const block of blocks) {
      if (ids.has(block.id)) continue;
      const distance = (old: TextBlock) => Math.hypot(old.x - block.x, old.y - block.y);
      const twin = gone
        .filter((old) => old.text === block.text || distance(old) < block.size)
        .toSorted(
          (left, right) =>
            Number(right.text === block.text) - Number(left.text === block.text) ||
            distance(left) - distance(right),
        )[0];
      if (twin !== undefined) gone.splice(gone.indexOf(twin), 1);
      ids.set(block.id, twin === undefined ? block.id : ids.get(twin.id)!);
    }
    before = blocks;
    return {
      at,
      blocks: blocks.map((block) => ({ ...block, id: ids.get(block.id)! })),
      clashes: clashes.map(([one, other]) => [ids.get(one)!, ids.get(other)!] as const),
    };
  });
};

export function findTextProblems(
  measured: ReadonlyArray<TextSample>,
  film: { readonly step: number; readonly shortSide: number },
): ReadonlyArray<string> {
  if (measured.every(({ blocks }) => blocks.length === 0)) {
    return [
      "No HTML or SVG text was found, so none was checked. If words are drawn on a canvas, look for overlaps, cut words and short stays yourself.",
    ];
  }
  const samples = followRedrawn(measured);
  const { step } = film;
  const readable = film.shortSide * READABLE_SHARE;
  // A flash or a sample that fell between two states does not end a stay.
  const gap = Math.max(0.3, step * 1.5);
  const stays = new Map<number, Array<Stay>>();
  const clashes = new Map<string, Array<{ from: number; to: number; texts: [string, string] }>>();
  for (const { at, blocks, clashes: pairs } of samples) {
    for (const block of blocks) {
      const mine = stays.get(block.id) ?? [];
      stays.set(block.id, mine);
      const last = mine.at(-1);
      const same =
        last !== undefined &&
        at - last.to <= gap + 1e-6 &&
        (last.now.includes(block.text) ||
          block.text.includes(last.now) ||
          // Digits that count and text that is typed over change faster than anyone reads.
          at - last.nowSince < 0.4);
      if (!same) {
        mine.push({
          ...block,
          from: at,
          to: at,
          now: block.text,
          nowSince: at,
          whole: !block.cut,
          cutAtRest: 0,
        });
        continue;
      }
      // Text in a slow push of the camera counts as resting, a ticker or a line that slides in does not.
      const pause = at - last.to;
      if (
        block.cut &&
        Math.hypot(block.x - last.x, block.y - last.y) < SLOW_PIXELS_PER_SECOND * pause
      ) {
        last.cutAtRest += pause;
      }
      if (block.text !== last.now) last.nowSince = at;
      if (block.text.length >= last.text.length) last.text = block.text;
      Object.assign(last, { to: at, now: block.text, x: block.x, y: block.y });
      last.size = Math.max(last.size, block.size);
      last.whole ||= !block.cut;
    }
    const texts = new Map(blocks.map((block) => [block.id, block.text]));
    for (const [one, other] of pairs) {
      const key = `${one} ${other}`;
      const ranges = clashes.get(key) ?? [];
      clashes.set(key, ranges);
      const last = ranges.at(-1);
      if (last && at - last.to <= gap + 1e-6) last.to = at;
      else ranges.push({ from: at, to: at, texts: [texts.get(one)!, texts.get(other)!] });
    }
  }

  const found: Array<{ readonly at: number; readonly text: string; readonly weight: number }> = [];
  for (const { from, to, texts } of [...clashes.values()].flat()) {
    if (to - from + step < 0.3) continue;
    found.push({
      weight: 1e6,
      at: from,
      text: `${span(from, to + step)}: ${quoted(texts[0])} and ${quoted(texts[1])} lie on each other.`,
    });
  }
  /** How long these words are up without a break, whichever line shows them. */
  const secondsShown = (text: string, { from, to }: Stay) => {
    const shown = samples.filter(({ blocks }) =>
      blocks.some((block) => block.size >= readable && block.text.includes(text)),
    );
    let first = shown.findIndex(({ at }) => at >= from);
    let last = first;
    while (
      last + 1 < shown.length &&
      shown[last + 1]!.at - Math.max(to, shown[last]!.at) <= gap + 1e-6
    )
      last += 1;
    const end = Math.max(to, shown[last]?.at ?? to);
    while (first > 0 && shown[first]!.at - shown[first - 1]!.at <= gap + 1e-6) first -= 1;
    return end - Math.min(from, shown[first]?.at ?? from) + step;
  };
  const small = new Set<string>();
  for (const stay of [...stays.values()].flat()) {
    const seconds = stay.to - stay.from + step;
    if (wordsIn(stay.text) === 0) continue;
    if (!stay.whole && stay.cutAtRest >= 0.5) {
      found.push({
        weight: stay.size,
        at: stay.from,
        text: `${span(stay.from, stay.to + step)}: ${quoted(stay.text)} is cut off or partly covered.`,
      });
    }
    if (stay.size < readable) {
      if (seconds >= 1) small.add(stay.text);
    } else if (
      seconds < secondsToRead(stay.text) * 0.9 &&
      secondsShown(stay.text, stay) < secondsToRead(stay.text) * 0.9
    ) {
      // Often meant, as in a quick pile of receipts, so it never pushes out a cut line.
      found.push({
        weight: stay.size / 1_000,
        at: stay.from,
        text: `${span(stay.from, stay.to + step)}: ${quoted(stay.text)} stays ${seconds.toFixed(1)} s; reading it takes ${secondsToRead(stay.text).toFixed(1)} s or more.`,
      });
    }
  }
  // Not everything fits: the largest text matters most.
  const listed = found
    .toSorted((left, right) => right.weight - left.weight)
    .slice(0, MAX_PROBLEMS)
    .toSorted((left, right) => left.at - right.at)
    .map(({ text }) => text);
  if (found.length > listed.length) {
    listed.push(`And ${found.length - listed.length} more like these.`);
  }
  if (small.size > 0) {
    const examples = [...small].slice(0, 3).map(quoted).join(", ");
    listed.push(
      `Too small to read on a phone (under ${Math.round(readable)} px): ${examples}${small.size > 3 ? ` and ${small.size - 3} more` : ""}. Enlarge what must be read, leave out what need not be there.`,
    );
  }
  return listed;
}
