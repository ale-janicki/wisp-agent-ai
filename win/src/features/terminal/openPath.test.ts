import { describe, expect, it } from "vitest";
import { openLocalLink, type PathDeps } from "./openPath";

const ROOT = "C:\\Users\\dev\\brain";

function deps(over: { files?: string[]; notes?: string[]; root?: string | null } = {}) {
  const calls = { notes: [] as [string, number | null][], files: [] as string[], checked: [] as string[] };
  const files = over.files ?? [];
  const notes = over.notes ?? [];
  const value: PathDeps = {
    brainRoot: async () => (over.root === undefined ? ROOT : over.root),
    noteExists: async (relative) => {
      calls.checked.push(relative);
      return notes.includes(relative);
    },
    openNote: (relative, line) => void calls.notes.push([relative, line]),
    openFile: async (path) => {
      if (!files.some((f) => f.toLowerCase() === path.toLowerCase())) throw new Error("o arquivo não existe");
      calls.files.push(path);
    },
  };
  return { value, calls };
}

describe("a path clicked in the output", () => {
  it("a note of the vault opens in the Brain tab, at its line", async () => {
    const { value, calls } = deps({ notes: ["projetos/wisp.md"] });
    expect(await openLocalLink(`${ROOT}\\projetos\\wisp.md:42:3`, "C:\\work", value)).toBeNull();
    expect(calls.notes).toEqual([["projetos/wisp.md", 42]]);
    expect(calls.files).toEqual([]);
  });

  it("a relative note is read against the shell's folder first, then against the brain folder", async () => {
    const inFolder = deps({ notes: ["a/b.md"] });
    expect(await openLocalLink("b.md", `${ROOT}\\a`, inFolder.value)).toBeNull();
    expect(inFolder.calls.notes).toEqual([["a/b.md", null]]);
    const inVault = deps({ notes: ["pendencias.md"] });
    expect(await openLocalLink("pendencias.md", "C:\\work", inVault.value)).toBeNull();
    expect(inVault.calls.notes).toEqual([["pendencias.md", null]]);
  });

  it("a file that is not a note of the vault goes to the system's opener", async () => {
    const { value, calls } = deps({ files: ["C:\\work\\src\\a.ts", "C:\\work\\readme.md"] });
    expect(await openLocalLink("src/a.ts:9", "C:\\work", value)).toBeNull();
    expect(await openLocalLink("readme.md", "C:\\work", value)).toBeNull();
    expect(calls.files).toEqual(["C:\\work\\src\\a.ts", "C:\\work\\readme.md"]);
    expect(calls.notes).toEqual([]);
  });

  it("with no brain folder a note is just a file", async () => {
    const { value, calls } = deps({ root: null, files: ["C:\\work\\n.md"] });
    expect(await openLocalLink("n.md", "C:\\work", value)).toBeNull();
    expect(calls.files).toEqual(["C:\\work\\n.md"]);
    expect(calls.checked).toEqual([]);
  });

  it("a path that exists nowhere gives the sentence for the toast", async () => {
    const { value } = deps();
    expect(await openLocalLink("src/gone.ts:3:1", "C:\\work", value)).toBe("Não achei src/gone.ts.");
  });
});
