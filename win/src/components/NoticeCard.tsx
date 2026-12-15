import { useState, type ComponentType } from "react";
import type { Choice } from "../features/agenda/types";
import { AlertIcon, BellIcon, CalendarIcon, CloseIcon, SparkleIcon, VideoIcon, type IconProps } from "../shell/icons";
import type { Notice, NoticeKind } from "../notices";
import { WispAvatar } from "./WispAvatar";
import styles from "./NoticeCard.module.css";

/** The card's size, in the Mac's NotchGeometry.noticeSize. */
export const NOTICE_SIZE = { width: 420, height: 76 };

const CHOICES: { choice: Choice; label: string }[] = [
  { choice: "accepted", label: "Sim" },
  { choice: "tentative", label: "Talvez" },
  { choice: "declined", label: "Não" },
];

const SYMBOL: Record<Exclude<NoticeKind, "reply" | "telegram">, ComponentType<IconProps>> = {
  reminder: BellIcon,
  update: SparkleIcon,
  approval: AlertIcon,
  meeting: VideoIcon,
  invite: CalendarIcon,
};

type Props = {
  notice: Notice;
  /** Notices waiting behind this one. */
  badge: number;
  avatarUrl: string | null;
  onOpen: () => void;
  onDismiss: () => void;
  onHover: (on: boolean) => void;
  /** Entrar, on the near-start meeting notice. */
  onJoin: (url: string) => void;
  /** Sim / Talvez / Não on an invite; rejects with the reason. */
  onRespond: (eventId: string, choice: Choice) => Promise<void>;
};

const clock = (time: number) => new Date(time).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

function Icon({ notice, avatarUrl }: { notice: Notice; avatarUrl: string | null }) {
  if (notice.kind === "reply" || notice.kind === "telegram") return <WispAvatar size={32} animates={false} imageUrl={avatarUrl ?? undefined} />;
  const Symbol = SYMBOL[notice.kind];
  const tint = notice.kind === "reminder" ? (notice.tone === "alert" ? "error" : "busy") : notice.kind === "approval" ? "busy" : notice.kind === "meeting" && notice.tone === "warning" ? "busy" : "accent";
  return (
    <span className={`${styles.symbol} ${styles[tint]}`} aria-hidden>
      <Symbol size={16} />
    </span>
  );
}

export function NoticeCard({ notice, badge, avatarUrl, onOpen, onDismiss, onHover, onJoin, onRespond }: Props) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const eventId = notice.target.type === "event" ? notice.target.id : null;
  const joinable = notice.kind === "meeting" && notice.tone === "warning" && notice.joinUrl;
  const answerable = notice.kind === "invite" && notice.canRespond && eventId !== null && !notice.sourceId.startsWith("invites:more");
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

  const answer = async (choice: Choice) => {
    if (!eventId) return;
    setBusy(true);
    setProblem(null);
    try {
      await onRespond(eventId, choice);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Não consegui responder ao convite.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={styles.card}
      role="group"
      aria-label={`Aviso: ${notice.title}`}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      onClick={onOpen}
    >
      <Icon notice={notice} avatarUrl={avatarUrl} />
      <div className={styles.text}>
        <div className={styles.head}>
          <span className={styles.title}>{notice.title}</span>
          {badge > 0 && (
            <span className={styles.badge} title={badge === 1 ? "mais 1 aviso na fila" : `mais ${badge} avisos na fila`}>
              {`+${badge}`}
            </span>
          )}
          <span className={styles.time}>{clock(notice.time)}</span>
        </div>
        <p className={`${styles.preview} ${problem ? styles.problem : ""}`}>{problem ?? notice.preview}</p>
      </div>
      {joinable && (
        <button type="button" className={styles.action} onClick={(e) => (stop(e), onJoin(notice.joinUrl!))}>
          Entrar
        </button>
      )}
      {answerable && (
        <div className={styles.choices} onClick={stop}>
          {CHOICES.map(({ choice, label }) => (
            <button key={choice} type="button" disabled={busy} onClick={() => void answer(choice)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {notice.kind === "invite" && !answerable && eventId && (
        <button type="button" className={styles.ghost} onClick={(e) => (stop(e), onOpen())}>
          Responder
        </button>
      )}
      <button type="button" className={styles.close} aria-label="Dispensar" title="Dispensar" onClick={(e) => (stop(e), onDismiss())}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}
