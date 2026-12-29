import type { Element } from "hast";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { authoredMarkdownLinkSource, createMarkdownRenderer } from "./markdownRenderer";

// Visible in the markup, so every URL attribute must pass through it.
const urlTransform = (url: string) => `${url}#seen`;

const newRenderer = () =>
  createMarkdownRenderer({
    markdown: { math: false, breaks: false, escapeHtml: false, insights: false, extensions: {} },
    components: {},
    urlTransform,
  });

describe("createMarkdownRenderer", () => {
  const renderer = newRenderer();
  const render = (text: string) => renderer.element(renderer.parse(text));
  const renderAndRemember = (text: string) => {
    const entry = renderer.parse(text);
    renderer.remember(text, entry);
    return renderer.element(entry);
  };

  it("passes every URL attribute through the transform", () => {
    const html = renderToStaticMarkup(
      render('![shot](./shot.png) and [a link](https://example.com "t") and <img src="b.png">'),
    );
    expect(html).toContain('src="./shot.png#seen"');
    expect(html).toContain('href="https://example.com#seen"');
    expect(html).toContain('src="b.png#seen"');
  });

  it("reuses a remembered message's element", () => {
    const element = renderAndRemember("# Title\n\nText with `code` and **bold**.");
    expect(render("# Title\n\nText with `code` and **bold**.")).toBe(element);
  });

  it("keeps a streamed reply's unchanged nodes and still matches a fresh parse at every length", () => {
    // Later text turns earlier text into a list item's paragraph, a table, a heading or a footnote.
    const reply = [
      "See [the file](src/a.ts) and the note[^1].",
      "- one\n- two with `code`\n\n  and more\n- three",
      "| a | b |\n| - | - |\n| 1 | **2** |",
      "Title\n---",
      "```ts\nconst x = 1;\n```",
      "[^1]: The note",
    ].join("\n\n");
    const streamed = newRenderer();
    const fresh = newRenderer();
    let shown = streamed.parse("");
    for (let length = 1; length <= reply.length; length += 1) {
      const text = reply.slice(0, length);
      const entry = streamed.parse(text);
      expect(entry.tree).toEqual(fresh.parse(text).tree);
      streamed.release(shown);
      streamed.retain(text, entry);
      shown = entry;
    }

    const longer = streamed.parse(`${reply} is longer`);
    expect(longer.tree.children[0]).toBe(shown.tree.children[0]);
    expect(longer.tree.children.at(-1)).not.toBe(shown.tree.children.at(-1));
    const link = (longer.tree.children[0] as Element).children[1] as Element;
    expect(authoredMarkdownLinkSource(link)).toBe("[the file](src/a.ts)");
  });
});
