/** Where the Control-key edits of the input line act. Positions are UTF-16 offsets into the text. */

/** Start of the line the position is on (the text after the previous line break). */
export function lineStart(text: string, at: number): number {
  return text.lastIndexOf("\n", at - 1) + 1;
}

/** End of the line the position is on (before the next line break, or the end of the text). */
export function lineEnd(text: string, at: number): number {
  const next = text.indexOf("\n", at);
  return next < 0 ? text.length : next;
}

const isWord = (char: string): boolean => /[\p{L}\p{N}_]/u.test(char);
const isSpace = (char: string): boolean => /\s/.test(char);

/**
 * Where Control+W stops: back over the spaces before the position, then over one word or one run of symbols,
 * the way the Mac's text field cuts a word.
 */
export function wordBackward(text: string, at: number): number {
  let index = at;
  const chars = Array.from(text.slice(0, at));
  while (chars.length > 0 && isSpace(chars[chars.length - 1]!)) index -= chars.pop()!.length;
  if (chars.length === 0) return index;
  const word = isWord(chars[chars.length - 1]!);
  while (chars.length > 0 && !isSpace(chars[chars.length - 1]!) && isWord(chars[chars.length - 1]!) === word) index -= chars.pop()!.length;
  return index;
}

/** The one character after the position as a whole (a pair of surrogates counts as one). */
export function nextChar(text: string, at: number): number {
  const char = Array.from(text.slice(at, at + 2))[0];
  return at + (char?.length ?? 0);
}

export type Edit = { range: [number, number]; insert: string; cursor: number } | { cursor: number };

/** The edit a Control key makes on the input line, or null for a key that is not an editing one. */
export function controlEdit(key: string, text: string, start: number, end: number): Edit | null {
  const selected = start !== end;
  switch (key) {
    case "a": return { cursor: lineStart(text, start) };
    case "e": return { cursor: lineEnd(text, end) };
    case "u": return selected ? { range: [start, end], insert: "", cursor: start } : { range: [lineStart(text, start), start], insert: "", cursor: lineStart(text, start) };
    case "k": return selected ? { range: [start, end], insert: "", cursor: start } : { range: [start, text[start] === "\n" ? start : lineEnd(text, start)], insert: "", cursor: start };
    case "w": return selected ? { range: [start, end], insert: "", cursor: start } : { range: [wordBackward(text, start), start], insert: "", cursor: wordBackward(text, start) };
    case "d": return selected ? { range: [start, end], insert: "", cursor: start } : { range: [start, nextChar(text, start)], insert: "", cursor: start };
    default: return null;
  }
}
