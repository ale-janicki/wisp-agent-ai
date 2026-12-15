/** Snapping and spans for dragging in the time grid (the Mac's GridMath). Everything is in the PC's own time zone. */

export type Span = { start: Date; end: Date };

export const SNAP_MINUTES = 15;
export const MINIMUM_MINUTES = 15;
export const DEFAULT_CREATE_MINUTES = 60;
export const MINUTES_PER_DAY = 1440;

export const snap = (minutes: number, step = SNAP_MINUTES): number => Math.round(minutes / step) * step;
const snapDown = (minutes: number): number => Math.floor(minutes / SNAP_MINUTES) * SNAP_MINUTES;

export const minutesAtY = (y: number, hourHeight: number): number => Math.min(Math.max((y / hourHeight) * 60, 0), MINUTES_PER_DAY);

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const minuteOfDay = (d: Date): number => d.getHours() * 60 + d.getMinutes();

/** The instant `minute` minutes after midnight of `day` (more than a day rolls over, like a drag past midnight). */
export function dateAt(day: Date, minute: number): Date {
  const days = Math.floor(minute / MINUTES_PER_DAY);
  const rest = minute - days * MINUTES_PER_DAY;
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, Math.floor(rest / 60), rest % 60);
}

const dayNumber = (d: Date) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
const elapsedMinutes = (origin: Date, d: Date) => (dayNumber(d) - dayNumber(origin)) * MINUTES_PER_DAY + minuteOfDay(d);

/** A drag from `startY` to `endY` in a day column. A click (almost no drag) is a one-hour event at the snapped-down start. */
export function createRange(startY: number, endY: number, hourHeight: number): { start: number; end: number } {
  const a = minutesAtY(Math.min(startY, endY), hourHeight);
  const b = minutesAtY(Math.max(startY, endY), hourHeight);
  let start = Math.min(snapDown(a), MINUTES_PER_DAY - MINIMUM_MINUTES);
  let end = snap(b);
  if (Math.abs(endY - startY) < 4) {
    start = Math.min(snapDown(a), MINUTES_PER_DAY - DEFAULT_CREATE_MINUTES);
    end = start + DEFAULT_CREATE_MINUTES;
  } else if (end - start < MINIMUM_MINUTES) {
    end = start + MINIMUM_MINUTES;
  }
  return { start, end: Math.min(end, MINUTES_PER_DAY) };
}

export function move(span: Span, deltaMinutes: number, deltaDays: number): Span {
  const duration = span.end.getTime() - span.start.getTime();
  let minute = snap(minuteOfDay(span.start) + deltaMinutes);
  const durationMinutes = Math.round(duration / 60_000);
  if (durationMinutes < MINUTES_PER_DAY) minute = Math.min(Math.max(minute, 0), MINUTES_PER_DAY - durationMinutes);
  const day = new Date(span.start.getFullYear(), span.start.getMonth(), span.start.getDate() + deltaDays);
  const start = dateAt(day, minute);
  return { start, end: new Date(start.getTime() + duration) };
}

export function resizeEnd(span: Span, deltaMinutes: number): Span {
  const end = elapsedMinutes(span.start, span.end);
  const snapped = Math.max(snap(end + deltaMinutes), minuteOfDay(span.start) + MINIMUM_MINUTES);
  return { start: span.start, end: dateAt(startOfDay(span.start), snapped) };
}

export function resizeStart(span: Span, deltaMinutes: number): Span {
  const end = elapsedMinutes(span.start, span.end);
  const snapped = Math.min(Math.max(snap(minuteOfDay(span.start) + deltaMinutes), 0), end - MINIMUM_MINUTES);
  return { start: dateAt(startOfDay(span.start), snapped), end: span.end };
}

export const dayDelta = (x: number, columnWidth: number): number => (columnWidth > 0 ? Math.round(x / columnWidth) : 0);

export const sameSpan = (a: Span, b: Span): boolean => a.start.getTime() === b.start.getTime() && a.end.getTime() === b.end.getTime();
