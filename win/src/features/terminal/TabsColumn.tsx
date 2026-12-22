import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { CheckIcon, CloseIcon, MenuIcon, PlusIcon, SpinnerIcon, TerminalIcon } from "../../shell/icons";
import { abbreviateDirectory } from "./directory";
import { matchesQuery, tabTitle, type Tab } from "./layout";
import { useWorkspace } from "./hooks";
import type { TerminalSession } from "./session";
import type { TerminalStore } from "./store";
import styles from "./TabsColumn.module.css";

// The tab's icon is the terminal, with a small badge for what its command is doing (none while idle), as on the Mac.
const BADGE: Record<string, { icon: ReactNode; className: string; label: string } | undefined> = {
  idle: undefined,
  running: { icon: <SpinnerIcon size={9} />, className: styles.running!, label: "Em execução" },
  succeeded: { icon: <CheckIcon size={9} />, className: styles.ok!, label: "Terminou" },
  failed: { icon: <CloseIcon size={9} />, className: styles.fail!, label: "Falhou" },
};

function TabIcon({ state }: { state: string }) {
  const badge = BADGE[state];
  return (
    <span className={styles.tabIcon} data-state={state} title={badge?.label ?? "Parado"} aria-label={badge?.label ?? "Parado"}>
      <TerminalIcon size={15} />
      {badge && <span className={`${styles.badge} ${badge.className}`}>{badge.icon}</span>}
    </span>
  );
}

function shortcut(index: number, count: number): string | null {
  if (index < 8) return `Ctrl+${index + 1}`;
  return index === count - 1 ? "Ctrl+9" : null;
}

type Props = { store: TerminalStore; collapsed: boolean; onToggle: () => void; onShellChange: () => void };

// The column's width, as on the Mac: dragged from its right edge, kept between 160 and 320, and remembered.
export const WIDTH_KEY = "wisp.terminal.sidebarWidth";
export const WIDTH_MIN = 160;
export const WIDTH_MAX = 320;
const WIDTH_DEFAULT = 200;
const WIDTH_STEP = 16;
const clampWidth = (width: number) => Math.min(Math.max(width, WIDTH_MIN), WIDTH_MAX);

function savedWidth(): number | null {
  try {
    const stored = window.localStorage.getItem(WIDTH_KEY);
    const width = stored === null ? NaN : Number(stored);
    return Number.isFinite(width) ? clampWidth(width) : null;
  } catch {
    return null;
  }
}

function saveWidth(width: number): void {
  try {
    window.localStorage.setItem(WIDTH_KEY, String(width));
  } catch {
    // Not remembering the width is not worth an error.
  }
}

export function TabsColumn({ store, collapsed, onToggle, onShellChange }: Props) {
  const { workspace } = store;
  useWorkspace(workspace);
  const column = useRef<HTMLElement>(null);
  const [width, setWidth] = useState<number | null>(savedWidth);
  const widthNow = useRef(width);
  widthNow.current = width;

  const resizeFrom = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const start = widthNow.current ?? (column.current?.getBoundingClientRect().width || WIDTH_DEFAULT);
    const move = (e: MouseEvent) => setWidth(clampWidth(start + e.clientX - startX));
    const stop = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stop);
      if (widthNow.current !== null) saveWidth(widthNow.current);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
  };
  const resizeByKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const current = widthNow.current ?? (column.current?.getBoundingClientRect().width || WIDTH_DEFAULT);
    const next = clampWidth(current + (event.key === "ArrowRight" ? WIDTH_STEP : -WIDTH_STEP));
    setWidth(next);
    saveWidth(next);
  };
  // What the rows show (state badge, title, folder) changes in the sessions, not in the workspace: redraw when any of it does.
  const [, redraw] = useState(0);
  const shown = useRef("");
  const ids = workspace.sessions.map((s) => s.id).join(",");
  useEffect(() => {
    const signature = () => workspace.sessions.map((s) => `${s.activity.state}|${s.activity.command}|${s.name}|${s.directory}`).join("\n");
    shown.current = signature();
    const offs = workspace.sessions.map((s) =>
      s.subscribe(() => {
        const now = signature();
        if (now === shown.current) return;
        shown.current = now;
        redraw((n) => n + 1);
      }),
    );
    return () => offs.forEach((off) => off());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace, ids]);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; title: string } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  // The slot a dragged tab would land in: 0 is before the first tab, tabs.length after the last.
  const [slot, setSlot] = useState<number | null>(null);
  const renaming = workspace.renamingTabId;
  const tabs = workspace.layout.tabs;

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menu]);

  const info = (tab: Tab) => {
    const session: TerminalSession | undefined = workspace.session(tab.focused);
    const title = tabTitle(tab.customTitle, session?.activity.command ?? null, session?.name ?? "");
    const folder = session ? abbreviateDirectory(session.directory, store.home) : "";
    return { title: title || tab.customTitle || "", folder, state: session?.activity.state ?? "idle", directory: session?.directory ?? "" };
  };

  const startRenaming = (tab: Tab, title: string) => {
    setDraft(tab.customTitle ?? title);
    workspace.startRenaming(tab.id);
  };
  const finishRenaming = (tab: Tab, title: string) => {
    if (tab.customTitle === null && draft === title) workspace.cancelRenaming();
    else workspace.rename(tab.id, draft);
  };

  if (collapsed) {
    // The folded column keeps the selected tab's name, as the Mac's toolbar does.
    const selectedTab = tabs.find((t) => t.id === workspace.layout.selectedTabId);
    const selectedTitle = selectedTab ? info(selectedTab).title : "";
    return (
      <nav className={`${styles.column} ${styles.collapsed}`} aria-label="Abas do terminal">
        <button type="button" className={styles.iconButton} onClick={onToggle} title="Mostrar abas (Ctrl+Shift+B)" aria-label="Mostrar abas">
          <MenuIcon size={14} />
        </button>
        <button type="button" className={styles.iconButton} onClick={() => workspace.openSession()} title="Nova aba (Ctrl+T)" aria-label="Nova aba">
          <PlusIcon size={14} />
        </button>
        {selectedTitle && (
          <span className={styles.collapsedTitle} data-testid="selected-tab-title" title={selectedTitle}>
            {selectedTitle}
          </span>
        )}
      </nav>
    );
  }

  const rows = tabs.map((tab, index) => ({ tab, index, ...info(tab) })).filter((r) => matchesQuery(query, [r.title, r.folder, r.directory]));
  // Dragging reorders the whole list, so it only makes sense while no search is hiding tabs.
  const reorderable = query.trim() === "" && renaming === null;
  const endDrag = () => {
    setDragging(null);
    setSlot(null);
  };
  const drop = () => {
    const source = tabs.findIndex((t) => t.id === dragging);
    if (dragging !== null && slot !== null && source >= 0) workspace.moveTab(dragging, slot > source ? slot - 1 : slot);
    endDrag();
  };

  return (
    <nav ref={column} className={styles.column} style={width === null ? undefined : { width }} aria-label="Abas do terminal">
      <div
        role="slider"
        aria-label="Largura das abas"
        aria-valuemin={WIDTH_MIN}
        aria-valuemax={WIDTH_MAX}
        aria-valuenow={width ?? undefined}
        tabIndex={0}
        title="Arraste para mudar a largura"
        style={{ position: "absolute", top: 0, right: -3, bottom: 0, width: 6, cursor: "col-resize", zIndex: 5 }}
        onMouseDown={resizeFrom}
        onKeyDown={resizeByKey}
      />
      <div className={styles.head}>
        <input
          className={styles.search}
          value={query}
          placeholder="Buscar abas…"
          aria-label="Buscar abas"
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="button" className={styles.iconButton} onClick={onToggle} title="Esconder abas (Ctrl+Shift+B)" aria-label="Esconder abas">
          <MenuIcon size={14} />
        </button>
      </div>
      <button type="button" className={styles.newRow} onClick={() => workspace.openSession()} title="Nova aba (Ctrl+T)">
        <span className={styles.plus}>
          <PlusIcon size={13} />
        </span>
        <span className={styles.newLabel}>Nova aba</span>
      </button>
      <div className={styles.rows}>
        {rows.map(({ tab, index, title, folder, state, directory }) => {
          const selected = workspace.layout.selectedTabId === tab.id;
          const key = shortcut(index, tabs.length);
          return (
            <div
              key={tab.id}
              className={`${styles.row} ${selected ? styles.selected : ""}`}
              draggable={reorderable}
              data-dragging={dragging === tab.id}
              data-drop={dragging !== null && slot === index ? "before" : dragging !== null && slot === index + 1 && index === tabs.length - 1 ? "after" : undefined}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", tab.id);
                setDragging(tab.id);
              }}
              onDragOver={(event) => {
                if (dragging === null) return;
                event.preventDefault();
                const box = event.currentTarget.getBoundingClientRect();
                setSlot(event.clientY < box.top + box.height / 2 ? index : index + 1);
              }}
              onDrop={(event) => {
                event.preventDefault();
                drop();
              }}
              onDragEnd={endDrag}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ id: tab.id, x: event.clientX, y: event.clientY, title });
              }}
            >
              {renaming === tab.id ? (
                <div className={styles.rowMain}>
                  <TabIcon state={state} />
                  <input
                    className={styles.rename}
                    value={draft}
                    aria-label="Nome da aba"
                    autoFocus
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={() => finishRenaming(tab, title)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") finishRenaming(tab, title);
                      if (event.key === "Escape") workspace.cancelRenaming();
                    }}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className={styles.rowMain}
                  aria-current={selected}
                  title={key ? `${title} — ${key}${directory ? `\n${directory}` : ""}` : directory}
                  onClick={() => workspace.selectTab(tab.id)}
                  onDoubleClick={() => startRenaming(tab, title)}
                >
                  <TabIcon state={state} />
                  <span className={styles.text}>
                    <span className={styles.title}>{title}</span>
                    <span className={styles.folder}>{folder}</span>
                  </span>
                </button>
              )}
              <button type="button" className={styles.close} onClick={() => workspace.closeTab(tab.id)} title="Fechar aba" aria-label="Fechar aba">
                <CloseIcon size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <ShellPicker store={store} onChange={onShellChange} />
      {menu && (
        <div className={styles.menu} role="menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(event) => event.stopPropagation()}>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const tab = tabs.find((t) => t.id === menu.id);
              setMenu(null);
              if (tab) startRenaming(tab, menu.title);
            }}
          >
            Renomear
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              workspace.closeTab(menu.id);
            }}
          >
            Fechar aba
          </button>
        </div>
      )}
    </nav>
  );
}

function ShellPicker({ store, onChange }: { store: TerminalStore; onChange: () => void }) {
  if (store.shells.length < 2) return null;
  return (
    <label className={styles.shell}>
      <span>Shell</span>
      <select
        value={store.shellId()}
        onChange={(event) => {
          store.setShell(event.target.value as ReturnType<TerminalStore["shellId"]>);
          onChange();
        }}
      >
        {store.shells.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
    </label>
  );
}
