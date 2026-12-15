import { PRESETS, colorsOf, contrast, mixed, parseHex, themeVariables } from "./theme";

describe("tema: as mesmas cores do app do Mac", () => {
  it("has the Mac's eight presets with their accent numbers and the default one is Lima", () => {
    expect(PRESETS.map((p) => [p.id, p.name, p.accent])).toEqual([
      ["lime", "Lima", "#A3D65C"], ["teal", "Turquesa", "#4FD1C5"], ["blue", "Azul", "#5B9DFF"], ["violet", "Violeta", "#A78BFA"],
      ["pink", "Rosa", "#F472B6"], ["orange", "Laranja", "#FB923C"], ["red", "Vermelho", "#F2555A"], ["mono", "Mono", "#D4D4D8"],
    ]);
    const lime = colorsOf(undefined);
    expect(lime).toMatchObject({ accent: "#A3D65C", accentText: "#C9F08A", userBubble: "#3E4A2A", background: "#111214", surface: "#1A1B1E", surfaceHi: "#232428" });
    expect(colorsOf({ theme: "nope", custom: null }).accent).toBe("#A3D65C");
  });

  it("a custom theme derives the rest like ThemeColors(custom:): lifted accent text, tinted bubble, raised surface", () => {
    const colors = colorsOf({ theme: "custom", custom: { accent: "#FF8800", background: "#101010", surface: "#202020" } });
    expect(colors.accentText).toBe(mixed("#FF8800", "#FFFFFF", 0.4));
    expect(colors.userBubble).toBe(mixed("#202020", "#FF8800", 0.26));
    expect(colors.surfaceHi).toBe(mixed("#202020", "#FFFFFF", 0.04));
    expect(colors.text.primary).toBe("#F2F2F3");
  });

  it("a bright custom background switches to dark text so it stays readable", () => {
    const colors = colorsOf({ theme: "custom", custom: { accent: "#0044CC", background: "#F5F5F0", surface: "#FFFFFF" } });
    expect(colors.text.primary).toBe("#141416");
    expect(contrast(colors.text.primary, colors.background)).toBeGreaterThan(4.5);
  });

  it("a custom theme without its colours falls back to the preset", () => {
    expect(colorsOf({ theme: "custom", custom: null }).accent).toBe("#A3D65C");
  });

  it("turns the colours into the CSS variables of global.css", () => {
    const vars = themeVariables({ theme: "blue", custom: null });
    expect(vars["--accent"]).toBe("#5B9DFF");
    expect(vars["--accent-fill"]).toBe("rgba(91, 157, 255, 0.18)");
    expect(vars["--bg"]).toBe("#111214");
    expect(vars["--user-bubble"]).toBe("#26364F");
  });

  it("parseHex takes #RRGGBB with or without the #, in any case, and nothing else", () => {
    expect(parseHex(" ff8800 ")).toBe("#FF8800");
    expect(parseHex("#abcdef")).toBe("#ABCDEF");
    expect(parseHex("#abc")).toBeNull();
    expect(parseHex("#GG0000")).toBeNull();
    expect(parseHex("")).toBeNull();
  });
});
