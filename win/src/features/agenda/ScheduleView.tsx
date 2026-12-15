import { useEffect, useRef, type CSSProperties } from "react";
import { VideoIcon } from "../../shell/icons";
import { addDays, awaitingReply, clockLabel, eventsOnDay, lastDay, sameDay, sentenceCase, startOfDay, type CalEvent } from "./calendar";
import styles from "./AgendaTab.module.css";

const dayFmt = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" });
const NEAR_END = 120;

type Props = {
  from: Date;
  to: Date;
  events: CalEvent[];
  now: Date;
  selectedId: string | null;
  calendarTitle: (e: CalEvent) => string | undefined;
  colorOf: (e: CalEvent) => string;
  loading?: boolean;
  onSelect: (e: CalEvent) => void;
  onJoin: (e: CalEvent) => void;
  onMoreLater: () => void;
  onMoreEarlier: () => void;
};

/** The "Agenda" mode: only the days that have something, from the chosen day on, with more loading as you scroll down. */
export function ScheduleView({ from, to, events, now, selectedId, calendarTitle, colorOf, loading, onSelect, onJoin, onMoreLater, onMoreEarlier }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const days: { day: Date; list: CalEvent[] }[] = [];
  for (let d = startOfDay(from); d < to; d = addDays(d, 1)) {
    const list = eventsOnDay(events, d);
    if (list.length > 0 || sameDay(d, now)) days.push({ day: d, list });
  }
  const showing = useRef(days.length);
  showing.current = days.length;
  // A list that does not fill the panel has no scroll to reach the end: ask for more until it does.
  useEffect(() => {
    const el = scroller.current;
    if (!loading && el && el.scrollHeight > 0 && el.scrollHeight <= el.clientHeight + NEAR_END) onMoreLater();
  }, [loading, days.length]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      className={styles.schedule}
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END) onMoreLater();
      }}
    >
      <button type="button" className={styles.more} onClick={onMoreEarlier}>
        Ver dias anteriores
      </button>
      {loading && days.length === 0 && <div className={styles.skeleton} aria-label="Carregando a agenda" />}
      {days.length === 0 && !loading && <p className={styles.message}>Nada na agenda neste período.</p>}
      {days.map(({ day, list }) => {
        const today = sameDay(day, now);
        return (
          <section key={day.toISOString()} aria-label={dayFmt.format(day)}>
            <h3 className={`${styles.scheduleDay} ${today ? styles.scheduleToday : ""}`}>
              {sentenceCase(dayFmt.format(day))}
              {today && <span className={styles.caption}> · hoje</span>}
            </h3>
            {list.length === 0 && <div className={styles.caption}>Nada para hoje</div>}
            {list.map((e) => (
              <div key={e.id} className={styles.scheduleRow} style={{ "--cal": colorOf(e) } as CSSProperties}>
                <button
                  type="button"
                  className={`${styles.scheduleMain} ${e.declined ? styles.declined : ""} ${awaitingReply(e) ? styles.unanswered : ""} ${e.id === selectedId ? styles.selected : ""}`}
                  onClick={() => onSelect(e)}
                >
                  <span className={styles.bar} aria-hidden />
                  <span className={styles.scheduleTime}>{e.all_day ? "Dia todo" : `${clockLabel(e.start)}–${clockLabel(e.end)}`}</span>
                  <span className={styles.scheduleBody}>
                    <span className={styles.blockTitle}>{e.title || "Sem título"}</span>
                    <span className={styles.caption}>
                      {[calendarTitle(e), e.location, e.all_day && !sameDay(e.start, lastDay(e)) ? `até ${lastDay(e).getDate()}/${lastDay(e).getMonth() + 1}` : null].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </button>
                {e.meeting && (
                  <button type="button" className={`${styles.pill} ${styles.accent}`} onClick={() => onJoin(e)} title={e.meeting.provider} aria-label={`Entrar em ${e.title}`}>
                    <VideoIcon size={12} /> Entrar
                  </button>
                )}
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}
