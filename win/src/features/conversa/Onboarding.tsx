import type { Readiness } from "../../api/types";
import styles from "./Onboarding.module.css";

type Props = { readiness: Readiness; onSettings: () => void; onRecheck: () => void };

/** The tab as the Mac shows it when the chosen engine cannot run: what is missing, and the two ways out. */
export function Onboarding({ readiness, onSettings, onRecheck }: Props) {
  return (
    <div className={styles.onboarding} role="region" aria-label="Configuração do chat">
      <h2 className={styles.title}>{readiness.title}</h2>
      <p className={styles.detail}>{readiness.detail}</p>
      <div className={styles.actions}>
        {readiness.action === "settings" && (
          <button type="button" className={styles.primary} onClick={onSettings}>
            Abrir Ajustes &gt; Modelo
          </button>
        )}
        <button type="button" className={styles.secondary} onClick={onRecheck}>
          {readiness.state === "profileInvalid" ? "Recarregar perfil" : "Verificar de novo"}
        </button>
      </div>
    </div>
  );
}

type NoteProps = { readiness: Readiness; onSettings: () => void; onRecheck: () => void };

/** The Mac's PendingSetupNote: in a chat that cannot be continued, a band under the transcript says why and offers the way out. */
export function PendingSetupNote({ readiness, onSettings, onRecheck }: NoteProps) {
  if (!readiness.blocks || !readiness.detail) return null;
  return (
    <div className={styles.note} role="status" aria-label="Configuração pendente">
      <span className={styles.noteText}>{readiness.detail}</span>
      {readiness.action === "settings" ? (
        <button type="button" className={styles.noteButton} onClick={onSettings}>
          Abrir Ajustes &gt; Modelo
        </button>
      ) : (
        <button type="button" className={styles.noteButton} onClick={onRecheck}>
          Tentar de novo
        </button>
      )}
    </div>
  );
}
