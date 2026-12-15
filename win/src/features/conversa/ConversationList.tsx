import { useState, type DragEvent, type ReactNode } from "react";
import { useContextMenu, type MenuItem } from "../../components/ContextMenu";
import { CloseIcon, PinFilledIcon, SendIcon, SpinnerIcon } from "../../shell/icons";
import type { ConversationSummary, TelegramTopic, TelegramView, ThinkingState } from "../../api/types";
import { search, sections, topicPinKey, type TopicEntry } from "../../state/topics";
import { relativeDate } from "./format";
import styles from "./ConversationList.module.css";

type Props = {
  items: ConversationSummary[];
  currentId: string | null;
  status: Record<string, ThinkingState>;
  attention: Set<string>;
  pins?: string[];
  telegram?: TelegramView | null;
  /** The thread being closed, the conversation being shared. */
  closing?: ReadonlySet<number>;
  sharing?: string | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete?: (id: string) => void;
  onRename?: (id: string, title: string) => void;
  onTogglePin?: (id: string) => void;
  onMovePin?: (id: string, delta: number) => void;
  onOpenTopic?: (topic: TelegramTopic) => void;
  onCloseTopic?: (thread: number) => void;
  onDragTopics?: (shown: number[], final: number[], pinnedCount: number) => void;
  onShare?: (id: string) => void;
  onPhone?: (id: string) => void;
  onReturn?: (id: string) => void;
  onConnectTelegram?: () => void;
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

const botNote = (view: TelegramView): string | null =>
  view.status.state === "down" ? `Bot fora: ${view.status.detail ?? "sem resposta"}` : null;

export function ConversationList(props: Props) {
  const {
    items,
    currentId,
    status,
    attention,
    pins = [],
    telegram = null,
    closing,
    sharing = null,
    onOpen,
    onNew,
    onDelete,
    onRename,
    onTogglePin,
    onMovePin,
    onOpenTopic,
    onCloseTopic,
    onDragTopics,
    onShare,
    onPhone,
    onReturn,
    onConnectTelegram,
  } = props;
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [explaining, setExplaining] = useState(false);
  const withTelegram = telegram !== null;
  const split = sections(items, telegram?.enabled ? telegram.topics : null, pins);
  const searching = query.trim() !== "";
  const hits = search(query, split, items);
  const local = searching ? [] : split.local;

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
    if (from.startsWith("tg:") || target.startsWith("tg:")) {
      dropTopic(from, target);
      return;
    }
    const a = pins.indexOf(from);
    const b = pins.indexOf(target);
    if (a >= 0 && b >= 0) onMovePin(from, b - a);
  };

  const shownThreads = split.telegram.map((e) => e.topic.thread);
  const pinnedTopics = split.telegram.filter((e) => pins.includes(topicPinKey(e.topic.thread))).length;
  const dropTopic = (from: string, target: string) => {
    const a = Number(from.slice(3));
    const b = Number(target.slice(3));
    if (!onDragTopics || !shownThreads.includes(a) || !shownThreads.includes(b)) return;
    const final = shownThreads.filter((t) => t !== a);
    final.splice(final.indexOf(b) + (shownThreads.indexOf(a) < shownThreads.indexOf(b) ? 1 : 0), 0, a);
    onDragTopics(shownThreads, final, pinnedTopics);
  };

  const canShare = (c: ConversationSummary) =>
    telegram?.enabled === true && c.has_session === true && sharing === null && status[c.id] !== "thinking";

  const conversationRow = (c: ConversationSummary): ReactNode => {
    const pinIndex = c.closed === true ? -1 : pins.indexOf(c.id);
    const pinned = pinIndex >= 0;
    const away = c.away === true;
    const menuItems = (): MenuItem[] => [
      ...(c.closed !== true && onTogglePin ? [{ label: pinned ? "Desafixar" : "Fixar", onSelect: () => onTogglePin(c.id) }] : []),
      ...(pinned && onMovePin
        ? [
            { label: "Mover para cima", onSelect: () => onMovePin(c.id, -1), disabled: pinIndex === 0 },
            { label: "Mover para baixo", onSelect: () => onMovePin(c.id, 1), disabled: pinIndex === pins.length - 1 },
          ]
        : []),
      ...(c.closed !== true && telegram?.enabled && onShare
        ? [{ label: "Compartilhar no Telegram", onSelect: () => onShare(c.id), disabled: !canShare(c) }]
        : []),
      ...(c.closed !== true && telegram?.enabled && away && onReturn
        ? [{ label: "Voltar ao PC", onSelect: () => onReturn(c.id) }]
        : []),
      ...(c.closed !== true && telegram?.enabled && !away && onPhone
        ? [{ label: "Continuar no celular", onSelect: () => onPhone(c.id), disabled: !canShare(c) }]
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
                  {away && <PhoneBadge />}
                  {sharing === c.id && <Busy label="Compartilhando…" />}
                  {c.closed === true && <span className={styles.closed}>encerrada</span>}
                </span>
                {c.updated_at && <span className={styles.date}>{relativeDate(c.updated_at)}</span>}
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
  };

  const topicRow = (entry: TopicEntry): ReactNode => {
    const { topic, record } = entry;
    const key = topicPinKey(topic.thread);
    const pinned = pins.includes(key);
    const id = record?.id ?? null;
    const away = record?.away === true;
    const shut = closing?.has(topic.thread) === true;
    const thinking = id !== null && status[id] === "thinking";
    const waiting = id !== null && attention.has(id);
    const turns = topic.turns === 1 ? "1 turno" : `${topic.turns} turnos`;
    const caption = topic.last_used ? `${relativeDate(topic.last_used)} · ${turns}` : turns;
    const menuItems = (): MenuItem[] => [
      ...(onTogglePin ? [{ label: pinned ? "Desafixar" : "Fixar", onSelect: () => onTogglePin(key) }] : []),
      ...(away && id && onReturn ? [{ label: "Voltar ao PC", onSelect: () => onReturn(id) }] : []),
      ...(!away && id && onPhone ? [{ label: "Continuar no celular", onSelect: () => onPhone(id), disabled: shut || sharing !== null }] : []),
      ...(!topic.fixed && onCloseTopic ? [{ label: "Encerrar tópico", danger: true, onSelect: () => setConfirming(key) }] : []),
    ];
    const selected = currentId === `tg:${topic.thread}` || (id !== null && id === currentId);
    return (
      <Row
        key={key}
        menuItems={menuItems}
        className={`${styles.row} ${selected ? styles.current : ""} ${dragged === key ? styles.lifted : ""}`}
        draggable={!shut}
        onDragStart={() => setDragged(key)}
        onDragEnd={() => setDragged(null)}
        onDragOver={(e) => {
          if (dragged?.startsWith("tg:")) e.preventDefault();
        }}
        onDrop={() => drop(key)}
      >
        {confirming === key ? (
          <div className={styles.confirm}>
            <span className={styles.ask}>Encerrar «{topic.name}»?</span>
            <button
              type="button"
              className={styles.confirmYes}
              onClick={() => {
                setConfirming(null);
                onCloseTopic?.(topic.thread);
              }}
            >
              Encerrar
            </button>
            <button type="button" className={styles.confirmNo} onClick={() => setConfirming(null)}>
              Cancelar
            </button>
          </div>
        ) : (
          <>
            <button type="button" className={styles.open} onClick={() => onOpenTopic?.(topic)} title={topic.name}>
              <span className={styles.titleLine}>
                <span className={styles.title}>{topic.name}</span>
                {pinned && (
                  <span className={styles.pin} title="Fixado" role="img" aria-label="Fixado">
                    <PinFilledIcon size={10} />
                  </span>
                )}
                {away && <PhoneBadge />}
              </span>
              <span className={styles.date}>{shut ? "encerrando…" : caption}</span>
              {record?.preview && <span className={styles.preview}>{record.preview}</span>}
            </button>
            {shut ? (
              <Busy label="Encerrando…" />
            ) : waiting ? (
              <span className={`${styles.dot} ${styles.attention}`} title="Precisa de atenção" />
            ) : thinking ? (
              <span className={`${styles.dot} ${styles.busy}`} title="Respondendo…" />
            ) : null}
            {!topic.fixed && onCloseTopic && !shut && (
              <button
                type="button"
                className={styles.delete}
                onClick={() => setConfirming(key)}
                title="Encerrar o tópico no Telegram"
                aria-label={`Encerrar o tópico ${topic.name}`}
              >
                <CloseIcon size={12} />
              </button>
            )}
          </>
        )}
      </Row>
    );
  };

  const empty = searching ? hits.length === 0 : items.filter((c) => c.closed !== true).length === 0 && !withTelegram;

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
        {empty && <div className={styles.empty}>Nenhuma conversa encontrada</div>}
        {searching ? (
          hits.map((hit) =>
            hit.kind === "topic" ? topicRow(hit.entry) : conversationRow(hit.item),
          )
        ) : (
          <>
            {withTelegram && <Section title="Local" />}
            {local.map(conversationRow)}
            {withTelegram && (
              <>
                <Section title="Telegram" dot={statusDot(telegram)} />
                {!telegram.enabled ? (
                  <div className={styles.connect}>
                    <button
                      type="button"
                      className={styles.connectButton}
                      onClick={() => {
                        setExplaining(true);
                        onConnectTelegram?.();
                      }}
                    >
                      <SendIcon size={12} /> Conectar Telegram
                    </button>
                    {explaining && !onConnectTelegram && <div className={styles.note}>Conecte o bot em Ajustes.</div>}
                  </div>
                ) : (
                  <>
                    {botNote(telegram) && <div className={styles.note}>{botNote(telegram)}</div>}
                    {telegram.error && <div className={styles.note}>{telegram.error}</div>}
                    {telegram.topics === null && !telegram.error && (
                      <>
                        <span className={styles.skeletonRow} />
                        <span className={styles.skeletonRow} />
                      </>
                    )}
                    {telegram.topics !== null && split.telegram.length === 0 && <div className={styles.note}>Nenhum tópico aberto</div>}
                    {split.telegram.map(topicRow)}
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </nav>
  );
}

function statusDot(view: TelegramView): string | undefined {
  if (!view.enabled) return undefined;
  return view.status.state === "up" ? styles.up : view.status.state === "down" ? styles.down : styles.checking;
}

function Section({ title, dot }: { title: string; dot?: string }) {
  return (
    <div className={styles.section}>
      <span>{title}</span>
      {dot && <span className={`${styles.statusDot} ${dot}`} title={title === "Telegram" ? "Bot do Telegram" : undefined} />}
    </div>
  );
}

function PhoneBadge() {
  return (
    <span className={styles.pin} title="No celular" role="img" aria-label="No celular">
      <SendIcon size={10} />
    </span>
  );
}

function Busy({ label }: { label: string }) {
  return (
    <span className={`${styles.pin} ${styles.spin}`} title={label} role="img" aria-label={label}>
      <SpinnerIcon size={10} />
    </span>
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
