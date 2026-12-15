/** The terminal's own preference key (see `preferences.hooks` in terminal/store.ts): on unless it is "false". */
export const TERMINAL_HOOKS_KEY = "wisp.terminal.hooks";

export function terminalHooksOn(): boolean {
  try {
    return window.localStorage.getItem(TERMINAL_HOOKS_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setTerminalHooks(on: boolean): void {
  try {
    window.localStorage.setItem(TERMINAL_HOOKS_KEY, String(on));
  } catch {
    // storage unavailable: the terminal keeps its default (on)
  }
}
