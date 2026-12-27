// The queue API counts Unicode code points, while slice uses UTF-16 offsets.
export function queuePreview(text: string, limit: number) {
  if (text.length <= limit) return { text, truncated: false };
  let end = 0;
  for (let count = 0; count < limit && end < text.length; count++) {
    end += text.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  return { text: text.slice(0, end), truncated: end < text.length };
}
