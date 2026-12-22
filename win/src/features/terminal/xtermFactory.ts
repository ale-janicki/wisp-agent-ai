import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type ILink } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { openTarget } from "../../shell/bridge";
import { ANSI16, TERMINAL_ACCENT, TERMINAL_BACKGROUND, TERMINAL_FOREGROUND } from "./palette";
import type { Engine, TermLike } from "./session";
import { shortcutFor } from "./shortcuts";

const FONT = '"Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace';
// Until the session knows it runs blocks, a small history; it raises it then (see TerminalSession.launch).
const SCROLLBACK = 500;

const FIND_OPTIONS = {
  decorations: {
    matchBackground: "#5c5420",
    matchOverviewRuler: "#f5d84a",
    activeMatchBackground: "#c8680f",
    activeMatchColorOverviewRuler: "#ff8c1a",
  },
};

/**
 * A file path in a line of output: a drive path (C:\a\b.txt), or one relative to the shell's folder that starts with
 * ./ or ../ or goes through a folder and ends in a file name with an extension. A trailing :line or :line:column stays
 * in the match (it is dropped when the path is resolved); sentence punctuation after the path does not.
 */
const PATH = /(?<![\w:/\\.~@-])(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|[\w@~-][\w.@~-]*[\\/])[^\s"'<>|*?`]*[^\s"'<>|*?`.,;:!)\]}]/g;

export function findPathLinks(text: string): { start: number; end: number; text: string }[] {
  const found: { start: number; end: number; text: string }[] = [];
  for (const match of text.matchAll(PATH)) {
    const link = match[0];
    const bare = link.replace(/(:\d+){1,2}$/, "");
    const explicit = /^([A-Za-z]:|\.{1,2})[\\/]/.test(bare);
    if (!explicit && !/[^\\/]\.\w+$/.test(bare)) continue;
    found.push({ start: match.index, end: match.index + link.length, text: link });
  }
  return found;
}

/** The absolute Windows path a clicked path means, or null when it has no folder to be read against. */
export function resolveLocalPath(link: string, directory: string): string | null {
  const path = link.replace(/(:\d+){1,2}$/, "");
  if (path === "" || path.includes("://")) return null;
  const absolute = /^[A-Za-z]:[\\/]/.test(path);
  if (!absolute && !/^[A-Za-z]:[\\/]/.test(directory)) return null;
  const full = absolute ? path : `${directory}\\${path}`;
  const parts: string[] = [];
  for (const part of full.slice(3).split(/[\\/]+/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `${full.slice(0, 2)}\\${parts.join("\\")}`;
}

const open = (target: string): void => void openTarget(target).catch(() => undefined);

/**
 * OSC 52: a program asks the terminal to put text on the clipboard (`52;<targets>;<base64>`). Write-only on purpose:
 * answering a read request (`?`) would let any program, including one over ssh, read the user's clipboard.
 */
const OSC52_MAX = 128 * 1024; // base64 chars, ~96 KB of text: enough for any copy, too small to stall the UI

export function clipboardWrite(data: string): boolean {
  const payload = data.slice(data.indexOf(";") + 1);
  if (data.indexOf(";") < 0 || payload === "" || payload === "?" || payload.length > OSC52_MAX) return true;
  try {
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    void navigator.clipboard.writeText(new TextDecoder().decode(bytes)).catch(() => undefined);
  } catch {
    // not base64: nothing to copy
  }
  return true;
}

/** What happens when a path in the output is clicked: the path as written and the shell's folder. False: not taken, the engine opens it itself. */
export type PathOpener = (link: string, directory: string) => boolean;

export function createXtermEngine(size: { cols: number; rows: number }, openPath?: PathOpener): Engine {
  const term = new Terminal({
    cols: size.cols,
    rows: size.rows,
    scrollback: SCROLLBACK,
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: FONT,
    fontSize: 13,
    theme: {
      background: TERMINAL_BACKGROUND,
      foreground: TERMINAL_FOREGROUND,
      cursor: TERMINAL_ACCENT,
      selectionBackground: "rgba(163, 214, 92, 0.35)",
      black: ANSI16[0], red: ANSI16[1], green: ANSI16[2], yellow: ANSI16[3],
      blue: ANSI16[4], magenta: ANSI16[5], cyan: ANSI16[6], white: ANSI16[7],
      brightBlack: ANSI16[8], brightRed: ANSI16[9], brightGreen: ANSI16[10], brightYellow: ANSI16[11],
      brightBlue: ANSI16[12], brightMagenta: ANSI16[13], brightCyan: ANSI16[14], brightWhite: ANSI16[15],
    },
  });
  const fit = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(new WebLinksAddon((_event, uri) => open(uri)));
  term.parser.registerOscHandler(52, clipboardWrite);
  let directory = "";
  term.registerLinkProvider({
    provideLinks(line, callback) {
      const text = term.buffer.active.getLine(line - 1)?.translateToString(true) ?? "";
      const links: ILink[] = findPathLinks(text).map((hit) => ({
        range: { start: { x: hit.start + 1, y: line }, end: { x: hit.end, y: line } },
        text: hit.text,
        activate: () => {
          if (openPath?.(hit.text, directory)) return;
          const path = resolveLocalPath(hit.text, directory);
          if (path) open(path);
        },
      }));
      callback(links.length > 0 ? links : undefined);
    },
  });
  let opened = false;
  let onResults: ((index: number, count: number) => void) | null = null;
  search.onDidChangeResults((e) => onResults?.(e.resultIndex, e.resultCount));
  // Copy on select, as on the Mac: the selection is copied when the mouse press that made it ends. A selection made in code
  // (select all) is not copied, and neither is one while a program has asked for the mouse (it owns the screen then).
  // As on the Mac, a press that ends on the very text that was selected before it (a click on it) copies nothing new.
  let pressed = false;
  let selectionBeforePress: string | null = null;
  const release = () => {
    if (!pressed) return;
    pressed = false;
    if (!term.hasSelection() || term.modes.mouseTrackingMode !== "none") return;
    const text = term.getSelection();
    if (text !== "" && text !== selectionBeforePress) void navigator.clipboard.writeText(text);
  };
  window.addEventListener("mouseup", release);

  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") return true;
    if (event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "c" && term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection());
      return false;
    }
    if (event.ctrlKey && event.shiftKey && !event.altKey && event.key.toLowerCase() === "a") {
      term.selectAll();
      return false;
    }
    // A key that reaches xterm was not taken by the tab shortcuts (see TerminalView), so the program owns it.
    return shortcutFor(event, { fullScreen: true, grid: true }) === null;
  });

  return {
    term: term as unknown as TermLike,
    attach(host) {
      if (!opened) {
        term.open(host);
        opened = true;
        term.element?.addEventListener("mousedown", () => {
          selectionBeforePress = term.hasSelection() ? term.getSelection() : null;
          pressed = true;
        });
      } else if (term.element && term.element.parentElement !== host) {
        host.appendChild(term.element);
      }
    },
    fit() {
      const dims = fit.proposeDimensions();
      return dims && Number.isFinite(dims.cols) && Number.isFinite(dims.rows) ? { cols: dims.cols, rows: dims.rows } : null;
    },
    setScrollback: (rows) => {
      term.options.scrollback = rows;
    },
    setDirectory: (path) => {
      directory = path;
    },
    focus: () => term.focus(),
    selection: () => (term.hasSelection() ? term.getSelection() : ""),
    find: {
      next: (query) => search.findNext(query, FIND_OPTIONS),
      previous: (query) => search.findPrevious(query, FIND_OPTIONS),
      clear: () => search.clearDecorations(),
      onResults: (listener) => {
        onResults = listener;
      },
    },
    dispose: () => {
      window.removeEventListener("mouseup", release);
      term.dispose();
    },
  };
}
