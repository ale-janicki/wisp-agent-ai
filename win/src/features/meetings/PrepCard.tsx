import { useEffect, useState } from "react";
import type { EventBody, TodayEvent } from "./eventLink";
import type { CheckItem } from "./types";
import styles from "./Meetings.module.css";

type Props = {
  prep: CheckItem[];
  /** Today's timed events from the agenda, to prepare for one of them. */
  events: TodayEvent[];
  busy: boolean;
  message: string | null;
  onLoadEvents: () => void;
  onPrepare: (title: string, description: string, event: EventBody | null) => Promise<void> | void;
  onCancel: () => void;
  onCheck: (id: string, done: boolean) => void;
};

export function PrepCard({ prep, events, busy, message, onLoadEvents, onPrepare, onCancel, onCheck }: Props) {
  const [open, setOpen] = useState(true);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [eventId, setEventId] = useState("");
  const event = events.find((e) => e.id === eventId) ?? null;
  const ready = event !== null || (title + description).trim().length > 0;

  useEffect(() => {
    onLoadEvents();
    // Only when the card first shows; the refresh button asks again.
  }, []);

  useEffect(() => {
    if (eventId && !events.some((e) => e.id === eventId)) setEventId("");
  }, [events, eventId]);

  return (
    <section className={styles.card} aria-label="Preparar a reunião">
      <button type="button" className={styles.cardToggle} aria-expanded={open} onClick={() => setOpen(!open)}>
        <h3 className={styles.cardTitle}>Preparar a próxima reunião</h3>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <>
          {events.length === 0 ? (
            <div className={styles.actions}>
              <span className={styles.hint}>Nenhum evento na agenda hoje</span>
              <button type="button" className={styles.link} onClick={onLoadEvents} title="Atualizar eventos" aria-label="Atualizar eventos">
                ↻
              </button>
            </div>
          ) : (
            <div className={styles.actions}>
              <select className={styles.select} aria-label="Evento da agenda" value={eventId} onChange={(e) => setEventId(e.target.value)}>
                <option value="">Sem evento</option>
                {events.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.time} {e.title}
                  </option>
                ))}
              </select>
              <button type="button" className={styles.link} onClick={onLoadEvents} title="Atualizar eventos" aria-label="Atualizar eventos">
                ↻
              </button>
            </div>
          )}
          <input className={styles.input} placeholder="Assunto" aria-label="Assunto" value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea
            className={styles.input}
            placeholder="Pauta, participantes, o que quer decidir"
            aria-label="Descrição"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <p className={styles.hint}>
            {event
              ? "O título, as notas e os participantes do evento, o assunto e a descrição vão para o motor de IA ativo."
              : "O assunto e a descrição vão para o motor de IA ativo."}
          </p>
          <div className={styles.actions}>
            {busy ? (
              <>
                <span className={styles.hint} role="status">
                  Preparando…
                </span>
                <button type="button" className={styles.ghost} onClick={onCancel}>
                  Cancelar
                </button>
              </>
            ) : (
              <button type="button" className={styles.ghost} disabled={!ready} onClick={() => void onPrepare(title, description, event?.body ?? null)}>
                {prep.length > 0 ? "Gerar de novo" : "Preparar"}
              </button>
            )}
          </div>
        </>
      )}
      {message && <p className={styles.hint}>{message}</p>}
      {prep.length > 0 && (
        <>
          <h4 className={styles.sideTitle}>Checklist (aparece durante a gravação e vai para a nota)</h4>
          <ul className={styles.checks} aria-label="Checklist preparado">
            {prep.map((item) => (
              <li key={item.id}>
                <label className={styles.toggle}>
                  <input type="checkbox" checked={item.done} onChange={(e) => onCheck(item.id, e.target.checked)} />
                  <span className={item.done ? styles.done : undefined}>{item.text}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
