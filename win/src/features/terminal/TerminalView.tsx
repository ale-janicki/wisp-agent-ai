import { useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createFeatureApi } from "../../api/feature";
import { openTarget } from "../../shell/bridge";
import { ShellContext } from "../../shell/context";
import { openLocalLink, type PathDeps } from "./openPath";
import { PaneArea } from "./PaneArea";
import { blockText } from "./BlockRow";
import type { CopyKind } from "./blocks";
import { isTabShortcut, shortcutFor, type Shortcut } from "./shortcuts";
import { preferences, type TerminalStore } from "./store";
import { TabsColumn } from "./TabsColumn";
import { useWorkspace } from "./hooks";
import styles from "./TerminalTab.module.css";

export function runShortcut(store: TerminalStore, shortcut: Shortcut, ui: { toggleTabs: () => void; toggleFind: () => void }): boolean {
  const { workspace } = store;
  switch (shortcut.type) {
    case "newTab": workspace.openSession(); return true;
    case "closePane": return workspace.closeSelected();
    case "reopenTab": return workspace.reopenClosedTab();
    case "split": return workspace.split(shortcut.axis);
    case "maximize": return workspace.toggleMaximize();
    case "rename": return workspace.renameSelectedTab();
    case "selectTab": return workspace.selectTabAt(shortcut.index);
    case "lastTab": return workspace.selectLastTab();
    case "adjacentTab": return workspace.selectAdjacentTab(shortcut.offset);
    case "adjacentPane": return workspace.focusAdjacentPane(shortcut.offset);
    case "moveTab": return workspace.moveSelectedTab(shortcut.offset);
    case "moveFocus": return workspace.moveFocus(shortcut.direction);
    case "resizePane": return workspace.resizeFocused(shortcut.direction);
    case "toggleTabs": ui.toggleTabs(); return true;
    case "find": ui.toggleFind(); return true;
    case "toggleGrid": workspace.selected?.toggleGrid(); return workspace.selected !== undefined;
    case "copy": return copySelection(store, shortcut.what);
    case "jumpBlock": return jumpBlock(store, shortcut.offset, shortcut.extend);
  }
}

/** The selected blocks first, as on the Mac app; with none selected, whatever text is highlighted. */
function copySelection(store: TerminalStore, what: CopyKind): boolean {
  const session = store.workspace.selected;
  if (!session) return false;
  const chosen = session.blocks.blocks.filter((b) => session.selectedIds.has(b.id));
  if (chosen.length > 0) {
    void navigator.clipboard.writeText(chosen.map((b) => blockText(b, what)).join("\n\n"));
    return true;
  }
  const text = (window.getSelection()?.toString() ?? "") || session.engine.selection?.() || "";
  if (text === "") return false;
  void navigator.clipboard.writeText(text);
  return true;
}

function jumpBlock(store: TerminalStore, offset: 1 | -1, extend: boolean): boolean {
  const session = store.workspace.selected;
  if (!session || session.mode.kind === "grid") return false;
  const ids = session.blocks.blocks.map((b) => b.id);
  if (ids.length === 0) return false;
  const from = extend ? (session.rangeEnd ?? session.selectedBlockId) : session.selectedBlockId;
  const at = from === null ? -1 : ids.indexOf(from);
  const target = at < 0 ? (offset < 0 ? ids.length - 1 : 0) : Math.min(ids.length - 1, Math.max(0, at + offset));
  const id = ids[target]!;
  session.selectBlock(id, extend && session.selectedBlockId !== null ? "range" : "replace");
  document.querySelector(`[data-focused="true"] [data-block="${id}"]`)?.scrollIntoView?.({ block: "nearest" });
  return true;
}

const BRAIN_OPEN_KEY = "wisp.brain.open";

/** A clicked path opens through the app: a note of the vault in the Brain tab, anything else in the system's app. Needs the panel around it. */
function usePathLinks(store: TerminalStore): void {
  const shell = useContext(ShellContext);
  useEffect(() => {
    if (!shell) return;
    const brain = createFeatureApi(shell.info, "brain", shell.fetchImpl);
    const settings = createFeatureApi(shell.info, "settings", shell.fetchImpl);
    store.links.open = (link, directory, notify) => {
      const deps: PathDeps = {
        brainRoot: async () => (await settings.get<{ paths: { brain: string | null } }>("/state")).paths.brain,
        noteExists: async (relative) => {
          await brain.get("/note", { path: relative });
          return true;
        },
        openNote: (relative, line) => {
          localStorage.setItem(BRAIN_OPEN_KEY, JSON.stringify(line === null ? { path: relative } : { path: relative, line }));
          shell.navigate("brain");
        },
        openFile: openTarget,
      };
      void openLocalLink(link, directory, deps).then((problem) => problem && notify(problem));
    };
    return () => {
      store.links.open = null;
    };
  }, [shell, store]);
}

export function TerminalView({ store }: { store: TerminalStore }) {
  const { workspace } = store;
  useWorkspace(workspace);
  usePathLinks(store);
  const [collapsed, setCollapsed] = useState(preferences.tabsCollapsed());
  const [finding, setFinding] = useState<string | null>(null);
  const [, redraw] = useState(0);
  const tab = workspace.layout.selectedTab;

  const toggleTabs = useCallback(() => {
    setCollapsed((was) => {
      preferences.setTabsCollapsed(!was);
      return !was;
    });
  }, []);
  const toggleFind = useCallback(() => setFinding((was) => (was === null ? (workspace.selectedId ?? null) : null)), [workspace]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const grid = workspace.selected?.mode.kind === "grid";
    const mode = workspace.selected?.mode;
    const programScreen = mode?.kind === "grid" && (mode.reason === "alternateScreen" || mode.reason === "mouseTracking" || mode.reason === "allowlisted");
    const shortcut = shortcutFor(event.nativeEvent, { fullScreen: workspace.selected !== undefined && (grid || workspace.selected.isCommandRunning), grid, programScreen });
    if (!shortcut) return;
    const handled = runShortcut(store, shortcut, { toggleTabs, toggleFind });
    // Ctrl+Shift+W inside the terminal is the terminal's (close this session) and never the app's (open the window), handled or not.
    if (handled || shortcut.type === "closePane") {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  // The tab shortcuts also work with nothing in the terminal focused (after the last pane closed, or after a click on the
  // empty area), as long as no text field is being edited. Inside the terminal the handler above has already had its turn.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onWindowKey = (event: globalThis.KeyboardEvent) => {
      // Mounted means in front: the shell renders only the current tab.
      if (event.defaultPrevented || !root.current) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && (root.current.contains(target) || target.closest("input, textarea, select, [contenteditable]"))) return;
      const shortcut = shortcutFor(event);
      if (!shortcut || !isTabShortcut(shortcut)) return;
      if (runShortcut(store, shortcut, { toggleTabs, toggleFind })) event.preventDefault();
    };
    window.addEventListener("keydown", onWindowKey);
    return () => window.removeEventListener("keydown", onWindowKey);
  }, [store, toggleTabs, toggleFind]);

  return (
    <div className={styles.terminal} data-terminal ref={root} onKeyDownCapture={onKeyDown}>
      <TabsColumn store={store} collapsed={collapsed} onToggle={toggleTabs} onShellChange={() => redraw((n) => n + 1)} />
      <section className={styles.content} aria-label="Terminal">
        {tab ? (
          <PaneArea key={tab.id} store={store} tab={tab} findFor={finding} onCloseFind={() => setFinding(null)} />
        ) : (
          <div className={styles.empty}>
            <p>Nenhuma sessão aberta</p>
            <button type="button" onClick={() => workspace.openSession()}>
              Nova sessão
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
