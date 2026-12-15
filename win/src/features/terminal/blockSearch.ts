import type { StyledLine } from "./styled";

/** One occurrence of the query. The offsets are UTF-16 positions in the command, or in the text of one output line. */
export type BlockMatch = { blockId: number; field: "command" | "output"; line: number; start: number; end: number };

export const SEARCH_LIMIT_PER_FIELD = 5_000;

/** Lower case and no accents, one character for one character, so the positions found in the folded text are the original ones. */
function foldChar(char: string): string {
  const folded = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (folded.length === char.length) return folded;
  const lower = char.toLowerCase();
  return lower.length === char.length ? lower : char;
}

export function fold(text: string): string {
  let out = "";
  for (const char of text) out += foldChar(char);
  return out;
}

function occurrences(haystack: string, needle: string, limit: number): [number, number][] {
  const found: [number, number][] = [];
  let from = 0;
  while (from < haystack.length && found.length < limit) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) break;
    found.push([at, at + needle.length]);
    from = at + needle.length;
  }
  return found;
}

export type SearchableBlock = { id: number; command: string; output: readonly StyledLine[] | null };

/** Every occurrence, in the order the blocks are read: for each block its command, then its output line by line. */
export function findMatches(query: string, blocks: readonly SearchableBlock[], limit = SEARCH_LIMIT_PER_FIELD): BlockMatch[] {
  const needle = fold(query.replace(/[\r\n]+/g, " "));
  if (needle === "") return [];
  const result: BlockMatch[] = [];
  for (const block of blocks) {
    const command = fold(block.command.replace(/\n+$/, ""));
    for (const [start, end] of occurrences(command, needle, limit)) result.push({ blockId: block.id, field: "command", line: 0, start, end });
    let count = 0;
    const lines = block.output ?? [];
    for (let line = 0; line < lines.length && count < limit; line++) {
      const text = lines[line]!.text;
      if (text === "") continue;
      for (const [start, end] of occurrences(fold(text), needle, limit - count)) {
        result.push({ blockId: block.id, field: "output", line, start, end });
        count += 1;
      }
    }
  }
  return result;
}

export type Mark = { start: number; end: number; current: boolean };
export type BlockMarks = { command: Mark[]; output: Map<number, Mark[]> };

/** The matches of each block as the marks its row draws; the current match is the one the counter is on. */
export function marksByBlock(matches: readonly BlockMatch[], current: number | null): Map<number, BlockMarks> {
  const result = new Map<number, BlockMarks>();
  matches.forEach((match, index) => {
    let entry = result.get(match.blockId);
    if (!entry) {
      entry = { command: [], output: new Map() };
      result.set(match.blockId, entry);
    }
    const mark: Mark = { start: match.start, end: match.end, current: index === current };
    if (match.field === "command") entry.command.push(mark);
    else {
      const line = entry.output.get(match.line);
      if (line) line.push(mark);
      else entry.output.set(match.line, [mark]);
    }
  });
  return result;
}
