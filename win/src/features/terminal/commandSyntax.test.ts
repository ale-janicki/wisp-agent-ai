import { describe, expect, it } from "vitest";
import { commandSpans } from "./commandSyntax";

const programs = new Set(["git", "dir", "echo", "sudo"]);
const spans = (text: string, prefix: (w: string) => boolean = () => false) => commandSpans(text, (w) => programs.has(w), prefix).map((s) => ({ ...s, text: text.slice(s.start, s.end) }));

describe("commandSpans", () => {
  it("marks a known command as resolved and an unknown one as not", () => {
    expect(spans("git status")).toEqual([{ start: 0, end: 3, kind: "command", resolved: true, text: "git" }]);
    expect(spans("gti status")).toEqual([{ start: 0, end: 3, kind: "command", resolved: false, text: "gti" }]);
  });

  it("a command with a path in it counts as found, and so does a ~", () => {
    expect(spans("./run.sh")[0]).toMatchObject({ kind: "command", resolved: true });
    expect(spans(".\\run.cmd")[0]).toMatchObject({ kind: "command", resolved: true });
    expect(spans("C:\\tools\\x.exe")[0]).toMatchObject({ kind: "command", resolved: true });
    expect(spans("~/bin/x")[0]).toMatchObject({ kind: "command", resolved: true });
  });

  it("the word still being typed counts when it begins a program", () => {
    expect(spans("gi", (w) => "git".startsWith(w))[0]).toMatchObject({ resolved: true });
    expect(spans("gi ", (w) => "git".startsWith(w))[0]).toMatchObject({ resolved: false });
  });

  it("strings, flags and paths get their own kind", () => {
    expect(spans('echo "hello there" --flag C:\\Users\\me ./x ..\\y')).toEqual([
      { start: 0, end: 4, kind: "command", resolved: true, text: "echo" },
      { start: 5, end: 18, kind: "string", text: '"hello there"' },
      { start: 19, end: 25, kind: "flag", text: "--flag" },
      { start: 26, end: 37, kind: "path", text: "C:\\Users\\me" },
      { start: 38, end: 41, kind: "path", text: "./x" },
      { start: 42, end: 46, kind: "path", text: "..\\y" },
    ]);
  });

  it("a lone dash and plain words have no colour", () => {
    expect(spans("echo - word")).toHaveLength(1);
  });

  it("a command starts again after ; | & and a new line, and after a prefix like sudo", () => {
    expect(spans("dir | git x").map((s) => s.text)).toEqual(["dir", "git"]);
    expect(spans("sudo git log").map((s) => s.text)).toEqual(["sudo", "git"]);
    expect(spans("dir\nzzz").map((s) => s.text)).toEqual(["dir", "zzz"]);
    expect(spans("dir && zzz").map((s) => s.text)).toEqual(["dir", "zzz"]);
  });

  it("a variable assignment before the command is skipped", () => {
    expect(spans("FOO=1 git x").map((s) => s.text)).toEqual(["git"]);
  });

  it("a quote that never closes runs to the end, and an escaped space keeps one word", () => {
    expect(spans('echo "abc')[1]).toMatchObject({ kind: "string", text: '"abc' });
    expect(spans("cd my\\ dir").map((s) => s.text)).toEqual(["cd"]);
  });

  it("does not stop on an empty text", () => {
    expect(spans("")).toEqual([]);
  });
});
