import { describe, expect, it } from "vitest";
import { controlEdit, lineEnd, lineStart, wordBackward } from "./lineEdit";

const apply = (text: string, start: number, key: string, end = start): { text: string; cursor: number } | null => {
  const edit = controlEdit(key, text, start, end);
  if (!edit) return null;
  if (!("range" in edit)) return { text, cursor: edit.cursor };
  return { text: text.slice(0, edit.range[0]) + edit.insert + text.slice(edit.range[1]), cursor: edit.cursor };
};

describe("lines", () => {
  it("finds the start and the end of the line the cursor is on", () => {
    const text = "one\ntwo three\nfour";
    expect(lineStart(text, 6)).toBe(4);
    expect(lineEnd(text, 6)).toBe(13);
    expect(lineStart(text, 0)).toBe(0);
    expect(lineStart(text, 4)).toBe(4);
    expect(lineEnd(text, text.length)).toBe(text.length);
    expect(lineEnd(text, 3)).toBe(3);
  });
});

describe("Control+W", () => {
  it("cuts the word before the cursor and the spaces between", () => {
    expect(wordBackward("git commit  ", 12)).toBe(4);
    expect(wordBackward("git commit", 10)).toBe(4);
    expect(wordBackward("git commit", 3)).toBe(0);
    expect(wordBackward("   ", 3)).toBe(0);
    expect(wordBackward("", 0)).toBe(0);
  });

  it("treats a run of symbols as one word, apart from the letters next to it", () => {
    expect(wordBackward("ls --flag", 9)).toBe(5);
    expect(wordBackward("ls --", 5)).toBe(3);
    expect(wordBackward("cd src/app", 10)).toBe(7);
    expect(wordBackward("cd ação", 7)).toBe(3);
  });
});

describe("the Control keys of the input line", () => {
  it("A and E go to the start and the end of the current line, not of the whole text", () => {
    const text = "one\ntwo three";
    expect(apply(text, 8, "a")).toEqual({ text, cursor: 4 });
    expect(apply(text, 6, "e")).toEqual({ text, cursor: 13 });
    expect(apply(text, 1, "e")).toEqual({ text, cursor: 3 });
  });

  it("U cuts back to the start of the line and K forward to its end, leaving the other lines alone", () => {
    expect(apply("one\ntwo three", 8, "u")).toEqual({ text: "one\nthree", cursor: 4 });
    expect(apply("one\ntwo three\nfour", 8, "k")).toEqual({ text: "one\ntwo \nfour", cursor: 8 });
    expect(apply("one\ntwo", 3, "k")).toEqual({ text: "one\ntwo", cursor: 3 });
    expect(apply("one", 0, "u")).toEqual({ text: "one", cursor: 0 });
  });

  it("D deletes the character after the cursor, a whole emoji at once", () => {
    expect(apply("abc", 1, "d")).toEqual({ text: "ac", cursor: 1 });
    expect(apply("a😀b", 1, "d")).toEqual({ text: "ab", cursor: 1 });
    expect(apply("abc", 3, "d")).toEqual({ text: "abc", cursor: 3 });
  });

  it("with a selection, U K W and D delete the selection", () => {
    for (const key of ["u", "k", "w", "d"]) expect(apply("abcdef", 1, key, 4)).toEqual({ text: "aef", cursor: 1 });
  });

  it("W cuts the word", () => {
    expect(apply("git status --short", 18, "w")).toEqual({ text: "git status --", cursor: 13 });
  });

  it("is not an editing key for the others", () => {
    expect(controlEdit("c", "x", 0, 0)).toBeNull();
    expect(controlEdit("t", "x", 0, 0)).toBeNull();
  });
});
