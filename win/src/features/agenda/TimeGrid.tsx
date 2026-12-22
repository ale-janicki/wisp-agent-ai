import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type WheelEvent as ReactWheelEvent } from "react";
import { CloseIcon, VideoIcon } from "../../shell/icons";
import { addDays, awaitingReply, clockLabel, eventsOnDay, isWritable, place, sameDay, segmentOn, startOfDay, type CalEvent } from "./calendar";
import { createRange, dateAt, dayDelta, move, resizeEnd, resizeStart, type Span } from "./gridMath";
import type { Interval } from "./availability";
import type { Draft } from "./form";
import { city, columnLabel } from "./zones";
import styles from "./AgendaTab.module.css";

export const HOUR_HEIGHT = 48;
const ALL_DAY_SHOWN = 2;
const DRAG_THRESHOLD = 4;
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const longDay = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" });
const shortWeekday = new Intl.DateTimeFormat("pt-BR", { weekday: "short" });

type Drag =
  | { kind: "create"; index: number; top: number; originY: number; y: number }
  | { kind: "move"; event: CalEvent; originX: number; originY: number; x: number; y: number }
  | { kind: "resize"; event: CalEvent; edge: "top" | "bottom"; originY: number; y: number }
  | { kind: "chip"; event: CalEvent; originX: number; x: number };

export type Availability = { on: boolean; slots: Interval[]; onAdd: (start: Date, end: Date) => void; onRemove: (slot: Interval) => void };

type Props = {
  days: Date[];
  events: CalEvent[];
  now: Date;
  selectedId: string | null;
  colorOf: (e: CalEvent) => string;
  loading?: boolean;
  primaryZone: string;
  zones: string[];
  draft: Draft | null;
  availability: Availability;
  onSelect: (event: CalEvent) => void;
  onOpenDay: (day: Date) => void;
  onBackground: () => void;
  onCreate: (start: Date, end: Date) => void;
  onMove: (event: CalEvent, deltaMinutes: number, deltaDays: number) => void;
  onResize: (event: CalEvent, edge: "top" | "bottom", deltaMinutes: number) => void;
  onMoveAllDay: (event: CalEvent, deltaDays: number) => void;
  /** The grid was scrolled sideways by this many whole days (negative = earlier), as the Mac's continuous horizontal scroll. */
  onShift?: (days: number) => void;
};

const WHEEL_IDLE_MS = 250;
const FALLBACK_COLUMN = 120;

/** Sideways wheel/trackpad (or Shift+wheel) distance becomes whole days, one per column's width scrolled, snapping to the column. */
export function wheelDays(carry: number, deltaX: number, deltaY: number, shift: boolean, column: number): { days: number; carry: number } | null {
  const delta = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : shift ? deltaY : 0;
  if (delta === 0) return null;
  const width = column > 0 ? column : FALLBACK_COLUMN;
  const total = carry + delta;
  const days = Math.trunc(total / width);
  return { days, carry: total - days * width };
}

const tint = (color: string): CSSProperties => ({ "--cal": color }) as CSSProperties;
const asEvent = (start: Date, end: Date): CalEvent => ({ id: "", title: "", start, end, all_day: false }) as CalEvent;

export function TimeGrid(p: Props) {
  const { days, events, now, selectedId, colorOf, zones, primaryZone, availability } = p;
  const scroller = useRef<HTMLDivElement>(null);
  const firstColumn = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  const latest = useRef(p);
  latest.current = p;
  const carry = useRef(0);
  const carryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(carryTimer.current), []);

  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    const step = wheelDays(carry.current, e.deltaX, e.deltaY, e.shiftKey, columnWidth());
    if (!step) return;
    carry.current = step.carry;
    clearTimeout(carryTimer.current);
    carryTimer.current = setTimeout(() => (carry.current = 0), WHEEL_IDLE_MS);
    if (step.days !== 0) p.onShift?.(step.days);
  };

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = Math.max(0, now.getHours() - 2) * HOUR_HEIGHT;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = (d: Drag) => {
    dragRef.current = d;
    setDrag(d);
  };
  const active = drag !== null;
  useEffect(() => {
    if (!active) return;
    const onMouseMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const next = { ...d, ...("y" in d ? { y: e.clientY } : {}), ...("x" in d ? { x: e.clientX } : {}) } as Drag;
      dragRef.current = next;
      setDrag(next);
    };
    const onMouseUp = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (d) finish(d);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  const columnWidth = () => firstColumn.current?.getBoundingClientRect().width ?? 0;
  const dragged = () => {
    justDragged.current = true;
    setTimeout(() => (justDragged.current = false), 0);
  };

  function finish(d: Drag) {
    const q = latest.current;
    if (d.kind === "create") {
      if (Math.abs(d.y - d.originY) < DRAG_THRESHOLD) return q.onBackground();
      const range = createRange(d.originY - d.top, d.y - d.top, HOUR_HEIGHT);
      const day = q.days[d.index]!;
      const start = dateAt(day, range.start);
      const end = dateAt(day, range.end);
      return q.availability.on ? q.availability.onAdd(start, end) : q.onCreate(start, end);
    }
    if (d.kind === "move") {
      const dx = d.x - d.originX;
      const dy = d.y - d.originY;
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      dragged();
      return q.onMove(d.event, (dy / HOUR_HEIGHT) * 60, dayDelta(dx, columnWidth()));
    }
    if (d.kind === "resize") {
      const dy = d.y - d.originY;
      if (Math.abs(dy) < DRAG_THRESHOLD) return;
      dragged();
      return q.onResize(d.event, d.edge, (dy / HOUR_HEIGHT) * 60);
    }
    const dx = d.x - d.originX;
    if (Math.abs(dx) < DRAG_THRESHOLD) return;
    dragged();
    q.onMoveAllDay(d.event, dayDelta(dx, columnWidth()));
  }

  const onColumnDown = (e: ReactMouseEvent<HTMLDivElement>, index: number) => {
    if (e.button !== 0 || e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.empty) return;
    const top = e.currentTarget.getBoundingClientRect().top;
    begin({ kind: "create", index, top, originY: e.clientY, y: e.clientY });
  };
  const onColumnDouble = (e: ReactMouseEvent<HTMLDivElement>, day: Date) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.empty) return;
    const range = createRange(e.clientY - e.currentTarget.getBoundingClientRect().top, e.clientY - e.currentTarget.getBoundingClientRect().top, HOUR_HEIGHT);
    const start = dateAt(day, range.start);
    const end = dateAt(day, range.end);
    if (availability.on) availability.onAdd(start, end);
    else p.onCreate(start, end);
  };
  const choose = (e: CalEvent) => {
    if (justDragged.current) return;
    p.onSelect(e);
  };

  const preview: { event: CalEvent; span: Span } | null = (() => {
    if (!drag) return null;
    if (drag.kind === "move") {
      const span = move({ start: drag.event.start, end: drag.event.end }, ((drag.y - drag.originY) / HOUR_HEIGHT) * 60, dayDelta(drag.x - drag.originX, columnWidth()));
      return Math.abs(drag.x - drag.originX) < DRAG_THRESHOLD && Math.abs(drag.y - drag.originY) < DRAG_THRESHOLD ? null : { event: drag.event, span };
    }
    if (drag.kind === "resize") {
      const base = { start: drag.event.start, end: drag.event.end };
      const dMin = ((drag.y - drag.originY) / HOUR_HEIGHT) * 60;
      return { event: drag.event, span: drag.edge === "top" ? resizeStart(base, dMin) : resizeEnd(base, dMin) };
    }
    return null;
  })();
  const gutterWidth = 46 + 44 * zones.length;
  const gutterStyle = { width: gutterWidth } as CSSProperties;

  return (
    <div className={styles.grid} onWheel={onWheel}>
      <div className={styles.gridHead}>
        <div className={styles.gutter} style={gutterStyle}>
          {zones.length > 0 && (
            <div className={styles.zoneHeads}>
              <span title={primaryZone}>{city(primaryZone).slice(0, 5)}</span>
              {zones.map((z) => (
                <span key={z} title={z}>
                  {city(z).slice(0, 5)}
                </span>
              ))}
            </div>
          )}
        </div>
        {days.map((day) => {
          const today = sameDay(day, now);
          const allDay = eventsOnDay(events, day).filter((e) => e.all_day);
          return (
            <div key={day.toISOString()} className={styles.dayHead} role="columnheader" aria-label={longDay.format(day)}>
              <button type="button" className={styles.dayTitle} onClick={() => p.onOpenDay(day)}>
                <span className={styles.weekday}>{shortWeekday.format(day)}</span>
                <span className={`${styles.dayNumber} ${today ? styles.today : ""}`}>{day.getDate()}</span>
              </button>
              <div className={styles.allDay}>
                {allDay.slice(0, ALL_DAY_SHOWN).map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    style={tint(colorOf(e))}
                    className={`${styles.chip} ${styles.colored} ${e.declined ? styles.declined : ""} ${awaitingReply(e) ? styles.unanswered : ""} ${e.id === selectedId ? styles.selected : ""}`}
                    onMouseDown={(ev) => ev.button === 0 && isWritable(e) && begin({ kind: "chip", event: e, originX: ev.clientX, x: ev.clientX })}
                    onClick={() => choose(e)}
                    title={e.title}
                  >
                    {e.title || "Sem título"}
                  </button>
                ))}
                {allDay.length > ALL_DAY_SHOWN && (
                  <button type="button" className={styles.more} onClick={() => p.onOpenDay(day)}>{`+${allDay.length - ALL_DAY_SHOWN} mais`}</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className={styles.gridBody} ref={scroller}>
        {p.loading && <div className={styles.skeleton} aria-label="Carregando a agenda" />}
        <div className={styles.gridInner} style={{ height: 24 * HOUR_HEIGHT }}>
          <div className={styles.gutterCols} style={gutterStyle}>
            {[primaryZone, ...zones].map((zone, zi) => (
              <div key={zone} className={styles.zoneCol}>
                {HOURS.map((h) => (
                  <div key={h} className={styles.hourLabel} style={{ height: HOUR_HEIGHT }}>
                    {h === 0 ? "" : zi === 0 ? `${String(h).padStart(2, "0")}:00` : columnLabel(dateAt(days[0]!, h * 60), primaryZone, zone)}
                  </div>
                ))}
              </div>
            ))}
          </div>
          {days.map((day, index) => {
            const timed = eventsOnDay(events, day).filter((e) => !e.all_day);
            const byId = new Map(timed.map((e) => [e.id, e]));
            const placements = place(timed.map((e) => segmentOn(e, day)).filter((s) => s !== null));
            const minutes = now.getHours() * 60 + now.getMinutes();
            const ghost = preview ? segmentOn(asEvent(preview.span.start, preview.span.end), day) : null;
            const drawing = drag?.kind === "create" && drag.index === index && Math.abs(drag.y - drag.originY) >= DRAG_THRESHOLD ? createRange(drag.originY - drag.top, drag.y - drag.top, HOUR_HEIGHT) : null;
            const sketch = p.draft && !p.draft.allDay ? segmentOn(asEvent(p.draft.start, p.draft.end), day) : null;
            return (
              <div
                key={day.toISOString()}
                ref={index === 0 ? firstColumn : undefined}
                className={styles.column}
                data-day={startOfDay(day).getTime()}
                data-testid="day-column"
                onMouseDown={(e) => onColumnDown(e, index)}
                onDoubleClick={(e) => onColumnDouble(e, day)}
              >
                {HOURS.map((h) => (
                  <div key={h} data-empty="1" className={styles.hourLine} style={{ top: h * HOUR_HEIGHT }} />
                ))}
                {sameDay(day, now) && <div className={styles.nowLine} style={{ top: (minutes / 60) * HOUR_HEIGHT }} aria-hidden />}
                {availability.slots.map((slot) => {
                  const s = segmentOn(asEvent(new Date(slot.start), new Date(slot.end)), day);
                  return s ? (
                    <div key={`${slot.start}`} className={styles.slot} style={{ top: (s.startMinute / 60) * HOUR_HEIGHT, height: ((s.endMinute - s.startMinute) / 60) * HOUR_HEIGHT }}>
                      <button type="button" className={styles.slotRemove} aria-label="Remover horário" onMouseDown={(e) => e.stopPropagation()} onClick={() => availability.onRemove(slot)}>
                        <CloseIcon size={10} />
                      </button>
                    </div>
                  ) : null;
                })}
                {placements.map((pl) => {
                  const e = byId.get(pl.id)!;
                  const moving = preview?.event.id === e.id;
                  return (
                    <button
                      key={e.id}
                      type="button"
                      style={{
                        ...tint(colorOf(e)),
                        top: (pl.startMinute / 60) * HOUR_HEIGHT,
                        height: Math.max(14, ((pl.endMinute - pl.startMinute) / 60) * HOUR_HEIGHT - 1),
                        left: `${(pl.column / pl.columns) * 100}%`,
                        width: `calc(${(pl.span / pl.columns) * 100}% - 2px)`,
                      }}
                      className={`${styles.block} ${styles.colored} ${e.declined ? styles.declined : ""} ${awaitingReply(e) ? styles.unanswered : ""} ${e.id === selectedId ? styles.selected : ""} ${moving ? styles.ghosted : ""}`}
                      onMouseDown={(ev) => ev.button === 0 && isWritable(e) && begin({ kind: "move", event: e, originX: ev.clientX, originY: ev.clientY, x: ev.clientX, y: ev.clientY })}
                      onClick={() => choose(e)}
                      title={`${e.title}\n${clockLabel(e.start)}–${clockLabel(e.end)}`}
                    >
                      {isWritable(e) && (
                        <span
                          className={`${styles.handle} ${styles.handleTop}`}
                          data-testid="resize-top"
                          onMouseDown={(ev) => {
                            ev.stopPropagation();
                            begin({ kind: "resize", event: e, edge: "top", originY: ev.clientY, y: ev.clientY });
                          }}
                        />
                      )}
                      <span className={styles.blockTitle}>{e.title || "Sem título"}</span>
                      <span className={styles.blockTime}>
                        {clockLabel(e.start)}
                        {e.meeting && <VideoIcon size={11} />}
                      </span>
                      {isWritable(e) && (
                        <span
                          className={`${styles.handle} ${styles.handleBottom}`}
                          data-testid="resize-bottom"
                          onMouseDown={(ev) => {
                            ev.stopPropagation();
                            begin({ kind: "resize", event: e, edge: "bottom", originY: ev.clientY, y: ev.clientY });
                          }}
                        />
                      )}
                    </button>
                  );
                })}
                {ghost && preview && (
                  <div
                    className={`${styles.block} ${styles.colored} ${styles.preview}`}
                    style={{ ...tint(colorOf(preview.event)), top: (ghost.startMinute / 60) * HOUR_HEIGHT, height: Math.max(14, ((ghost.endMinute - ghost.startMinute) / 60) * HOUR_HEIGHT - 1), left: 0, right: 2 }}
                    aria-hidden
                  >
                    <span className={styles.blockTitle}>{preview.event.title || "Sem título"}</span>
                    <span className={styles.blockTime}>{`${clockLabel(preview.span.start)}–${clockLabel(preview.span.end)}`}</span>
                  </div>
                )}
                {drawing && <div className={`${styles.block} ${styles.colored} ${styles.preview}`} style={{ top: (drawing.start / 60) * HOUR_HEIGHT, height: ((drawing.end - drawing.start) / 60) * HOUR_HEIGHT, left: 0, right: 2 }} aria-hidden />}
                {sketch && <div className={`${styles.block} ${styles.colored} ${styles.preview}`} style={{ top: (sketch.startMinute / 60) * HOUR_HEIGHT, height: ((sketch.endMinute - sketch.startMinute) / 60) * HOUR_HEIGHT, left: 0, right: 2 }} aria-hidden />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export const weekDays = (start: Date) => Array.from({ length: 7 }, (_, i) => addDays(start, i));
