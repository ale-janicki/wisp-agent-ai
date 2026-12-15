import { useEffect, type ReactNode } from "react";
import { RefreshIcon, TrashIcon } from "../../shell/icons";
import type { CalEvent } from "./calendar";
import type { Scope } from "./types";
import styles from "./AgendaTab.module.css";

const SCOPES: { scope: Scope; label: string }[] = [
  { scope: "thisOnly", label: "Só este" },
  { scope: "thisAndFuture", label: "Este e os próximos" },
  { scope: "all", label: "Todos" },
];

export function deletePrompt(event: CalEvent): { title: string; detail: string; notifiesGuests: boolean } {
  const guests = event.attendees.filter((a) => !a.me).length;
  const name = event.title || "Sem título";
  if (guests > 0) {
    return {
      title: `Apagar "${name}"?`,
      detail: `${guests} ${guests === 1 ? "convidado" : "convidados"} receberá um cancelamento. Isso não pode ser desfeito: desfazer recria o evento, mas não reenvia o convite.`,
      notifiesGuests: true,
    };
  }
  return { title: `Apagar "${name}"?`, detail: "Você pode desfazer com Ctrl+Z.", notifiesGuests: false };
}

type DialogProps = {
  icon: ReactNode;
  danger: boolean;
  title: string;
  detail: string;
  detailError?: boolean;
  label: string;
  onCancel: () => void;
  onDefault?: () => void;
  children: ReactNode;
};

/** A fixed-width card over the Agenda: an icon, left-aligned text and the actions. Esc or a click outside cancels. */
function AgendaDialog({ icon, danger, title, detail, detailError, label, onCancel, onDefault, children }: DialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (e.key === "Enter" && onDefault && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        e.stopPropagation();
        onDefault();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel, onDefault]);
  return (
    <div className={styles.scrim} onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div role="dialog" aria-label={label} aria-modal="true" className={styles.dialog}>
        <div className={styles.dialogHead}>
          <span className={`${styles.dialogIcon} ${danger ? styles.dialogDanger : ""}`} aria-hidden>
            {icon}
          </span>
          <div className={styles.dialogText}>
            <h4 className={styles.sheetTitle}>{title}</h4>
            <p className={detailError ? styles.error : styles.secondary}>{detail}</p>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ScopeDialog({ event, isDelete, onChoose, onCancel }: { event: CalEvent; isDelete: boolean; onChoose: (scope: Scope) => void; onCancel: () => void }) {
  return (
    <AgendaDialog
      icon={isDelete ? <TrashIcon size={14} /> : <RefreshIcon size={14} />}
      danger={isDelete}
      label={isDelete ? "Apagar evento recorrente" : "Alterar evento recorrente"}
      title={isDelete ? "Apagar evento recorrente" : "Alterar evento recorrente"}
      detail={`"${event.title || "Sem título"}" se repete. O que ${isDelete ? "apagar" : "alterar"}?`}
      onCancel={onCancel}
    >
      <div className={styles.dialogColumn}>
        {SCOPES.map(({ scope, label }) => (
          <button key={scope} type="button" className={`${styles.pill} ${scope === "thisOnly" ? (isDelete ? styles.danger : styles.accent) : ""}`} onClick={() => onChoose(scope)}>
            {label}
          </button>
        ))}
        <button type="button" className={styles.pill} onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </AgendaDialog>
  );
}

export function DeleteDialog({ event, onConfirm, onCancel }: { event: CalEvent; onConfirm: () => void; onCancel: () => void }) {
  const prompt = deletePrompt(event);
  return (
    <AgendaDialog
      icon={<TrashIcon size={14} />}
      danger
      label="Apagar evento"
      title={prompt.title}
      detail={prompt.detail}
      detailError={prompt.notifiesGuests}
      onCancel={onCancel}
      // Return only deletes what Ctrl+Z can bring back; a cancellation already sent to guests asks for a click.
      onDefault={prompt.notifiesGuests ? undefined : onConfirm}
    >
      <div className={styles.dialogActions}>
        <button type="button" className={styles.pill} onClick={onCancel}>
          Cancelar
        </button>
        <button type="button" className={`${styles.pill} ${styles.danger}`} onClick={onConfirm}>
          Apagar
        </button>
      </div>
    </AgendaDialog>
  );
}
