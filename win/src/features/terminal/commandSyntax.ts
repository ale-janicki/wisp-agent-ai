/** The colours of the command line: which words are programs (and whether they exist), strings, flags and paths. */
export type SpanKind = { kind: "command"; resolved: boolean } | { kind: "string" } | { kind: "flag" } | { kind: "path" };
export type Span = { start: number; end: number } & SpanKind;

const PREFIXES = new Set([
  "sudo", "time", "exec", "command", "builtin", "nohup", "nice", "env", "xargs", "then", "do", "else", "elif", "if", "while", "until", "!", "{",
  "call", "start",
]);

const isSpace = (unit: number): boolean => unit === 0x20 || unit === 0x09;
const isBreak = (unit: number): boolean => unit === 0x0a || unit === 0x3b || unit === 0x7c || unit === 0x26 || unit === 0x29 || unit === 0x3c || unit === 0x3e;
const isAssignment = (word: string): boolean => /^[\p{L}_][\p{L}\p{N}_]*=/u.test(word);

/** A path on Windows or Unix style: `/x`, `~`, `./x`, `../x`, `.\x`, `..\x`, `C:\x`, `C:/x`, `\\server\share`. */
const isPath = (word: string): boolean => /^(\/|~|\.\.?[\\/]|[A-Za-z]:[\\/]|\\\\)/.test(word);

const EXECUTABLE_EXTENSION = /\.(exe|cmd|bat|com|ps1)$/i;

/** Which words are programs: the shell's builtins and everything on the PATH (its list is read again when it changes). */
export function programLookup(builtins: readonly string[], executables: () => readonly string[]): { isProgram: (word: string) => boolean; isPrefixOfProgram: (word: string) => boolean } {
  const known = new Set(builtins.map((name) => name.toLowerCase()));
  let source: readonly string[] | null = null;
  let names: string[] = [];
  let set = new Set<string>();
  const current = (): string[] => {
    const list = executables();
    if (list !== source) {
      source = list;
      names = list.map((name) => name.toLowerCase());
      set = new Set(names);
    }
    return names;
  };
  const bare = (word: string): string => word.toLowerCase().replace(EXECUTABLE_EXTENSION, "");
  return {
    isProgram: (word) => known.has(word.toLowerCase()) || (current(), set.has(bare(word))),
    isPrefixOfProgram: (word) => {
      const lower = word.toLowerCase();
      return [...known].some((name) => name.startsWith(lower)) || current().some((name) => name.startsWith(lower));
    },
  };
}

export function commandSpans(text: string, isProgram: (word: string) => boolean, isPrefixOfProgram: (word: string) => boolean = () => false): Span[] {
  const spans: Span[] = [];
  const length = text.length;
  let index = 0;
  let commandPosition = true;
  while (index < length) {
    const unit = text.charCodeAt(index);
    if (unit === 0x0a || unit === 0x3b || unit === 0x7c || unit === 0x26 || unit === 0x28) {
      commandPosition = true;
      index += 1;
      continue;
    }
    if (isSpace(unit) || unit === 0x29 || unit === 0x3c || unit === 0x3e) {
      index += 1;
      continue;
    }
    const start = index;
    let quoted = false;
    let quote = 0;
    while (index < length) {
      const current = text.charCodeAt(index);
      if (quote !== 0) {
        if (current === 0x5c && quote === 0x22 && index + 1 < length) index += 1;
        else if (current === quote) quote = 0;
      } else if (current === 0x27 || current === 0x22) {
        quote = current;
        if (index === start) quoted = true;
      } else if ((current === 0x5c || current === 0x60) && index + 1 < length) {
        // an escaped character (backslash, or PowerShell's backtick) belongs to the word whatever it is
        index += 1;
      } else if (isSpace(current) || isBreak(current)) {
        break;
      }
      index += 1;
    }
    index = Math.min(index, length);
    const word = text.slice(start, index);
    const complete = index < length;
    if (commandPosition && !quoted && isAssignment(word)) continue;
    if (quoted) {
      spans.push({ start, end: index, kind: "string" });
      commandPosition = false;
    } else if (commandPosition) {
      const resolved = /[\\/]/.test(word) || word.startsWith("~") || isProgram(word) || (!complete && isPrefixOfProgram(word));
      spans.push({ start, end: index, kind: "command", resolved });
      commandPosition = PREFIXES.has(word);
    } else if (word.startsWith("-") && word.length > 1) {
      spans.push({ start, end: index, kind: "flag" });
    } else if (isPath(word)) {
      spans.push({ start, end: index, kind: "path" });
    }
  }
  return spans;
}
