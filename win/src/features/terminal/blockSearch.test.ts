import { describe, expect, it } from "vitest";
import { findMatches, fold, marksByBlock } from "./blockSearch";
import type { StyledLine } from "./styled";

const line = (text: string): StyledLine => ({ text, runs: [] });
const block = (id: number, command: string, output: string[] | null) => ({ id, command, output: output && output.map(line) });

describe("fold", () => {
  it("drops case and accents and keeps the length", () => {
    expect(fold("AÇÃO é")).toBe("acao e");
    expect(fold("São")).toHaveLength(3);
    expect(fold("a😀B")).toBe("a😀b");
  });
});

describe("findMatches", () => {
  it("counts every occurrence, not the blocks that have one", () => {
    const blocks = [block(1, "echo ab ab", ["ab", "x ab ab", "nada"]), block(2, "ls", ["AB"])];
    const found = findMatches("ab", blocks);
    expect(found).toHaveLength(2 + 1 + 2 + 1);
    expect(found[0]).toEqual({ blockId: 1, field: "command", line: 0, start: 5, end: 7 });
    expect(found[2]).toEqual({ blockId: 1, field: "output", line: 0, start: 0, end: 2 });
    expect(found.at(-1)).toEqual({ blockId: 2, field: "output", line: 0, start: 0, end: 2 });
  });

  it("ignores case and accents, in the text and in the query", () => {
    expect(findMatches("ação", [block(1, "x", ["ACAO e Ação"])])).toHaveLength(2);
    expect(findMatches("ACAO", [block(1, "x", ["ação"])])).toHaveLength(1);
  });

  it("does not overlap and does not cross lines", () => {
    expect(findMatches("aa", [block(1, "x", ["aaaa"])])).toHaveLength(2);
    expect(findMatches("ab", [block(1, "x", ["a", "b"])])).toEqual([]);
  });

  it("an empty query and a block with no output find nothing, a trailing line break of the command is not searched", () => {
    expect(findMatches("", [block(1, "ls", ["ls"])])).toEqual([]);
    expect(findMatches("ls", [block(1, "dir", null)])).toEqual([]);
    expect(findMatches("\n", [block(1, "dir", null)])).toEqual([]);
    expect(findMatches("r", [block(1, "dir\n", null)])).toHaveLength(1);
  });

  it("stops at the limit of each field", () => {
    const many = Array.from({ length: 50 }, () => "a a a");
    expect(findMatches("a", [block(1, "x", many)], 20).filter((m) => m.field === "output")).toHaveLength(20);
  });
});

describe("marksByBlock", () => {
  it("groups the matches by block and line, and marks the current one", () => {
    const found = findMatches("a", [block(1, "a", ["a a"]), block(2, "b", ["a"])]);
    const marks = marksByBlock(found, 2);
    expect(marks.get(1)!.command).toEqual([{ start: 0, end: 1, current: false }]);
    expect(marks.get(1)!.output.get(0)).toEqual([
      { start: 0, end: 1, current: false },
      { start: 2, end: 3, current: true },
    ]);
    expect(marks.get(2)!.output.get(0)).toEqual([{ start: 0, end: 1, current: false }]);
    expect(marksByBlock(found, null).get(1)!.output.get(0)!.some((m) => m.current)).toBe(false);
  });
});
