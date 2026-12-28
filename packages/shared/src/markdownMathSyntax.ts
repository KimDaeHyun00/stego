/** Messages without these characters skip math parsing entirely. */
export function mayContainMath(text: string): boolean {
  return (
    mayContainDollarMath(text) ||
    text.includes("\\(") ||
    text.includes("\\[") ||
    /(?:(?<!`)`{3,}|(?<!~)~{3,})[ \t]*math\b/.test(text)
  );
}

/**
 * A `$` formula needs a closing `$` (or the second `$` of `$$`) after another `$` on its line and
 * not right after a space (micromark reads a tab as virtual spaces, which still close). So `$skill`
 * chips and prices skip the parser.
 */
function mayContainDollarMath(text: string): boolean {
  let opened = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\n" || char === "\r") {
      opened = false;
    } else if (char === "$") {
      if (opened && text[index - 1] !== " ") return true;
      opened = true;
    }
  }
  return false;
}
