/**
 * Where, in pixels from the left edge of `container`, the character at `index` of the text laid out in `mirror` starts.
 * The mirror is the coloured copy under the input, which wraps exactly like the input does. Null where the browser cannot
 * measure a range (or the text is not there yet).
 */
export function caretOffsetX(mirror: HTMLElement, container: HTMLElement, index: number): number | null {
  const walker = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const length = node.data.length;
    last = node;
    if (index < seen + length) return rectLeft(node, index - seen, container);
    seen += length;
  }
  return last ? rectLeft(last, last.data.length, container) : null;
}

function rectLeft(node: Text, offset: number, container: HTMLElement): number | null {
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, Math.min(offset + 1, node.data.length));
  if (typeof range.getBoundingClientRect !== "function") return null;
  const rect = range.getClientRects?.()[0] ?? range.getBoundingClientRect();
  if (!rect || (rect.left === 0 && rect.width === 0 && rect.height === 0)) return null;
  return rect.left - container.getBoundingClientRect().left;
}

/** The menu's left edge: at the anchor, but never past the right edge of the room it has. */
export function clampMenuLeft(anchor: number, menuWidth: number, roomWidth: number): number {
  if (roomWidth <= 0) return Math.max(0, anchor);
  return Math.max(0, Math.min(anchor, roomWidth - menuWidth));
}
