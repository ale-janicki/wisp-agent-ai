export const SCHEMES = { note: "wisp-note:", embed: "wisp-embed:", file: "wisp-file:", draw: "wisp-draw:", tag: "wisp-tag:", callout: "wisp-callout:", mark: "wisp-mark:", attach: "wisp-attach:" } as const;

export type Href = { kind: keyof typeof SCHEMES; value: string; width?: number } | { kind: "web"; value: string };

export function parseHref(href: string | undefined): Href | null {
  if (!href) return null;
  for (const kind of Object.keys(SCHEMES) as (keyof typeof SCHEMES)[]) {
    const scheme = SCHEMES[kind];
    if (!href.startsWith(scheme)) continue;
    const rest = href.slice(scheme.length);
    const [value = "", query = ""] = kind === "file" ? rest.split("#w=") : [rest];
    const width = kind === "file" && query ? Number(query) : undefined;
    return { kind, value: decodeURIComponent(value), ...(width && Number.isFinite(width) ? { width } : {}) };
  }
  return /^(https?:|mailto:)/i.test(href) ? { kind: "web", value: href } : null;
}

/**
 * `file:///C:/a%20b.txt` as `C:\a b.txt`; null for anything that is not a plain local drive path: UNC or other hosts, no drive,
 * bad escapes, a fragment or query, `..` or `~` segments, control characters, a second `:` (alternate data streams) or a
 * doubled separator. The Rust reveal applies the same rules; this keeps the page from ever offering such a path.
 */
export function fileUrlPath(href: string): string | null {
  try {
    const url = new URL(href);
    if (url.protocol !== "file:" || (url.hostname !== "" && url.hostname.toLowerCase() !== "localhost")) return null;
    if (url.hash || url.search) return null;
    const path = decodeURIComponent(url.pathname).replace(/^\/(?=[A-Za-z]:\/)/, "").replace(/\//g, "\\");
    if (!/^[A-Za-z]:\\/.test(path)) return null;
    const rest = path.slice(2);
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(path) || rest.includes(":") || rest.includes("\\\\")) return null;
    if (rest.split("\\").some((part) => part === ".." || part === "." || part.includes("~"))) return null;
    return path;
  } catch {
    return null;
  }
}

/**
 * What the Mac's link policy does with a link that is neither a note link nor a web one: a `file:` link is revealed (never opened),
 * anything else is refused with a warning naming its scheme.
 */
export type OutsideLink = { kind: "reveal"; path: string } | { kind: "refuse"; scheme: string };
export function outsideLink(href: string): OutsideLink {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase() ?? "";
  if (scheme === "file") {
    const path = fileUrlPath(href);
    if (path) return { kind: "reveal", path };
  }
  return { kind: "refuse", scheme };
}
export const refusedLinkMessage = (scheme: string): string => `Não abro links ${scheme || "sem esquema"}: por segurança.`;

const CALLOUT_ICON: Record<string, string> = {
  note: "✎", info: "ℹ", todo: "☐", tip: "★", hint: "★", important: "★", success: "✓", check: "✓", done: "✓", question: "?", help: "?", faq: "?",
  warning: "⚠", caution: "⚠", attention: "⚠", failure: "✕", fail: "✕", missing: "✕", danger: "⚡", error: "⚡", bug: "✱", example: "☰", quote: "❝", cite: "❝",
  abstract: "☰", summary: "☰", tldr: "☰",
};
export const calloutIcon = (kind: string): string => CALLOUT_ICON[kind.toLowerCase()] ?? "✎";

/** "> [!tip]+ Title": the kind and optional fold sign come in the href, the title is the link text (a default one when empty). */
const calloutTitle = (kind: string, title: string) =>
  title.replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target).replace(/[[\]]/g, "").trim() ||
  kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();

const IMAGE = /\.(png|jpe?g|gif|svg|webp|bmp)$/i;
const DRAWING = /\.(excalidraw(\.md)?|canvas)$/i;
/** A file that is neither a note nor an image nor a drawing (pdf, zip...): embeds open it in the default app. */
const ATTACHMENT = /\.(pdf|zip|docx?|xlsx?|pptx?|key|pages|numbers|csv|txt|json|mp3|m4a|wav|mp4|mov|mkv|webm|rar|7z)$/i;
const enc = encodeURIComponent;

export function frontmatterEnd(lines: string[]): number {
  if (lines[0]?.trim() !== "---") return 0;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i]?.trim();
    if (t === "---" || t === "...") return i + 1;
  }
  return 0;
}

function inline(segment: string): string {
  return segment
    .replace(/!\[\[([^\]\n]+?)\]\]/g, (_m, inner: string) => {
      const [target = "", size] = inner.split("|");
      const name = target.trim();
      if (IMAGE.test(name)) return `![${name}](${SCHEMES.file}${enc(name)}${size && /^\d+$/.test(size.trim()) ? `#w=${size.trim()}` : ""})`;
      if (DRAWING.test(name)) return `[${name}](${SCHEMES.draw}${enc(name)})`;
      if (ATTACHMENT.test(name)) return `[${name}](${SCHEMES.attach}${enc(name)})`;
      return `[${name}](${SCHEMES.embed}${enc(name)})`;
    })
    .replace(/\[\[([^\]\n|]*?)(?:\|([^\]\n]*))?\]\]/g, (_m, target: string, alias?: string) => {
      const name = target.trim();
      const shown = (alias ?? name).replace(/[[\]]/g, "") || name;
      return `[${shown}](${SCHEMES.note}${enc(name)})`;
    })
    .replace(/==([^=\n]+?)==/g, (all, inner: string) => (inner.includes("](") ? all : `[${inner}](${SCHEMES.mark}x)`))
    .replace(/(^|[\s(])#([\w/-]*[\p{L}][\w/\p{L}-]*)/gu, (_m, lead: string, tag: string) => `${lead}[#${tag}](${SCHEMES.tag}${enc(tag)})`);
}

export function prepare(text: string): string {
  const uncommented = text.replace(/%%[\s\S]*?%%/g, (m) => m.replace(/[^\n]/g, ""));
  const lines = uncommented.split("\n");
  const start = frontmatterEnd(lines);
  let fence: string | null = null;
  const out = lines.map((line, index) => {
    if (index < start) return "";
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker[0]!;
      else if (marker[0] === fence) fence = null;
      return line;
    }
    if (fence !== null) return line;
    const callout = /^(\s{0,3}(?:>\s?)+)\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/.exec(line);
    const converted = callout
      ? `${callout[1]}[${calloutTitle(callout[2]!, callout[4]!)}](${SCHEMES.callout}${enc(callout[2]!.toLowerCase() + callout[3]!)})`
      : line
          .split(/(`+[^`]*`+)/)
          .map((part, i) => (i % 2 === 1 ? part : inline(part)))
          .join("");
    const next = lines[index + 1];
    const softBreak = converted.trim() !== "" && next !== undefined && next.trim() !== "" && !/^\s{0,3}(`{3,}|~{3,})/.test(next);
    return softBreak && !converted.endsWith("  ") ? `${converted}  ` : converted;
  });
  return out.join("\n");
}

export function headingSection(text: string, heading: string): string {
  const lines = text.split("\n");
  const wanted = heading.trim().toLowerCase();
  const start = lines.findIndex((l) => {
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    return m !== null && m[2]!.trim().toLowerCase() === wanted;
  });
  if (start < 0) return "";
  const level = /^#+/.exec(lines[start]!)![0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#{1,6})\s/.exec(lines[i]!);
    if (m && m[1]!.length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}
