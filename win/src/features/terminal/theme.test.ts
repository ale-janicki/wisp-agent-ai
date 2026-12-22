import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CSS_BACKGROUND, CSS_FOREGROUND, terminalColors, TERMINAL_BACKGROUND, TERMINAL_FOREGROUND } from "./palette";
import { createXtermEngine } from "./xtermFactory";

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    configurable: true,
  });
});

afterEach(() => document.documentElement.removeAttribute("style"));

describe("terminalColors", () => {
  it("reads background, text and accent from the theme variables, the accent also as the caret and (35%) the selection", () => {
    const vars: Record<string, string> = { "--surface": "#102030", "--text-primary": "#fafafa", "--accent": "#00ff80" };
    expect(terminalColors((name) => vars[name] ?? "")).toEqual({ background: "#102030", foreground: "#fafafa", cursor: "#00ff80", selectionBackground: "rgba(0, 255, 128, 0.35)" });
  });

  it("falls back to the dark defaults when a variable is not set", () => {
    expect(terminalColors(() => "")).toEqual({ background: TERMINAL_BACKGROUND, foreground: TERMINAL_FOREGROUND, cursor: "#a3d65c", selectionBackground: "rgba(163, 214, 92, 0.35)" });
  });

  it("the CSS values use the variables with the defaults as fallback", () => {
    expect(CSS_BACKGROUND).toBe("var(--surface, #1a1b1e)");
    expect(CSS_FOREGROUND).toBe("var(--text-primary, #f2f2f3)");
  });
});

describe("the grid follows the app theme", () => {
  it("takes its colours from the theme variables, and takes new ones when the theme changes", async () => {
    document.documentElement.style.setProperty("--surface", "#102030");
    document.documentElement.style.setProperty("--text-primary", "#eeeeee");
    document.documentElement.style.setProperty("--accent", "#ff8800");
    const engine = createXtermEngine({ cols: 20, rows: 4 });
    const term = engine.term as unknown as { options: { theme: Record<string, string> } };
    expect(term.options.theme).toMatchObject({ background: "#102030", foreground: "#eeeeee", cursor: "#ff8800", selectionBackground: "rgba(255, 136, 0, 0.35)", red: "#F2555A" });
    document.documentElement.style.setProperty("--surface", "#ffffff");
    await new Promise((r) => setTimeout(r, 0));
    expect(term.options.theme.background).toBe("#ffffff");
    engine.dispose();
  });
});

describe("the folder a shell reports by itself", () => {
  it("OSC 7 and OSC 9;9 (with or without quotes) reach the listener, any other OSC 9 does not", async () => {
    const engine = createXtermEngine({ cols: 20, rows: 4 });
    const reports: string[] = [];
    engine.onDirectoryReport!((report) => void reports.push(report));
    const feed = (body: string) => new Promise<void>((resolve) => engine.term.write(`\x1b]${body}\x07`, resolve));
    await feed("7;file://PC/C:/work/api");
    await feed('9;9;"C:\\work\\web"');
    await feed("9;9;C:\\plain");
    await feed("9;4;1;50");
    expect(reports).toEqual(["file://PC/C:/work/api", "C:\\work\\web", "C:\\plain"]);
    engine.dispose();
  });
});
