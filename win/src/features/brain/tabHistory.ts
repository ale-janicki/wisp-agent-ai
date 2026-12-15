/** Back/forward trail of one tab (the Mac keeps one per tab). */
export type History = { stack: string[]; pos: number };

export const fresh = (path: string): History => ({ stack: [path], pos: 0 });

export const visit = (history: History, path: string): History =>
  history.stack[history.pos] === path ? history : { stack: [...history.stack.slice(0, history.pos + 1), path], pos: history.pos + 1 };

export const canStep = (history: History | undefined, delta: -1 | 1): boolean =>
  history !== undefined && history.stack[history.pos + delta] !== undefined;

export const step = (history: History, delta: -1 | 1): { history: History; path: string } | null => {
  const path = history.stack[history.pos + delta];
  return path === undefined ? null : { history: { stack: history.stack, pos: history.pos + delta }, path };
};

/** Applies a move or rename to every entry of the trail. */
export const rewrite = (history: History, change: (path: string) => string): History => ({ stack: history.stack.map(change), pos: history.pos });

/** Drops the entries `gone` matches, keeping the position on the entry it was on (or the nearest before it). */
export const prune = (history: History, gone: (path: string) => boolean): History => {
  const kept = history.stack.filter((p) => !gone(p));
  const before = history.stack.slice(0, history.pos + 1).filter((p) => !gone(p)).length;
  return { stack: kept, pos: Math.max(0, Math.min(kept.length - 1, before - 1)) };
};
