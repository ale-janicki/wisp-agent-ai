import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { clipboardWrite, createXtermEngine, findPathLinks, resolveLocalPath } from "./xtermFactory";

const copied: string[] = [];

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    configurable: true,
  });
  Object.assign(navigator, { clipboard: { writeText: async (text: string) => void copied.push(text) } });
});

afterEach(() => {
  copied.length = 0;
});

describe("the grid's copy on select", () => {
  it("copies when the mouse press that made the selection ends, never for a selection made in code", async () => {
    const engine = createXtermEngine({ cols: 20, rows: 4 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    engine.attach!(host);
    await new Promise<void>((resolve) => engine.term.write("hello world\r\n", resolve));
    const term = engine.term as unknown as { select(column: number, row: number, length: number): void; selectAll(): void };
    term.selectAll();
    window.dispatchEvent(new MouseEvent("mouseup"));
    expect(copied).toEqual([]);
    host.querySelector(".xterm")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    term.select(0, 0, 5);
    expect(copied).toEqual([]);
    window.dispatchEvent(new MouseEvent("mouseup"));
    expect(copied).toEqual(["hello"]);
    window.dispatchEvent(new MouseEvent("mouseup"));
    expect(copied).toEqual(["hello"]);
    engine.dispose();
    vi.restoreAllMocks();
  });

  it("a press that ends on the text that was already selected copies nothing again", async () => {
    const engine = createXtermEngine({ cols: 20, rows: 4 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    engine.attach!(host);
    await new Promise<void>((resolve) => engine.term.write("hello world\r\n", resolve));
    const term = engine.term as unknown as { select(column: number, row: number, length: number): void };
    const press = () => host.querySelector(".xterm")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    press();
    term.select(0, 0, 5);
    window.dispatchEvent(new MouseEvent("mouseup"));
    expect(copied).toEqual(["hello"]);
    press();
    window.dispatchEvent(new MouseEvent("mouseup"));
    expect(copied).toEqual(["hello"]);
    press();
    term.select(6, 0, 5);
    window.dispatchEvent(new MouseEvent("mouseup"));
    expect(copied).toEqual(["hello", "world"]);
    engine.dispose();
  });
});

describe("OSC 52 (a program writes to the clipboard)", () => {
  it("puts the decoded text on the clipboard, whatever the target letter, and ignores a read request", async () => {
    const engine = createXtermEngine({ cols: 20, rows: 4 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    engine.attach!(host);
    const send = (body: string) => new Promise<void>((resolve) => engine.term.write(`\x1b]52;${body}\x07`, resolve));
    await send(`c;${btoa("copied by a program")}`);
    expect(copied).toEqual(["copied by a program"]);
    const utf8 = String.fromCharCode(...new TextEncoder().encode("ação"));
    await send(`;${btoa(utf8)}`);
    expect(copied.at(-1)).toBe("ação");
    await send("c;?");
    await send("c;%%%not base64");
    expect(copied).toHaveLength(2);
    engine.dispose();
  });

  it("ignores a payload too big to be a real copy", () => {
    expect(clipboardWrite(`c;${"A".repeat(128 * 1024 + 4)}`)).toBe(true);
    expect(copied).toEqual([]);
  });
});

describe("file paths in the output", () => {
  it("finds drive paths and relative ones, with their :line:column, and leaves URLs and plain words alone", () => {
    const hits = (text: string) => findPathLinks(text).map((h) => h.text);
    expect(hits("error in C:\\work\\src\\app.ts:12:5, see")).toEqual(["C:\\work\\src\\app.ts:12:5"]);
    expect(hits("open C:/work/a.txt.")).toEqual(["C:/work/a.txt"]);
    expect(hits("at .\\src\\main.rs:3 and ..\\x\\y.md")).toEqual([".\\src\\main.rs:3", "..\\x\\y.md"]);
    expect(hits("see src/features/terminal/session.ts:40")).toEqual(["src/features/terminal/session.ts:40"]);
    expect(hits("https://example.com/a/b.html and http://x.dev/p/q.js")).toEqual([]);
    expect(hits("and/or either/or")).toEqual([]);
    expect(findPathLinks("go to C:\\work\\a.txt now")[0]).toMatchObject({ start: 6, end: 19 });
  });

  it("resolves a path against the shell's folder, drops :line:column and folds . and ..", () => {
    expect(resolveLocalPath("C:/work/a.txt:3:4", "D:\\other")).toBe("C:\\work\\a.txt");
    expect(resolveLocalPath("src\\a.ts:7", "C:\\work")).toBe("C:\\work\\src\\a.ts");
    expect(resolveLocalPath("./src/../lib/b.md", "C:\\work\\")).toBe("C:\\work\\lib\\b.md");
    expect(resolveLocalPath("..\\c.txt", "C:\\work\\sub")).toBe("C:\\work\\c.txt");
    expect(resolveLocalPath("src\\a.ts", "")).toBeNull();
    expect(resolveLocalPath("https://x.dev/a.html", "C:\\work")).toBeNull();
  });
});
