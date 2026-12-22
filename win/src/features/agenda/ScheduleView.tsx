import { useCallback, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { VideoIcon } from "../../shell/icons";
import { addDays, awaitingReply, clockLabel, eventsOnDay, lastDay, sameDay, sentenceCase, startOfDay, type CalEvent } from "./calendar";
import styles from "./AgendaTab.module.css";

const dayFmt = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" });
const NEAR_END = 120;

const JUMP_FALLBACK_MS = 600;

type Props = {
  /** The day the list is centred on: it scrolls there on arrival and whenever this changes (the Mac's scheduleJump). */
  anchor: Date;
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

/** The "Agenda" mode, as on the Mac: only the days that have something, scrolling without end both ways (earlier days load as you reach the top). */
export function ScheduleView({ anchor, from, to, events, now, selectedId, calendarTitle, colorOf, loading, onSelect, onJoin, onMoreLater, onMoreEarlier }: Props) {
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

  // What is at the top of the view, so days loaded above it do not push it away.
  const mark = useRef<{ key: string; offset: number } | null>(null);
  const remember = () => {
    const el = scroller.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    for (const node of el.querySelectorAll<HTMLElement>("[data-day]")) {
      const box = node.getBoundingClientRect();
      if (box.bottom > top) {
        mark.current = { key: node.dataset.day!, offset: box.top - top };
        return;
      }
    }
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    const kept = mark.current;
    if (!el || !kept) return;
    const node = el.querySelector<HTMLElement>(`[data-day="${kept.key}"]`);
    if (!node) return;
    const shift = node.getBoundingClientRect().top - el.getBoundingClientRect().top - kept.offset;
    if (shift !== 0) el.scrollTop += shift;
  });

  // Arriving, or being sent to another day, scrolls to that day once its events are in; then the days before it are loaded.
  const anchorTime = startOfDay(anchor).getTime();
  const seen = useRef<number | null>(null);
  const waiting = useRef({ armed: false, loaded: false });
  // One request for earlier days at a time: scroll events before the range widens must not ask again.
  const asked = useRef(false);
  const fromTime = from.getTime();
  useEffect(() => {
    asked.current = false;
  }, [fromTime]);
  const askEarlier = useCallback(() => {
    if (asked.current) return;
    asked.current = true;
    latest.current.onMoreEarlier();
  }, []);
  const latest = useRef({ days, anchorTime, onMoreEarlier });
  latest.current = { days, anchorTime, onMoreEarlier };
  if (seen.current !== anchorTime) {
    seen.current = anchorTime;
    waiting.current = { armed: true, loaded: false };
  }
  const jump = useCallback(() => {
    const el = scroller.current;
    const state = latest.current;
    if (!waiting.current.armed || !el) return;
    waiting.current.armed = false;
    const target = state.days.find((d) => d.day.getTime() >= state.anchorTime) ?? state.days.at(-1);
    const node = target ? el.querySelector<HTMLElement>(`[data-day="${target.day.getTime()}"]`) : null;
    if (node) el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top;
    remember();
    askEarlier();
  }, []);
  useEffect(() => {
    if (!waiting.current.armed) return;
    if (loading) {
      waiting.current.loaded = true;
      return;
    }
    if (waiting.current.loaded) return jump();
    const timer = setTimeout(jump, JUMP_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [loading, anchorTime, jump]);

  return (
    <div
      className={styles.schedule}
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        remember();
        if (el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END) onMoreLater();
        if (!waiting.current.armed && !loading && el.scrollTop < NEAR_END) askEarlier();
      }}
      onWheel={(e) => {
        if (e.deltaY < 0 && e.currentTarget.scrollTop <= 0 && !waiting.current.armed && !loading) askEarlier();
      }}
    >
      {loading && days.length === 0 && <div className={styles.skeleton} aria-label="Carregando a agenda" />}
      {days.length === 0 && !loading && <p className={styles.message}>Nada na agenda neste período.</p>}
      {days.map(({ day, list }) => {
        const today = sameDay(day, now);
        return (
          <section key={day.toISOString()} data-day={day.getTime()} aria-label={dayFmt.format(day)}>
            <h3 className={`${styles.scheduleDay} ${today ? styles.scheduleToday : ""}`}>
              {sentenceCase(dayFmt.format(day))}
              {today && <span className={styles.caption}> · hoje</span>}
            </h3>
            {list.length === 0 && <div className={styles.caption}>Nada neste dia</div>}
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
