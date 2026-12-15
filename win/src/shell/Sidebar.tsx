import { WispAvatar } from "../components/WispAvatar";
import type { Recording } from "../components/Pill";
import type { Feature } from "../features/types";
import { WindowIcon } from "./icons";
import styles from "./Sidebar.module.css";

type Props = {
  features: readonly Feature[];
  selected: string;
  onSelect: (id: string) => void;
  compact: boolean;
  windowed: boolean;
  onToggleWindow: () => void;
  status: { label: string; tone: "ok" | "busy" | "error" };
  /** The agent's status line of the last reply. */
  statusLine?: string | null;
  persona?: { name: string; avatar: string | null };
  /** Counters per tab id: conversations, open tasks, events left today. */
  counts?: Record<string, number | null>;
  recording?: Recording | null;
};

export function Sidebar({ features, selected, onSelect, compact, windowed, onToggleWindow, status, statusLine, persona, counts = {}, recording = null }: Props) {
  const row = (f: Feature) => {
    const on = f.id === selected;
    const count = counts[f.id];
    const badge = count && count > 0 ? count : null;
    const recordingDot =
      f.id === "meetings" && recording ? (
        <span className={`${styles.rec} ${recording === "paused" ? styles.paused : ""}`} role="img" aria-label={recording === "paused" ? "Gravação pausada" : "Gravando"} title={recording === "paused" ? "Gravação pausada" : "Gravando"} />
      ) : null;
    return (
      <button
        key={f.id}
        type="button"
        className={`${styles.row} ${on ? styles.on : ""}`}
        aria-current={on ? "page" : undefined}
        aria-label={f.label}
        title={compact ? f.label : undefined}
        onClick={() => onSelect(f.id)}
      >
        <span className={styles.icon}>
          <f.icon size={16} />
          {compact && (recordingDot ?? (badge !== null && f.placement !== "bottom" ? <span className={styles.mark} aria-hidden /> : null))}
        </span>
        {!compact && <span className={styles.label}>{f.label}</span>}
        {!compact && recordingDot}
        {!compact && badge !== null && <span className={styles.count}>{badge}</span>}
      </button>
    );
  };

  return (
    <nav className={styles.sidebar} aria-label="Abas" data-compact={compact}>
      <div className={styles.header}>
        <WispAvatar size={36} busy={status.tone === "busy"} imageUrl={persona?.avatar ?? undefined} />
        {!compact && (
          <div className={styles.who}>
            <span className={styles.name}>{persona?.name ?? "Wisp"}</span>
            <span className={styles.status}>
              <span className={`${styles.dot} ${styles[status.tone]}`} aria-hidden />
              {status.label}
              {statusLine && <span className={styles.line}>{statusLine}</span>}
            </span>
          </div>
        )}
        {!compact && (
          <button
            type="button"
            className={styles.window}
            onClick={onToggleWindow}
            title={windowed ? "Voltar ao painel" : "Abrir em janela"}
            aria-label={windowed ? "Voltar ao painel" : "Abrir em janela"}
            aria-pressed={windowed}
          >
            <WindowIcon size={14} />
          </button>
        )}
      </div>
      <div className={styles.list}>{features.filter((f) => f.placement !== "bottom").map(row)}</div>
      <div className={styles.bottom}>{features.filter((f) => f.placement === "bottom").map(row)}</div>
    </nav>
  );
}
