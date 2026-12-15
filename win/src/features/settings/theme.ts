/** The Mac's ThemePreset / ThemeColors, ported value for value: the same ids, names and hex numbers, so one settings.json means the same colours on both. */
export type Rgb = [number, number, number];
export type CustomColors = { accent: string; background: string; surface: string };
export type ThemeSetting = { theme: string; custom: CustomColors | null };

export const CUSTOM_THEME = "custom";
export const DEFAULT_THEME = "lime";

export const PRESETS = [
  { id: "lime", name: "Lima", accent: "#A3D65C", accentText: "#C9F08A", userBubble: "#3E4A2A" },
  { id: "teal", name: "Turquesa", accent: "#4FD1C5", accentText: "#9AF0E6", userBubble: "#22403E" },
  { id: "blue", name: "Azul", accent: "#5B9DFF", accentText: "#A9CBFF", userBubble: "#26364F" },
  { id: "violet", name: "Violeta", accent: "#A78BFA", accentText: "#D3C4FF", userBubble: "#3A3252" },
  { id: "pink", name: "Rosa", accent: "#F472B6", accentText: "#FBB6DA", userBubble: "#4D2A3E" },
  { id: "orange", name: "Laranja", accent: "#FB923C", accentText: "#FDC79B", userBubble: "#4D3424" },
  { id: "red", name: "Vermelho", accent: "#F2555A", accentText: "#FFA3A6", userBubble: "#4D2829" },
  { id: "mono", name: "Mono", accent: "#D4D4D8", accentText: "#F4F4F5", userBubble: "#3A3A3F" },
] as const;

const DEFAULT_BACKGROUND = "#111214";
const DEFAULT_SURFACE = "#1A1B1E";
const DEFAULT_SURFACE_HI = "#232428";
const ACCENT_TEXT_LIFT = 0.4;
const BUBBLE_TINT = 0.26;
const SURFACE_HI_LIFT = 0.04;
const MIN_TEXT_CONTRAST = 4.5;
const LIGHT_TEXT = { primary: "#F2F2F3", secondary: "#9A9BA1", tertiary: "#6B6C72" };
const DARK_TEXT = { primary: "#141416", secondary: "#55565B", tertiary: "#7E7F85" };

export const HEX = /^#?([0-9a-fA-F]{6})$/;

/** "#RRGGBB" (the # is optional), upper-cased; null for anything else. */
export function parseHex(text: string): string | null {
  const match = HEX.exec(text.trim());
  return match ? `#${match[1]!.toUpperCase()}` : null;
}

const rgb = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const toHex = (c: Rgb) => `#${c.map((n) => n.toString(16).padStart(2, "0")).join("").toUpperCase()}`;

export function mixed(a: string, b: string, amount: number): string {
  const t = Math.min(1, Math.max(0, amount));
  const [x, y] = [rgb(a), rgb(b)];
  return toHex(x.map((v, i) => Math.round(v + (y[i]! - v) * t)) as Rgb);
}

export function luminance(hex: string): number {
  const linear = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb(hex);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export type Colors = { accent: string; accentText: string; userBubble: string; background: string; surface: string; surfaceHi: string; text: typeof LIGHT_TEXT };

export function colorsOf(setting: ThemeSetting | null | undefined): Colors {
  const custom = setting?.theme === CUSTOM_THEME ? setting.custom : null;
  const base = { background: DEFAULT_BACKGROUND, surface: DEFAULT_SURFACE, surfaceHi: DEFAULT_SURFACE_HI };
  let colors: Omit<Colors, "text">;
  if (custom) {
    colors = {
      accent: custom.accent,
      accentText: mixed(custom.accent, "#FFFFFF", ACCENT_TEXT_LIFT),
      userBubble: mixed(custom.surface, custom.accent, BUBBLE_TINT),
      background: custom.background,
      surface: custom.surface,
      surfaceHi: mixed(custom.surface, "#FFFFFF", SURFACE_HI_LIFT),
    };
  } else {
    const preset = PRESETS.find((p) => p.id === setting?.theme) ?? PRESETS[0];
    colors = { accent: preset.accent, accentText: preset.accentText, userBubble: preset.userBubble, ...base };
  }
  // Light text unless it would not read on this background; then dark text if the background is bright.
  const light = contrast(LIGHT_TEXT.primary, colors.background) >= MIN_TEXT_CONTRAST;
  const text = light ? LIGHT_TEXT : luminance(colors.background) > 0.18 ? DARK_TEXT : LIGHT_TEXT;
  return { ...colors, text };
}

/** The CSS variables of styles/global.css that the theme owns. */
export function themeVariables(setting: ThemeSetting | null | undefined): Record<string, string> {
  const c = colorsOf(setting);
  const [r, g, b] = rgb(c.accent);
  return {
    "--bg": c.background,
    "--surface": c.surface,
    "--surface-hi": c.surfaceHi,
    "--text-primary": c.text.primary,
    "--text-secondary": c.text.secondary,
    "--text-tertiary": c.text.tertiary,
    "--accent": c.accent,
    "--accent-text": c.accentText,
    "--accent-fill": `rgba(${r}, ${g}, ${b}, 0.18)`,
    "--user-bubble": c.userBubble,
  };
}

export function applyTheme(setting: ThemeSetting | null | undefined, root: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(themeVariables(setting))) root.style.setProperty(name, value);
}
