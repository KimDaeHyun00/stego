import type { Element, Nodes, Root } from "hast";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import type { ReactElement } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { wordsHast, type WordsHastOptions } from "../../markdown/wordsHast";
import { rehypeSpeechOffsets } from "../../speech/rehypeSpeechOffsets";

export type MarkdownUrlTransform = (url: string, key: string, node: Element) => string;

interface MarkdownRendererOptions {
  readonly markdown: WordsHastOptions;
  readonly components: Partial<Components>;
  readonly urlTransform: MarkdownUrlTransform;
}

// Elements are immutable, so a remount (a thread switch, a row scrolled back into view)
// reuses one instead of parsing again. Parsing is most of the cost of rendering markdown.
// An element and the hast it keeps hold about 20 bytes per source character, so ~10 MB.
const MAX_CACHED_CHARS = 500_000;
interface Rendered {
  readonly key: string;
  readonly tree: Root;
  element?: ReactElement;
}
const rendered = new Map<string, Rendered>();
let cachedChars = 0;
let nextRendererId = 0;
const addSpeechOffsets = rehypeSpeechOffsets();

// A short block still holds a whole element tree.
const ENTRY_OVERHEAD_CHARS = 200;
const entrySize = (key: string) => key.length + ENTRY_OVERHEAD_CHARS;

function remember(key: string, entry: Rendered) {
  // One huge message would otherwise evict everything else.
  if (entrySize(key) > MAX_CACHED_CHARS / 4) return;
  rendered.set(key, entry);
  cachedChars += entrySize(key);
  for (const oldest of rendered.keys()) {
    if (cachedChars <= MAX_CACHED_CHARS) break;
    rendered.delete(oldest);
    cachedChars -= entrySize(oldest);
  }
}

// The markdown each `[label](destination)` link was written as, for copying. Kept here so that a link
// need not follow the message's text, which changes with every streamed update.
const linkSources = new WeakMap<Element, string>();

export function authoredMarkdownLinkSource(node: Element | undefined): string | undefined {
  return node && linkSources.get(node);
}

// A slice keeps the string it was cut from alive. Reused nodes outlive their parse, so without a
// copy a long reply would hold the HTML of every streamed update.
const detached = (value: string) => ` ${value}`.slice(1);

function recordLinkSource(node: Element, text: string) {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return;
  const source = text.slice(start, end);
  if (source.startsWith("[") && source.includes("](")) linkSources.set(node, detached(source));
}

function detachStrings(node: Nodes) {
  if (node.type === "text") node.value = detached(node.value);
  if (node.type !== "element") return;
  const { properties } = node;
  for (const key in properties) {
    const value = properties[key];
    if (typeof value === "string") properties[key] = detached(value);
    else if (Array.isArray(value)) {
      properties[key] = value.map((item) => (typeof item === "string" ? detached(item) : item));
    }
  }
}

/** Equality for hast's plain data, without the `children` of the two nodes themselves. */
function sameNodeData(left: unknown, right: unknown, isNode = false): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  for (const key in leftRecord) {
    if (isNode && key === "children") continue;
    if (!sameNodeData(leftRecord[key], rightRecord[key])) return false;
  }
  for (const key in rightRecord) {
    if (rightRecord[key] !== undefined && !Object.hasOwn(leftRecord, key)) return false;
  }
  return Array.isArray(left) === Array.isArray(right);
}

/** Puts the nodes `next` shares with `previous` into `next`. Returns whether the two are equal. */
function reuseNodes(previous: Nodes | undefined, next: Nodes): boolean {
  let same = previous !== undefined && sameNodeData(previous, next, true);
  if ("children" in next) {
    const known: Nodes[] = previous && "children" in previous ? previous.children : [];
    const children: Nodes[] = next.children;
    same &&= known.length === children.length;
    for (let index = 0; index < children.length; index += 1) {
      if (reuseNodes(known[index], children[index]!)) children[index] = known[index]!;
      else same = false;
    }
  }
  if (!same) detachStrings(next);
  return same;
}

/** Renders markdown with Words, keeping one parse cache per option set. */
export function createMarkdownRenderer({
  markdown,
  components,
  urlTransform,
}: MarkdownRendererOptions) {
  const keyPrefix = `${nextRendererId++}\u0000`;
  // The streamed parses on screen. A list, or a reply whose syntax spans blocks, is parsed whole on
  // each update; nodes that keep their identity let React skip what is drawn already.
  const streamed = new Set<Rendered>();

  // URL attributes, as react-markdown transformed them.
  const prepare = (node: Nodes, text: string) => {
    if (!("children" in node)) return;
    for (const child of node.children) {
      if (child.type !== "element") continue;
      if (child.tagName === "a") recordLinkSource(child, text);
      const { properties } = child;
      for (const key in properties) {
        if (!Object.hasOwn(urlAttributes, key)) continue;
        const tags = urlAttributes[key];
        if (tags === null || tags?.includes(child.tagName)) {
          properties[key] = urlTransform(String(properties[key] || ""), key, child);
        }
      }
      prepare(child, text);
    }
  };

  const parse = (text: string, offset = 0): Rendered => {
    // Read aloud addresses the whole reply, even when this tree covers just one of its blocks.
    const key = `${keyPrefix}${offset}\u0000${text}`;
    const cached = rendered.get(key);
    if (cached !== undefined) {
      // Refresh its place in the eviction order.
      rendered.delete(key);
      rendered.set(key, cached);
      return cached;
    }
    let previous: Rendered | undefined;
    for (const entry of streamed) {
      if (entry.key === key) return entry;
      if (key.startsWith(entry.key) && entry.key.length > (previous?.key.length ?? 0)) {
        previous = entry;
      }
    }
    const tree = wordsHast(text, markdown);
    addSpeechOffsets(tree, offset);
    prepare(tree, text);
    if (previous !== undefined) reuseNodes(previous.tree, tree);
    return { key, tree };
  };

  return {
    /** A cached entry, or a fresh one that `remember` can keep. Cached trees are shared, so callers must not change them. */
    parse,
    element: (entry: Rendered): ReactElement =>
      (entry.element ??= toJsxRuntime(entry.tree, {
        Fragment,
        components,
        ignoreInvalidStyle: true,
        jsx,
        jsxs,
        passKeys: true,
        passNode: true,
      })),
    remember(entry: Rendered) {
      if (!rendered.has(entry.key)) remember(entry.key, entry);
    },
    /** Lets the parse of a longer text at the same offset reuse this one's nodes, until `release`. */
    retain(entry: Rendered) {
      streamed.add(entry);
    },
    release(entry: Rendered) {
      streamed.delete(entry);
    },
  };
}
