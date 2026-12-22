import { describe, expect, it } from "vitest";
import { isTabShortcut, shortcutFor, type KeyLike } from "./shortcuts";

const key = (k: string, mods: Partial<KeyLike> = {}, code = ""): KeyLike => ({
  key: k,
  code,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});
const ctrlShift = { ctrlKey: true, shiftKey: true };
const ctrlAltShift = { ctrlKey: true, altKey: true, shiftKey: true };

describe("shortcutFor (Command on the Mac becomes Ctrl, or Ctrl+Shift where plain Ctrl is a line-editing key)", () => {
  it("Ctrl+T opens a tab even in a full-screen program, Ctrl+F searches until a full-screen program takes it", () => {
    expect(shortcutFor(key("t", { ctrlKey: true }))).toEqual({ type: "newTab" });
    expect(shortcutFor(key("f", { ctrlKey: true }))).toEqual({ type: "find" });
    const full = { fullScreen: true };
    // A new tab is the app's even from a running command or a program's screen, as on the Mac.
    expect(shortcutFor(key("t", { ctrlKey: true }), full)).toEqual({ type: "newTab" });
    expect(shortcutFor(key("f", { ctrlKey: true }), full)).toBeNull();
    expect(shortcutFor(key("F", ctrlShift), full)).toEqual({ type: "find" });
  });

  it("a program that owns the screen (vim, tmux, less) keeps Ctrl+T, and Ctrl+Alt+T still opens a tab", () => {
    const program = { fullScreen: true, grid: true, programScreen: true };
    expect(shortcutFor(key("t", { ctrlKey: true }), program)).toBeNull();
    expect(shortcutFor(key("t", { ctrlKey: true, altKey: true }), program)).toEqual({ type: "newTab" });
  });

  it("Ctrl+W is not the app's: it deletes a word; closing is Ctrl+Shift+W, even in a full-screen program", () => {
    expect(shortcutFor(key("w", { ctrlKey: true }))).toBeNull();
    expect(shortcutFor(key("W", ctrlShift))).toEqual({ type: "closePane" });
    expect(shortcutFor(key("W", ctrlShift), { fullScreen: true })).toEqual({ type: "closePane" });
  });

  it("Ctrl+Shift+T reopens the closed tab (Command+Shift+T), Ctrl+Alt+T opens one from a full-screen program, Ctrl+Shift+R renames", () => {
    expect(shortcutFor(key("T", ctrlShift))).toEqual({ type: "reopenTab" });
    expect(shortcutFor(key("t", { ctrlKey: true, altKey: true }))).toEqual({ type: "newTab" });
    expect(shortcutFor(key("t", { ctrlKey: true, altKey: true }), { fullScreen: true })).toEqual({ type: "newTab" });
    expect(shortcutFor(key("R", ctrlShift))).toEqual({ type: "rename" });
  });

  it("Ctrl+Up and Ctrl+Down jump between blocks, with Shift they extend the selection", () => {
    expect(shortcutFor(key("ArrowUp", { ctrlKey: true }))).toEqual({ type: "jumpBlock", offset: -1, extend: false });
    expect(shortcutFor(key("ArrowDown", { ctrlKey: true }))).toEqual({ type: "jumpBlock", offset: 1, extend: false });
    expect(shortcutFor(key("ArrowUp", ctrlShift))).toEqual({ type: "jumpBlock", offset: -1, extend: true });
    expect(shortcutFor(key("ArrowDown", ctrlShift))).toEqual({ type: "jumpBlock", offset: 1, extend: true });
  });

  it("a full-screen program gets plain Ctrl keys, while the Shift forms and Ctrl+digits still work", () => {
    const full = { fullScreen: true };
    for (const k of ["w", "f", "ArrowUp", "ArrowDown"]) expect(shortcutFor(key(k, { ctrlKey: true }), full)).toBeNull();
    expect(shortcutFor(key("2", { ctrlKey: true }), full)).toEqual({ type: "selectTab", index: 1 });
  });

  it("Ctrl+Shift+Up/Down extend the selection also while a command runs, but not on a program's own screen", () => {
    const running = { fullScreen: true };
    expect(shortcutFor(key("ArrowUp", ctrlShift), running)).toEqual({ type: "jumpBlock", offset: -1, extend: true });
    expect(shortcutFor(key("ArrowDown", ctrlShift), running)).toEqual({ type: "jumpBlock", offset: 1, extend: true });
    const grid = { fullScreen: true, grid: true };
    expect(shortcutFor(key("ArrowUp", ctrlShift), grid)).toBeNull();
    expect(shortcutFor(key("ArrowDown", ctrlShift), grid)).toBeNull();
    // Plain Ctrl+arrows still belong to the running command.
    expect(shortcutFor(key("ArrowUp", { ctrlKey: true }), running)).toBeNull();
  });

  it("panes", () => {
    expect(shortcutFor(key("D", ctrlShift))).toEqual({ type: "split", axis: "horizontal" });
    expect(shortcutFor(key("D", ctrlAltShift))).toEqual({ type: "split", axis: "vertical" });
    expect(shortcutFor(key("Enter", ctrlShift))).toEqual({ type: "maximize" });
    expect(shortcutFor(key("F2"))).toEqual({ type: "rename" });
  });

  it("Ctrl+1..8 name the tabs and Ctrl+9 the last one", () => {
    expect(shortcutFor(key("1", { ctrlKey: true }))).toEqual({ type: "selectTab", index: 0 });
    expect(shortcutFor(key("8", { ctrlKey: true }))).toEqual({ type: "selectTab", index: 7 });
    expect(shortcutFor(key("9", { ctrlKey: true }))).toEqual({ type: "lastTab" });
    expect(shortcutFor(key("0", { ctrlKey: true }))).toBeNull();
  });

  it("moves between tabs, panes and moves tabs", () => {
    expect(shortcutFor(key("Tab", { ctrlKey: true }))).toEqual({ type: "adjacentTab", offset: 1 });
    expect(shortcutFor(key("Tab", { ctrlKey: true, shiftKey: true }))).toEqual({ type: "adjacentTab", offset: -1 });
    expect(shortcutFor(key("{", ctrlShift, "BracketLeft"))).toEqual({ type: "adjacentPane", offset: -1 });
    expect(shortcutFor(key("}", ctrlShift, "BracketRight"))).toEqual({ type: "adjacentPane", offset: 1 });
    expect(shortcutFor(key("]", { ctrlKey: true, altKey: true }, "BracketRight"))).toEqual({ type: "adjacentTab", offset: 1 });
    expect(shortcutFor(key("ArrowLeft", ctrlAltShift))).toEqual({ type: "moveTab", offset: -1 });
    expect(shortcutFor(key("ArrowRight", ctrlAltShift))).toEqual({ type: "moveTab", offset: 1 });
  });

  it("Alt+arrows move the focus between panes and Alt+Shift+arrows resize", () => {
    expect(shortcutFor(key("ArrowUp", { altKey: true }))).toEqual({ type: "moveFocus", direction: "up" });
    expect(shortcutFor(key("ArrowRight", { altKey: true, shiftKey: true }))).toEqual({ type: "resizePane", direction: "right" });
  });

  it("view and clipboard", () => {
    expect(shortcutFor(key("B", ctrlShift))).toEqual({ type: "toggleTabs" });
    expect(shortcutFor(key("F", ctrlShift))).toEqual({ type: "find" });
    expect(shortcutFor(key("G", ctrlShift))).toEqual({ type: "toggleGrid" });
    expect(shortcutFor(key("C", ctrlShift))).toEqual({ type: "copy", what: "command" });
    expect(shortcutFor(key("C", ctrlAltShift))).toEqual({ type: "copy", what: "output" });
  });

  it("tells which shortcuts act on the tabs", () => {
    for (const type of ["newTab", "reopenTab", "rename", "selectTab", "lastTab", "adjacentTab"]) expect(isTabShortcut({ type, index: 0, offset: 1 } as never)).toBe(true);
    for (const type of ["closePane", "split", "find", "toggleGrid", "jumpBlock", "copy"]) expect(isTabShortcut({ type } as never)).toBe(false);
  });

  it("never takes the keys a shell needs", () => {
    for (const k of ["c", "d", "l", "r", "z", "u", "a", "e", "k", "w", "g"]) {
      expect(shortcutFor(key(k, { ctrlKey: true }))).toBeNull();
    }
    expect(shortcutFor(key("a"))).toBeNull();
    expect(shortcutFor(key("D", { metaKey: true, ctrlKey: true, shiftKey: true }))).toBeNull();
  });
});
