import { useState, type DragEvent, type ReactNode } from "react";
import { useContextMenu, type MenuItem } from "../../components/ContextMenu";
import { CloseIcon, PinFilledIcon } from "../../shell/icons";
import type { ConversationSummary, ThinkingState } from "../../api/types";
import styles from "./ConversationList.module.css";

type Props = {
  items: ConversationSummary[];
  currentId: string | null;
  status: Record<string, ThinkingState>;
  attention: Set<string>;
  pins?: string[];
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete?: (id: string) => void;
  onRename?: (id: string, title: string) => void;
  onTogglePin?: (id: string) => void;
  onMovePin?: (id: string, delta: number) => void;
};

const fold = (text: string | null | undefined) =>
  (text ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function searchConversations(items: ConversationSummary[], query: string): ConversationSummary[] {
  const wanted = fold(query.trim());
  if (!wanted) return items.filter((c) => c.closed !== true);
  const hit = (c: ConversationSummary) => fold(c.title).includes(wanted) || fold(c.preview).includes(wanted);
  return [...items.filter((c) => c.closed !== true && hit(c)), ...items.filter((c) => c.closed === true && hit(c))];
}

/** Pinned conversations first, in the order they were pinned or dragged to; the rest keep the server order. */
export function orderConversations(items: ConversationSummary[], pins: string[]): ConversationSummary[] {
  const rank = (c: ConversationSummary) => (c.closed === true ? -1 : pins.indexOf(c.id));
  const pinned = items.filter((c) => rank(c) >= 0).sort((a, b) => rank(a) - rank(b));
  return [...pinned, ...items.filter((c) => rank(c) < 0)];
}

export function ConversationList({
  items,
  currentId,
  status,
  attention,
  pins = [],
  onOpen,
  onNew,
  onDelete,
  onRename,
  onTogglePin,
  onMovePin,
}: Props) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const shown = orderConversations(searchConversations(items, query), pins);

  const commit = (id: string) => {
    const title = draft.trim();
    setEditing(null);
    if (title && onRename) onRename(id, title);
  };

  const startRename = (c: ConversationSummary) => {
    if (!onRename) return;
    setDraft(c.title || "");
    setEditing(c.id);
  };

  const drop = (target: string) => {
    const from = dragged;
    setDragged(null);
    if (!from || from === target || !onMovePin) return;
    const a = pins.indexOf(from);
    const b = pins.indexOf(target);
    if (a >= 0 && b >= 0) onMovePin(from, b - a);
  };

  return (
    <nav className={styles.column} aria-label="Conversas">
      <div className={styles.head}>
        <span className={styles.heading}>Conversas</span>
        <button type="button" className={styles.new} onClick={onNew} title="Nova conversa (Ctrl+N)" aria-label="Nova conversa">
          +
        </button>
      </div>
      <div className={styles.search}>
        <input
          className={styles.searchInput}
          type="search"
          value={query}
          placeholder="Buscar conversa"
          aria-label="Buscar conversa"
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button type="button" className={styles.clear} onClick={() => setQuery("")} title="Limpar busca" aria-label="Limpar busca">
            <CloseIcon size={12} />
          </button>
        )}
      </div>
      <div className={styles.rows}>
        {shown.length === 0 && <div className={styles.empty}>Nenhuma conversa encontrada</div>}
        {shown.map((c) => {
          const pinIndex = c.closed === true ? -1 : pins.indexOf(c.id);
          const pinned = pinIndex >= 0;
          const menuItems = (): MenuItem[] => [
            ...(c.closed !== true && onTogglePin ? [{ label: pinned ? "Desafixar" : "Fixar", onSelect: () => onTogglePin(c.id) }] : []),
            ...(pinned && onMovePin
              ? [
                  { label: "Mover para cima", onSelect: () => onMovePin(c.id, -1), disabled: pinIndex === 0 },
                  { label: "Mover para baixo", onSelect: () => onMovePin(c.id, 1), disabled: pinIndex === pins.length - 1 },
                ]
              : []),
            ...(onRename ? [{ label: "Renomear", onSelect: () => startRename(c) }] : []),
            ...(onDelete ? [{ label: "Apagar conversa", danger: true, onSelect: () => setConfirming(c.id) }] : []),
          ];
          return (
            <Row
              key={c.id}
              menuItems={menuItems}
              className={`${styles.row} ${c.id === currentId ? styles.current : ""} ${dragged === c.id ? styles.lifted : ""}`}
              draggable={pinned && editing !== c.id}
              onDragStart={() => setDragged(c.id)}
              onDragEnd={() => setDragged(null)}
              onDragOver={(e) => {
                if (dragged && pinned && pins.includes(dragged)) e.preventDefault();
              }}
              onDrop={() => drop(c.id)}
            >
              {confirming === c.id ? (
                <div className={styles.confirm}>
                  <span className={styles.ask}>Apagar «{c.title || "Nova conversa"}»?</span>
                  <button
                    type="button"
                    className={styles.confirmYes}
                    onClick={() => {
                      setConfirming(null);
                      onDelete?.(c.id);
                    }}
                  >
                    Apagar
                  </button>
                  <button type="button" className={styles.confirmNo} onClick={() => setConfirming(null)}>
                    Cancelar
                  </button>
                </div>
              ) : (
                <>
                  {editing === c.id ? (
                    <input
                      className={styles.rename}
                      value={draft}
                      autoFocus
                      aria-label="Renomear conversa"
                      onChange={(e) => setDraft(e.target.value)}
                      onBlur={() => commit(c.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commit(c.id);
                        if (e.key === "Escape") setEditing(null);
                      }}
                    />
                  ) : (
                    <button type="button" className={styles.open} onClick={() => onOpen(c.id)} onDoubleClick={() => startRename(c)} title={c.title}>
                      <span className={styles.titleLine}>
                        <span className={styles.title}>{c.title || "Nova conversa"}</span>
                        {pinned && (
                          <span className={styles.pin} title="Fixada" role="img" aria-label="Fixada">
                            <PinFilledIcon size={10} />
                          </span>
                        )}
                        {c.closed === true && <span className={styles.closed}>encerrada</span>}
                      </span>
                      {c.preview && <span className={styles.preview}>{c.preview}</span>}
                    </button>
                  )}
                  {attention.has(c.id) ? (
                    <span className={`${styles.dot} ${styles.attention}`} title="Precisa de atenção" />
                  ) : status[c.id] === "thinking" ? (
                    <span className={`${styles.dot} ${styles.busy}`} title="Respondendo…" />
                  ) : null}
                  {onDelete && (
                    <button
                      type="button"
                      className={styles.delete}
                      onClick={() => setConfirming(c.id)}
                      title="Apagar conversa"
                      aria-label={`Apagar conversa ${c.title || "Nova conversa"}`}
                    >
                      <CloseIcon size={12} />
                    </button>
                  )}
                </>
              )}
            </Row>
          );
        })}
      </div>
    </nav>
  );
}

type RowProps = {
  menuItems: () => MenuItem[];
  className: string;
  draggable: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: () => void;
  children: ReactNode;
};

function Row({ menuItems, children, ...rest }: RowProps) {
  const { onContextMenu, menu } = useContextMenu(menuItems);
  return (
    <div {...rest} onContextMenu={onContextMenu}>
      {children}
      {menu}
    </div>
  );
}
