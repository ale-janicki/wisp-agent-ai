/** Markdown highlighting of the editor, ported from the Mac's `BrainSyntax` (core/Sources/WispCore/BrainApp/BrainSyntax.swift): same patterns, same order. */
export type SyntaxKind =
  | "heading"
  | "bold"
  | "italic"
  | "strike"
  | "highlight"
  | "code"
  | "codeBlock"
  | "fence"
  | "wikilink"
  | "link"
  | "tag"
  | "quote"
  | "marker"
  | "comment"
  | "frontmatter";
export type Span = { start: number; end: number; kind: SyntaxKind };

/** The Mac highlights the whole text up to this size and only the visible window beyond it; here a larger note is shown plain. */
export const FULL_LIMIT = 150_000;

const HEADING = /^(#{1,6})[ \t]+.*$/gm;
const QUOTE = /^[ \t]*>.*$/gm;
const MARKER = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t])?/gm;
const BOLD = /(\*\*|__)(?=\S)(.+?)(?<=\S)\1/gm;
const ITALIC = /(?<![\w*])(\*|_)(?=[^\s*_])(.+?)(?<=[^\s*_])\1(?![\w*])/gm;
const STRIKE = /~~(?=\S)(.+?)(?<=\S)~~/gm;
const HIGHLIGHT = /==(?=\S)(.+?)(?<=\S)==/gm;
const INLINE_CODE = /(`+)(?!`)(.+?)(?<!`)\1(?!`)/gm;
const WIKILINK = /!?\[\[[^[\]\n]*\]\]/gm;
const LINK = /\[[^[\]\n]*\]\([^)\n]*\)/gm;
const TAG = /(?<![\w&/#])#(?=[\w/-]*[A-Za-z\p{L}])[\w/-]+/gmu;
const COMMENT = /%%[\s\S]*?%%/gm;

/** Splits into lines keeping each one's offsets (the terminator belongs to its line, like NSString.lineRange). */
function lines(text: string): { start: number; end: number; content: string }[] {
  const out: { start: number; end: number; content: string }[] = [];
  let at = 0;
  while (at < text.length) {
    const next = text.indexOf("\n", at);
    const end = next < 0 ? text.length : next + 1;
    out.push({ start: at, end, content: text.slice(at, next < 0 ? text.length : next).replace(/\r$/, "") });
    at = end;
  }
  return out;
}

export function spans(text: string): Span[] {
  const found: Span[] = [];
  const code: [number, number][] = [];
  let fence: string | null = null;
  let inFront = text.startsWith("---");
  let first = true;
  for (const line of lines(text)) {
    const trimmed = line.content.trim();
    if (inFront) {
      if (first && trimmed !== "---") inFront = false;
      else {
        found.push({ start: line.start, end: line.end, kind: "frontmatter" });
        code.push([line.start, line.end]);
        if (!first && (trimmed === "---" || trimmed === "...")) inFront = false;
      }
    } else if (fence !== null) {
      found.push({ start: line.start, end: line.end, kind: "codeBlock" });
      code.push([line.start, line.end]);
      if (trimmed.startsWith(fence)) {
        found.push({ start: line.start, end: line.end, kind: "fence" });
        fence = null;
      }
    } else if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      fence = trimmed.slice(0, 3);
      found.push({ start: line.start, end: line.end, kind: "codeBlock" }, { start: line.start, end: line.end, kind: "fence" });
      code.push([line.start, line.end]);
    }
    first = false;
  }
  const outside = (start: number, end: number) => !code.some(([a, b]) => Math.min(b, end) > Math.max(a, start));
  const run = (expression: RegExp, kind: SyntaxKind) => {
    for (const match of text.matchAll(expression)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (end > start && outside(start, end)) found.push({ start, end, kind });
    }
  };
  run(HEADING, "heading");
  run(QUOTE, "quote");
  run(MARKER, "marker");
  run(BOLD, "bold");
  run(ITALIC, "italic");
  run(STRIKE, "strike");
  run(HIGHLIGHT, "highlight");
  run(INLINE_CODE, "code");
  run(WIKILINK, "wikilink");
  run(LINK, "link");
  run(TAG, "tag");
  run(COMMENT, "comment");
  return found;
}

export type Segment = { text: string; kinds: SyntaxKind[] };

/** Cuts the text at every span edge, each piece carrying the kinds that cover it (later spans win in the stylesheet, as on the Mac). */
export function segments(text: string, found: Span[]): Segment[] {
  const cuts = new Set<number>([0, text.length]);
  for (const s of found) {
    cuts.add(Math.min(s.start, text.length));
    cuts.add(Math.min(s.end, text.length));
  }
  const edges = [...cuts].sort((a, b) => a - b);
  const out: Segment[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const start = edges[i]!;
    const end = edges[i + 1]!;
    if (end <= start) continue;
    const kinds = found.filter((s) => s.start <= start && s.end >= end).map((s) => s.kind);
    out.push({ text: text.slice(start, end), kinds });
  }
  return out;
}
