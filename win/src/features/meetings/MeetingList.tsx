import { GearIcon } from "../../shell/icons";
import type { JobInfo, Row, Tone } from "./types";
import { badgeLabel } from "./view";
import styles from "./Meetings.module.css";

const TONES: Record<Tone, string> = {
  recording: styles.toneRecording ?? "",
  working: styles.toneWorking ?? "",
  ready: styles.toneReady ?? "",
  failed: styles.toneFailed ?? "",
};

type Props = {
  rows: Row[] | null;
  selected: string | null;
  recordingId: string | null;
  /** A recording is running or being saved: the "Gravando agora" line is offered. */
  live: boolean;
  processing: Record<string, JobInfo>;
  onSelect: (id: string) => void;
  onLive: () => void;
  onSettings: () => void;
  settingsOpen: boolean;
};

export function MeetingList({ rows, selected, recordingId, live, processing, onSelect, onLive, onSettings, settingsOpen }: Props) {
  return (
    <div className={styles.list}>
      <div className={styles.listHead}>
        <span className={styles.heading}>Reuniões</span>
        {rows !== null && rows.length > 0 && (
          <span className={styles.count} aria-label={`${rows.length} reuniões`}>
            {rows.length}
          </span>
        )}
        <button
          type="button"
          className={`${styles.gear} ${settingsOpen ? styles.gearOn : ""}`}
          onClick={onSettings}
          title="Ajustes das reuniões"
          aria-label="Ajustes das reuniões"
          aria-pressed={settingsOpen}
        >
          <GearIcon size={14} />
        </button>
      </div>
      {live && (
        <button type="button" className={`${styles.liveRow} ${selected === null ? styles.current : ""}`} onClick={onLive}>
          <span className={styles.liveDot} aria-hidden />
          Gravando agora
        </button>
      )}
      <div className={styles.rows} role="list">
        {rows === null && (
          <div aria-label="Carregando reuniões" className={styles.skeletons}>
            {[0, 1, 2].map((n) => (
              <div key={n} className={styles.skeleton} />
            ))}
          </div>
        )}
        {rows?.length === 0 && <div className={styles.empty}>Nenhuma reunião ainda.</div>}
        {rows?.map((row) => (
          <button
            type="button"
            role="listitem"
            key={row.id}
            className={`${styles.row} ${row.id === selected ? styles.current : ""}`}
            onClick={() => onSelect(row.id)}
          >
            <span className={styles.rowTitle}>{row.title}</span>
            <span className={styles.rowMeta}>
              {row.date_text} · {row.duration_text}
            </span>
            <span className={`${styles.badge} ${TONES[row.badge.tone]}`} data-live={row.id === recordingId}>
              {badgeLabel(row, processing[row.id])}
            </span>
            {row.detail && <span className={styles.rowDetail}>{row.detail}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
