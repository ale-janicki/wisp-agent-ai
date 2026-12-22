import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { TOTAL_WEEKS, addDays, awaitingReply, blockOf, clampWeek, eventsOnDay, sameDay, weekDate, weekIndex, type CalEvent } from "./calendar";
import styles from "./AgendaTab.module.css";

const SHOWN = 3;
const OVERSCAN = 3;
const SETTLE_MS = 150;
const FLING_MS = 200;
/** The scroller's height while it cannot be measured. */
const FALLBACK_HEIGHT = 500;
const MIN_ROW = 74;
const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat("pt-BR", { weekday: "short" }).format(new Date(2026, 10, 29 + i)));
const shortMonth = new Intl.DateTimeFormat("pt-BR", { month: "short" });

/** The Mac's row height: five rows fill the view, never under 74 px. */
export const rowHeight = (viewHeight: number) => Math.max(MIN_ROW, Math.floor(viewHeight / 5));

/** The month that fills most of the viewport (each day weighs the pixels of its row on screen); the first of that month. */
export function visibleMonth(scrollTop: number, viewHeight: number, rowH: number): Date {
  const weights = new Map<number, number>();
  const bottom = scrollTop + viewHeight;
  for (let i = Math.floor(scrollTop / rowH); i * rowH < bottom; i++) {
    const px = Math.min((i + 1) * rowH, bottom) - Math.max(i * rowH, scrollTop);
    if (px <= 0) continue;
    for (let k = 0; k < 7; k++) {
      const day = addDays(weekDate(i), k);
      const key = day.getFullYear() * 12 + day.getMonth();
      weights.set(key, (weights.get(key) ?? 0) + px / 7);
    }
  }
  let best = -1;
  let most = -1;
  for (const [key, weight] of weights) {
    if (weight > most) {
      best = key;
      most = weight;
    }
  }
  return new Date(Math.floor(best / 12), best % 12, 1);
}

type Props = {
  /** A day of the month in view; the list scrolls there when it changes by navigation (not when it follows the scroll itself). */
  anchor: Date;
  /** Bumps when the view was asked to go to `anchor` again (Hoje), even if the anchor did not change. */
  jump: number;
  events: CalEvent[];
  now: Date;
  selectedId: string | null;
  colorOf: (e: CalEvent) => string;
  loading?: boolean;
  /** The scroll settled: the first visible week, and the anchor for the month mostly in view. */
  onVisible: (top: Date, anchor: Date) => void;
  onSelect: (e: CalEvent) => void;
  onOpenDay: (d: Date) => void;
  onBackground: () => void;
  onCreateAllDay: (d: Date) => void;
};

export function MonthView({ anchor, jump, events, now, selectedId, colorOf, loading, onVisible, onSelect, onOpenDay, onBackground, onCreateAllDay }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [viewHeight, setViewHeight] = useState(FALLBACK_HEIGHT);
  const rowH = rowHeight(viewHeight);
  const [topRow, setTopRow] = useState(() => weekIndex(anchor));
  const anchorTime = anchor.getTime();

  const latest = useRef({ anchor, onVisible, viewHeight, rowH });
  latest.current = { anchor, onVisible, viewHeight, rowH };
  // Where a programmatic scroll left the list: staying there is not the user moving it, so it does not re-report.
  const placedAt = useRef<number | null>(null);
  // The anchor the scroll itself reported: the list is already where that anchor says, so it must not scroll again.
  const reported = useRef<number | null>(null);
  const lastJump = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setViewHeight(el.clientHeight || FALLBACK_HEIGHT);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const lastBlock = useRef<number | null>(null);
  const lastFlush = useRef(0);

  /** Tells the parent which week is on top and which month fills the view (the title), and what to load around it. */
  const settle = () => {
    const el = scroller.current;
    if (!el) return;
    const { anchor: current, onVisible: report, viewHeight: height, rowH: h } = latest.current;
    const month = visibleMonth(el.scrollTop, height, h);
    const next = month.getFullYear() === current.getFullYear() && month.getMonth() === current.getMonth() ? current : month;
    const row = clampWeek(Math.floor(el.scrollTop / h));
    reported.current = next.getTime();
    lastBlock.current = blockOf(row);
    lastFlush.current = Date.now();
    report(weekDate(row), next);
  };

  /** Puts a week on top and reports what is in view from there, so the title matches the rows even when the anchor is mid-month. */
  const goTo = (target: number) => {
    const el = scroller.current;
    if (!el) return;
    const row = clampWeek(target);
    el.scrollTop = row * latest.current.rowH;
    placedAt.current = el.scrollTop;
    setTopRow(row);
    settle();
  };

  useLayoutEffect(() => {
    const jumped = lastJump.current !== jump;
    lastJump.current = jump;
    if (!jumped && reported.current === anchorTime) return;
    reported.current = null;
    goTo(weekIndex(latest.current.anchor));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorTime, jump]);

  // A resize changes the row height: keep the same top row.
  const topRowRef = useRef(topRow);
  topRowRef.current = topRow;
  useLayoutEffect(() => {
    goTo(topRowRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowH]);

  useLayoutEffect(() => () => clearTimeout(timer.current), []);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const row = clampWeek(Math.floor(el.scrollTop / rowH));
    setTopRow(row);
    if (placedAt.current !== null && Math.abs(el.scrollTop - placedAt.current) < 1) return;
    placedAt.current = null;
    // A long fling must not outrun the data: a new block is reported while scrolling, at most every FLING_MS.
    if (blockOf(row) !== lastBlock.current && Date.now() - lastFlush.current >= FLING_MS) settle();
    clearTimeout(timer.current);
    timer.current = setTimeout(settle, SETTLE_MS);
  };

  const first = Math.max(0, topRow - OVERSCAN);
  const last = Math.min(TOTAL_WEEKS - 1, topRow + Math.ceil(viewHeight / rowH) + OVERSCAN);
  const rows: number[] = [];
  for (let i = first; i <= last; i++) rows.push(i);

  return (
    <div className={styles.month}>
      <div className={styles.monthHead}>
        {weekdays.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div className={styles.monthBody}>
        {loading && events.length === 0 && <div className={styles.skeleton} aria-label="Carregando a agenda" />}
        <div className={styles.monthScroll} ref={scroller} onScroll={onScroll} data-testid="month-scroll">
          <div className={styles.monthSpace} style={{ height: TOTAL_WEEKS * rowH }}>
            {rows.map((index) => {
              const week = Array.from({ length: 7 }, (_, k) => addDays(weekDate(index), k));
              return (
                <div key={index} className={styles.monthWeek} data-week={index} style={{ top: index * rowH, height: rowH }}>
                  {week.map((day) => {
                    const list = eventsOnDay(events, day);
                    const today = sameDay(day, now);
                    return (
                      <div
                        key={day.toISOString()}
                        data-testid="month-day"
                        className={`${styles.monthDay} ${day.getMonth() % 2 === 1 ? styles.shaded : ""}`}
                        onClick={(e) => e.target === e.currentTarget && onBackground()}
                        onDoubleClick={(e) => e.target === e.currentTarget && onCreateAllDay(day)}
                      >
                        <button type="button" className={`${styles.monthNumber} ${today ? styles.today : ""}`} onClick={() => onOpenDay(day)}>
                          {day.getDate() === 1 ? `1 ${shortMonth.format(day).replace(".", "")}` : day.getDate()}
                        </button>
                        {list.slice(0, SHOWN).map((e) => (
                          <button
                            key={e.id}
                            type="button"
                            style={{ "--cal": colorOf(e) } as CSSProperties}
                            className={`${styles.chip} ${styles.colored} ${e.declined ? styles.declined : ""} ${awaitingReply(e) ? styles.unanswered : ""} ${e.id === selectedId ? styles.selected : ""}`}
                            onClick={() => onSelect(e)}
                            title={e.title}
                          >
                            {e.title || "Sem título"}
                          </button>
                        ))}
                        {list.length > SHOWN && (
                          <button type="button" className={styles.more} onClick={() => onOpenDay(day)}>{`+${list.length - SHOWN} mais`}</button>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
