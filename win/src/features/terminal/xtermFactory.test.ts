import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createXtermEngine } from "./xtermFactory";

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
});
