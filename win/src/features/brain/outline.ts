import { frontmatterEnd } from "./markdown";

export type Heading = { level: number; text: string; line: number };

const cleanHeading = (raw: string) =>
  raw
    .replace(/\s+#+\s*$/, "")
    .replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
    .replace(/[*_`~=]/g, "")
    .trim();

/** Walks the lines outside frontmatter and code fences. */
function bodyLines(lines: string[], start: number, visit: (line: string, index: number) => void) {
  let fence: string | null = null;
  lines.forEach((line, index) => {
    if (index < start) return;
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker[0]!;
      else if (marker[0] === fence) fence = null;
      return;
    }
    if (fence === null) visit(line, index);
  });
}

/** The outline of a note: ATX headings outside frontmatter and code fences, with their 0-based line. */
export function headings(text: string): Heading[] {
  const lines = text.split("\n");
  const found: Heading[] = [];
  bodyLines(lines, frontmatterEnd(lines), (line, index) => {
    const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    const title = match ? cleanHeading(match[2]!) : "";
    if (match && title) found.push({ level: match[1]!.length, text: title, line: index });
  });
  return found;
}

const INLINE_TAG = /(^|[\s(])#([\w/-]*[\p{L}][\w/\p{L}-]*)/gu;

/** The tags written in the frontmatter (`tags:` as a list or inline) and in the body, in order, without repeats. */
export function noteTags(text: string): string[] {
  const lines = text.replace(/%%[\s\S]*?%%/g, "").split("\n");
  const start = frontmatterEnd(lines);
  const seen = new Set<string>();
  const add = (tag: string) => {
    const clean = tag.replace(/^#/, "").trim();
    if (clean && /\p{L}/u.test(clean)) seen.add(clean);
  };
  const unquote = (value: string) => value.replace(/^["']|["']$/g, "");
  for (let i = 1; i < start - 1; i++) {
    const m = /^tags?\s*:\s*(.*)$/i.exec(lines[i]!);
    if (!m) continue;
    const inline = m[1]!.replace(/^\[|\]$/g, "").trim();
    if (inline) inline.split(",").forEach((t) => add(unquote(t.trim())));
    else for (let j = i + 1; j < start - 1 && /^\s*-\s+/.test(lines[j]!); j++) add(unquote(lines[j]!.replace(/^\s*-\s+/, "").trim()));
  }
  bodyLines(lines, start, (line) => {
    if (/^#{1,6}\s/.test(line)) return;
    for (const m of line.replace(/`[^`]*`/g, "").matchAll(INLINE_TAG)) add(m[2]!);
  });
  return [...seen];
}

/** The most used tags of the whole brain, ties by name. */
export function topTags(counts: Record<string, number>, limit = 25): [string, number][] {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
}
