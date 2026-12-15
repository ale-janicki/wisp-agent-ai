import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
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

export function createXtermEngine(size: { cols: number; rows: number }): Engine {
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
  term.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri, "_blank", "noopener")));
  let opened = false;
  let onResults: ((index: number, count: number) => void) | null = null;
  search.onDidChangeResults((e) => onResults?.(e.resultIndex, e.resultCount));
  // Copy on select, as on the Mac: the selection is copied when the mouse press that made it ends. A selection made in code
  // (select all) is not copied, and neither is one while a program has asked for the mouse (it owns the screen then).
  let pressed = false;
  const release = () => {
    if (!pressed) return;
    pressed = false;
    if (term.hasSelection() && term.modes.mouseTrackingMode === "none") void navigator.clipboard.writeText(term.getSelection());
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
    return shortcutFor(event, { fullScreen: true }) === null;
  });

  return {
    term: term as unknown as TermLike,
    attach(host) {
      if (!opened) {
        term.open(host);
        opened = true;
        term.element?.addEventListener("mousedown", () => {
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
