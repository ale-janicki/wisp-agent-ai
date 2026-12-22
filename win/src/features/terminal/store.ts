import type { TerminalBackend } from "./backend";
import { CompletionSource } from "./completionSource";
import { CommandHistory, parseHistory } from "./history";
import { DEFAULT_ALLOWLIST } from "./paneMode";
import type { ShellId } from "./shellIntegration";
import { TerminalSession, type Engine } from "./session";
import { TerminalWorkspace } from "./workspace";
import type { PathOpener } from "./xtermFactory";

const KEY_SHELL = "wisp.terminal.shell";
const KEY_HOOKS = "wisp.terminal.hooks";
const KEY_NATIVE = "wisp.terminal.nativeBlocks";
const KEY_DIRECTORY = "wisp.terminal.directory";
const KEY_TABS = "wisp.terminal.tabsCollapsed";
const KEY_INTERACTIVE = "wisp.terminal.interactiveCommands";

const SHELL_IDS: readonly ShellId[] = ["pwsh", "powershell", "bash", "cmd"];

export type Preferences = {
  shell: () => ShellId | null;
  setShell: (shell: ShellId) => void;
  hooks: () => boolean;
  nativeBlocks: () => boolean;
  /** The person's own programs that take the whole screen (the Mac's terminalInteractiveCommands), on top of the built-in list. */
  interactiveCommands?: () => readonly string[];
  tabsCollapsed: () => boolean;
  setTabsCollapsed: (collapsed: boolean) => void;
};

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
  }
};

/** A JSON list of program names; anything else (missing, malformed, not strings) is no extra programs. */
export function parseCommandList(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter((v) => v !== "") : [];
  } catch {
    return [];
  }
}

export const preferences: Preferences = {
  shell: () => {
    const value = read(KEY_SHELL);
    return SHELL_IDS.find((s) => s === value) ?? null;
  },
  setShell: (shell) => write(KEY_SHELL, shell),
  hooks: () => read(KEY_HOOKS) !== "false",
  nativeBlocks: () => read(KEY_NATIVE) !== "false",
  interactiveCommands: () => parseCommandList(read(KEY_INTERACTIVE)),
  tabsCollapsed: () => read(KEY_TABS) === "true",
  setTabsCollapsed: (collapsed) => write(KEY_TABS, String(collapsed)),
};

export function chooseShell(available: readonly ShellId[], chosen: ShellId | null): ShellId {
  if (chosen && available.includes(chosen)) return chosen;
  return SHELL_IDS.find((s) => available.includes(s)) ?? "cmd";
}

export type TerminalStore = {
  workspace: TerminalWorkspace<TerminalSession>;
  history: CommandHistory;
  completion: CompletionSource;
  backend: TerminalBackend;
  home: string;
  onCompletionLoad: (listener: () => void) => () => void;
  shellId: () => ShellId;
  setShell: (shell: ShellId) => void;
  shells: { id: ShellId; label: string }[];
  /** What a clicked path does; the view sets it (it has the app around it). Without one the engine opens the file itself. */
  links: { open: ((link: string, directory: string, notify: (text: string) => void) => void) | null };
};

export type StoreInput = {
  backend: TerminalBackend;
  createEngine: (size: { cols: number; rows: number }, openPath?: PathOpener) => Engine;
  prefs: Preferences;
  home: string;
  shells: { id: ShellId; label: string }[];
  storage?: { load(): string | null; save(path: string): void };
};

export function buildStore(input: StoreInput): TerminalStore {
  const { backend, prefs, home } = input;
  const history = new CommandHistory();
  const loadListeners = new Set<() => void>();
  const completion = new CompletionSource(backend, () => loadListeners.forEach((l) => l()));
  let shell = chooseShell(input.shells.map((s) => s.id), prefs.shell());
  const loadedHistory = new Set<string>();
  const seed = (path: string) => {
    if (loadedHistory.has(path)) return;
    loadedHistory.add(path);
    void backend
      .readHistory(path)
      .then((text) => text && history.seed(parseHistory(text)))
      .catch(() => undefined);
  };
  const memory = input.storage ?? { load: () => read(KEY_DIRECTORY), save: (path: string) => write(KEY_DIRECTORY, path) };
  const links: TerminalStore["links"] = { open: null };
  const workspace = new TerminalWorkspace<TerminalSession>({
    home,
    memory,
    makeSession: (directory) => {
      const openPath: PathOpener = (link, where) => {
        if (!links.open) return false;
        links.open(link, where, (text) => session.notify(text));
        return true;
      };
      const session: TerminalSession = new TerminalSession({
        shell,
        directory,
        home,
        backend,
        history,
        createEngine: (size) => input.createEngine(size, openPath),
        integrationEnabled: prefs.hooks,
        nativeBlocks: prefs.nativeBlocks,
        // Read when the session is made, as on the Mac: a program added in settings counts from the next tab.
        allowlist: new Set([...DEFAULT_ALLOWLIST, ...(prefs.interactiveCommands?.() ?? [])]),
      });
      session.onHistoryFile = seed;
      return session;
    },
  });
  return {
    workspace,
    history,
    completion,
    backend,
    home,
    onCompletionLoad: (listener) => {
      loadListeners.add(listener);
      return () => loadListeners.delete(listener);
    },
    shellId: () => shell,
    setShell: (next) => {
      shell = next;
      prefs.setShell(next);
    },
    shells: input.shells,
    links,
  };
}
