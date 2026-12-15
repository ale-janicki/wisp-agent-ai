import { useMemo, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, DrawingIcon, FileIcon, FolderIcon, FolderOpenIcon, ImageIcon, MoreIcon, NoteIcon, PlusIcon, SidebarIcon, StarFilledIcon } from "../../shell/icons";
import { displayName, kindOf, parentOf, treeRows } from "./treeRows";
import type { TreeEntry } from "./types";
import styles from "./Tree.module.css";

type Create = { kind: "new-note"; folder: string } | { kind: "new-folder"; folder: string } | { kind: "new-drawing"; folder: string } | { kind: "new-canvas"; folder: string };
type Item = { kind: "rename"; path: string; isFolder: boolean } | { kind: "delete"; path: string; isFolder: boolean } | { kind: "bookmark"; path: string; isFolder: boolean } | { kind: "open-tab"; path: string; isFolder: boolean } | { kind: "reveal"; path: string; isFolder: boolean };
export type TreeAction = Create | Item;

function KindIcon({ path, isFolder, expanded }: { path: string; isFolder: boolean; expanded: boolean }) {
  if (isFolder) return expanded ? <FolderOpenIcon size={14} /> : <FolderIcon size={14} />;
  switch (kindOf(path)) {
    case "note": return <NoteIcon size={14} />;
    case "drawing": return <DrawingIcon size={14} />;
    case "image": return <ImageIcon size={14} />;
    default: return <FileIcon size={14} />;
  }
}

type Props = {
  entries: TreeEntry[];
  expanded: ReadonlySet<string>;
  active: string | null;
  /** Folder of the open note: where the header's "new" actions create things (the Mac's behaviour). */
  currentFolder?: string;
  bookmarks: string[];
  onToggle: (folder: string) => void;
  onCollapseAll: () => void;
  onOpen: (path: string, newTab: boolean) => void;
  onAction: (action: TreeAction) => void;
  onMove: (from: string, to: string) => void;
};

export function Tree({ entries, expanded, active, currentFolder = "", bookmarks, onToggle, onCollapseAll, onOpen, onAction, onMove }: Props) {
  const rows = useMemo(() => treeRows(entries, expanded), [entries, expanded]);
  const [menu, setMenu] = useState<{ path: string; isFolder: boolean; x: number; y: number; header?: boolean } | null>(null);
  const [overRoot, setOverRoot] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const stars = new Set(bookmarks);

  const folderFor = (path: string, isFolder: boolean) => (isFolder ? path : parentOf(path));
  const choose = (action: TreeAction) => {
    setMenu(null);
    onAction(action);
  };

  return (
    <nav className={styles.tree} aria-label="Pastas e notas" onClick={() => setMenu(null)}>
      <div className={styles.head}>
        <span>Pastas e notas</span>
        <span className={styles.tools}>
          <button type="button" title="Nova nota" aria-label="Nova nota" onClick={() => onAction({ kind: "new-note", folder: currentFolder })}>
            <PlusIcon size={14} />
          </button>
          <button
            type="button"
            title="Novo desenho, canvas ou pasta"
            aria-label="Mais ações de criar"
            onClick={(e) => {
              e.stopPropagation();
              const box = e.currentTarget.getBoundingClientRect();
              setMenu({ path: currentFolder, isFolder: true, x: box.left, y: box.bottom, header: true });
            }}
          >
            <MoreIcon size={14} />
          </button>
          <button type="button" title="Recolher tudo" aria-label="Recolher tudo" onClick={onCollapseAll}>
            <SidebarIcon size={14} />
          </button>
        </span>
      </div>
      <div
        className={`${styles.rows} ${overRoot ? styles.over : ""}`}
        role="tree"
        onDragOver={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          setOverRoot(true);
        }}
        onDragLeave={() => setOverRoot(false)}
        onDrop={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          setOverRoot(false);
          const from = e.dataTransfer.getData("text/wisp-path");
          if (from && parentOf(from) !== "") onMove(from, from.split("/").pop() ?? from);
        }}
      >
        {bookmarks.length > 0 && (
          <div className={styles.group}>
            <span className={styles.caption}>Favoritos</span>
            {bookmarks.map((path) => (
              <button key={path} type="button" className={`${styles.row} ${path === active ? styles.active : ""}`} onClick={(e) => onOpen(path, e.ctrlKey || e.metaKey)}>
                <span className={styles.star}>
                  <StarFilledIcon size={12} />
                </span>
                {displayName(path, false)}
              </button>
            ))}
          </div>
        )}
        {rows.length === 0 && <p className={styles.empty}>Nenhuma nota</p>}
        {rows.map((row) => (
          <button
            key={row.path}
            type="button"
            role="treeitem"
            aria-expanded={row.isFolder ? row.expanded : undefined}
            draggable
            className={`${styles.row} ${row.path === active ? styles.active : ""} ${over === row.path ? styles.over : ""}`}
            style={{ paddingLeft: 8 + row.depth * 14 }}
            onClick={(e) => (row.isFolder ? onToggle(row.path) : onOpen(row.path, e.ctrlKey || e.metaKey))}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ path: row.path, isFolder: row.isFolder, x: e.clientX, y: e.clientY });
            }}
            onDragStart={(e) => e.dataTransfer.setData("text/wisp-path", row.path)}
            onDragOver={(e) => {
              if (row.isFolder) {
                e.preventDefault();
                setOver(row.path);
              }
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const from = e.dataTransfer.getData("text/wisp-path");
              if (from && row.isFolder && from !== row.path && !row.path.startsWith(from + "/")) onMove(from, `${row.path}/${from.split("/").pop()}`);
            }}
          >
            <span className={styles.chevron}>{row.isFolder ? row.expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} /> : null}</span>
            <span className={styles.glyph}>
              <KindIcon path={row.path} isFolder={row.isFolder} expanded={row.expanded} />
            </span>
            <span className={styles.name}>{row.name}</span>
            {row.isFolder && <span className={styles.count}>{row.childCount}</span>}
            {stars.has(row.path) && (
              <span className={styles.star}>
                <StarFilledIcon size={11} />
              </span>
            )}
          </button>
        ))}
      </div>
      {menu && (
        <ul className={styles.menu} style={{ left: menu.x, top: menu.y }} role="menu">
          {(menu.header
            ? [
                ["Nova nota", () => choose({ kind: "new-note", folder: currentFolder })],
                ["Nova pasta", () => choose({ kind: "new-folder", folder: currentFolder })],
                ["Novo desenho", () => choose({ kind: "new-drawing", folder: currentFolder })],
                ["Novo canvas", () => choose({ kind: "new-canvas", folder: currentFolder })],
              ]
            : [
            ...(menu.isFolder ? [] : [["Abrir em nova aba", () => choose({ kind: "open-tab", path: menu.path, isFolder: false })] as const]),
            ["Nova nota aqui", () => choose({ kind: "new-note", folder: folderFor(menu.path, menu.isFolder) })],
            [menu.isFolder ? "Nova subpasta" : "Nova pasta", () => choose({ kind: "new-folder", folder: folderFor(menu.path, menu.isFolder) })],
            ["Novo desenho aqui", () => choose({ kind: "new-drawing", folder: folderFor(menu.path, menu.isFolder) })],
            ["Novo canvas aqui", () => choose({ kind: "new-canvas", folder: folderFor(menu.path, menu.isFolder) })],
            ["Renomear ou mover…", () => choose({ kind: "rename", path: menu.path, isFolder: menu.isFolder })],
            ...(menu.isFolder ? [] : [[stars.has(menu.path) ? "Remover dos favoritos" : "Favoritar", () => choose({ kind: "bookmark", path: menu.path, isFolder: false })] as const]),
            ["Mostrar no Explorer", () => choose({ kind: "reveal", path: menu.path, isFolder: menu.isFolder })],
            ["Mover para o Lixo", () => choose({ kind: "delete", path: menu.path, isFolder: menu.isFolder })],
          ]).map(([label, run]) => (
            <li key={String(label)} role="none">
              <button type="button" role="menuitem" onClick={run as () => void}>
                {String(label)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
