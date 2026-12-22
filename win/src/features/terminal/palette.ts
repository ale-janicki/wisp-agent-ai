export const ANSI16: readonly string[] = [
  "#4B5263", "#F2555A", "#5BD66E", "#F5B83D", "#61AFEF", "#C678DD", "#4FD1C5", "#C9CDD6",
  "#7A8294", "#FF7B80", "#86E895", "#FFD068", "#8CC8FF", "#DDA0F0", "#7FE8DD", "#FFFFFF",
];

export const TERMINAL_BACKGROUND = "#1a1b1e";
export const TERMINAL_FOREGROUND = "#f2f2f3";
export const TERMINAL_ACCENT = "#a3d65c";

/** The same two colours as CSS values, which follow the app theme (the variables settings/theme.ts sets) with the defaults as fallback. */
export const CSS_BACKGROUND = `var(--surface, ${TERMINAL_BACKGROUND})`;
export const CSS_FOREGROUND = `var(--text-primary, ${TERMINAL_FOREGROUND})`;

export type TerminalColors = { background: string; foreground: string; cursor: string; selectionBackground: string };

/** The current value of a theme variable on the page, or "" when it is not set. */
export function themeVariable(name: string): string {
  if (typeof document === "undefined") return "";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

const SELECTION_ALPHA = 0.35;

function selectionOf(accent: string): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(accent)?.[1];
  if (!hex) return `rgba(163, 214, 92, ${SELECTION_ALPHA})`;
  const n = parseInt(hex, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${SELECTION_ALPHA})`;
}

/** The grid's colours from the app theme, as on the Mac (background, text, accent as the caret and its tint as the selection). */
export function terminalColors(read: (name: string) => string = themeVariable): TerminalColors {
  const accent = read("--accent") || TERMINAL_ACCENT;
  return {
    background: read("--surface") || TERMINAL_BACKGROUND,
    foreground: read("--text-primary") || TERMINAL_FOREGROUND,
    cursor: accent,
    selectionBackground: selectionOf(accent),
  };
}

export function paletteColor(index: number): string {
  if (index < 16) return ANSI16[Math.max(0, index)] ?? ANSI16[0]!;
  if (index < 232) {
    const n = index - 16;
    const level = (v: number) => (v === 0 ? 0 : 55 + v * 40);
    const hex = (v: number) => level(v).toString(16).padStart(2, "0");
    return `#${hex(Math.floor(n / 36))}${hex(Math.floor(n / 6) % 6)}${hex(n % 6)}`;
  }
  const grey = 8 + (Math.min(index, 255) - 232) * 10;
  const h = grey.toString(16).padStart(2, "0");
  return `#${h}${h}${h}`;
}
