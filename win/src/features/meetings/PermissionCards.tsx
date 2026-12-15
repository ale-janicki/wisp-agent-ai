import type { PermissionCard } from "./types";
import styles from "./Meetings.module.css";

type Props = { cards: PermissionCard[]; onOpen: (action: PermissionCard["action"]) => void };

/** What keeps the recording from hearing: a blocked microphone (warning) or a computer that has been silent (neutral). */
export function PermissionCards({ cards, onOpen }: Props) {
  return (
    <>
      {cards.map((card) => (
        <section key={card.id} className={`${styles.permission} ${card.neutral ? styles.permissionNeutral : ""}`} aria-label={card.title}>
          <div className={styles.permissionText}>
            <h3 className={styles.cardTitle}>{card.title}</h3>
            <p className={styles.hint}>{card.message}</p>
          </div>
          <button type="button" className={card.neutral ? styles.ghost : styles.primary} onClick={() => onOpen(card.action)}>
            {card.button}
          </button>
        </section>
      ))}
    </>
  );
}
