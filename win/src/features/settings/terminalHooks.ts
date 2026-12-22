/** The terminal's own preference key (see `preferences.hooks` in terminal/store.ts): on unless it is "false". */
export const TERMINAL_HOOKS_KEY = "wisp.terminal.hooks";

export function terminalHooksOn(): boolean {
  try {
    return window.localStorage.getItem(TERMINAL_HOOKS_KEY) !== "false";
  } catch {
    return true;
  }
}

/** The terminal's list of the person's own full-screen programs (see `preferences.interactiveCommands` in terminal/store.ts): a JSON array of names. */
export const TERMINAL_INTERACTIVE_KEY = "wisp.terminal.interactiveCommands";

export function terminalInteractiveCommands(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(TERMINAL_INTERACTIVE_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function setTerminalInteractiveCommands(names: string[]): void {
  try {
    window.localStorage.setItem(TERMINAL_INTERACTIVE_KEY, JSON.stringify(names));
  } catch {
    // storage unavailable: the terminal keeps the built-in list only
  }
}

export function setTerminalHooks(on: boolean): void {
  try {
    window.localStorage.setItem(TERMINAL_HOOKS_KEY, String(on));
  } catch {
    // storage unavailable: the terminal keeps its default (on)
  }
}
