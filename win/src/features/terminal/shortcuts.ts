import type { CopyKind } from "./blocks";
import type { Axis, Direction } from "./layout";

export type KeyLike = { key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean };

export type Shortcut =
  | { type: "newTab" }
  | { type: "closePane" }
  | { type: "reopenTab" }
  | { type: "split"; axis: Axis }
  | { type: "maximize" }
  | { type: "rename" }
  | { type: "selectTab"; index: number }
  | { type: "lastTab" }
  | { type: "adjacentTab"; offset: 1 | -1 }
  | { type: "adjacentPane"; offset: 1 | -1 }
  | { type: "moveTab"; offset: 1 | -1 }
  | { type: "moveFocus"; direction: Direction }
  | { type: "resizePane"; direction: Direction }
  | { type: "toggleTabs" }
  | { type: "find" }
  | { type: "toggleGrid" }
  | { type: "jumpBlock"; offset: 1 | -1; extend: boolean }
  | { type: "copy"; what: CopyKind };

const ARROWS: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };

/**
 * fullScreen: a program owns the keys (vim, htop, less, or any running command), so plain Ctrl+letter and Ctrl+arrow belong to it.
 *
 * The Mac app takes Command for the app and leaves Control to the line editor. Windows has only Ctrl, so:
 *  - a Command shortcut whose letter is not a line-editing key keeps the plain Ctrl (Ctrl+T, Ctrl+F, Ctrl+1..9, Ctrl+Tab);
 *  - one whose letter is an editing key (W, D, A, E, U, K, R, L, C) becomes Ctrl+Shift (Ctrl+Shift+W, Ctrl+Shift+D);
 *  - one that already uses Shift on the Mac becomes Ctrl+Shift too (Ctrl+Shift+T reopens, Ctrl+Shift+R renames);
 *  - a Mac Command+Shift+Control chord becomes Ctrl+Alt+Shift.
 */
export type ShortcutContext = {
  fullScreen?: boolean;
  /** The pane shows the program's own screen (not the block list): no block selection to move, so the arrows are the program's. */
  grid?: boolean;
  /** A full-screen program (alternate screen, mouse tracking, an interactive command) owns the screen: it keeps Ctrl+T. */
  programScreen?: boolean;
};

export function shortcutFor(e: KeyLike, context: ShortcutContext = {}): Shortcut | null {
  if (e.metaKey) return null;
  const { ctrlKey: ctrl, shiftKey: shift, altKey: alt } = e;
  const letter = e.key.length === 1 ? e.key.toLowerCase() : "";
  const arrow = ARROWS[e.key];

  if (e.key === "F2" && !ctrl && !alt && !shift) return { type: "rename" };
  if (!ctrl && alt && arrow) return shift ? { type: "resizePane", direction: arrow } : { type: "moveFocus", direction: arrow };
  if (!ctrl) return null;

  if (!shift && !alt) {
    if (e.key === "Tab") return { type: "adjacentTab", offset: 1 };
    if (/^[1-9]$/.test(e.key)) return e.key === "9" ? { type: "lastTab" } : { type: "selectTab", index: Number(e.key) - 1 };
    // A new tab is the app's with the prompt idle or a normal command running; a program that owns the screen (vim, tmux, less)
    // keeps Ctrl+T (Ctrl+Alt+T always opens one). Windows sends Ctrl+T to programs, unlike the Mac's Command+T.
    if (letter === "t") return context.programScreen ? null : { type: "newTab" };
    if (context.fullScreen) return null;
    if (e.key === "ArrowUp") return { type: "jumpBlock", offset: -1, extend: false };
    if (e.key === "ArrowDown") return { type: "jumpBlock", offset: 1, extend: false };
    if (letter === "f") return { type: "find" };
    return null;
  }
  if (shift && !alt) {
    if (e.key === "Tab") return { type: "adjacentTab", offset: -1 };
    if (e.key === "Enter") return { type: "maximize" };
    if (e.code === "BracketLeft" || e.key === "{" || e.key === "[") return { type: "adjacentPane", offset: -1 };
    if (e.code === "BracketRight" || e.key === "}" || e.key === "]") return { type: "adjacentPane", offset: 1 };
    // As on the Mac, extending the selection also works while a command runs: only a program showing its own screen owns the arrows.
    if (!context.grid && e.key === "ArrowUp") return { type: "jumpBlock", offset: -1, extend: true };
    if (!context.grid && e.key === "ArrowDown") return { type: "jumpBlock", offset: 1, extend: true };
    switch (letter) {
      case "t": return { type: "reopenTab" };
      case "w": return { type: "closePane" };
      case "r": return { type: "rename" };
      case "d": return { type: "split", axis: "horizontal" };
      case "b": return { type: "toggleTabs" };
      case "f": return { type: "find" };
      case "g": return { type: "toggleGrid" };
      // The Mac's Command+Shift+C: the command only (Command+C, command and output, is Ctrl+C in the block list).
      case "c": return { type: "copy", what: "command" };
      default: return null;
    }
  }
  if (alt && !shift) {
    if (e.code === "BracketLeft" || e.key === "[") return { type: "adjacentTab", offset: -1 };
    if (e.code === "BracketRight" || e.key === "]") return { type: "adjacentTab", offset: 1 };
    // A new tab from a full-screen program, which keeps plain Ctrl+T.
    if (letter === "t") return { type: "newTab" };
    return null;
  }
  if (e.key === "ArrowLeft") return { type: "moveTab", offset: -1 };
  if (e.key === "ArrowRight") return { type: "moveTab", offset: 1 };
  switch (letter) {
    case "d": return { type: "split", axis: "vertical" };
    case "c": return { type: "copy", what: "output" };
    default: return null;
  }
}

/** The shortcuts that act on the tabs, which work whenever the Terminal screen is in front, even with no pane focused. */
export const isTabShortcut = (shortcut: Shortcut): boolean =>
  shortcut.type === "newTab" ||
  shortcut.type === "reopenTab" ||
  shortcut.type === "rename" ||
  shortcut.type === "selectTab" ||
  shortcut.type === "lastTab" ||
  shortcut.type === "adjacentTab";
