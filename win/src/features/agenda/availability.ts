/** Free-time text to paste in a message (the Mac's Availability). Intervals are [start, end) in epoch milliseconds. */
import { dateAt } from "./gridMath";
import { offsetLabel, wallClock, localZone } from "./zones";
import type { CalEvent } from "./calendar";

export type Interval = { start: number; end: number };
export type WorkingHours = { days: number[]; startMinute: number; endMinute: number };
export type Language = "pt" | "en";

export function merged(intervals: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const i of [...intervals].sort((a, b) => a.start - b.start)) {
    if (i.end <= i.start) continue;
    const last = out.at(-1);
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ ...i });
  }
  return out;
}

/** Timed events that block the calendar: not all-day, not declined, not marked free. */
export const busyIntervals = (events: CalEvent[]): Interval[] =>
  events.filter((e) => !e.all_day && !e.declined && e.busy && e.end > e.start).map((e) => ({ start: e.start.getTime(), end: e.end.getTime() }));

export function freeSlots(first: Date, days: number, busy: Interval[], hours: WorkingHours, now: number, minimumMinutes = 30): Interval[] {
  const blocked = merged(busy);
  const slots: Interval[] = [];
  const origin = new Date(first.getFullYear(), first.getMonth(), first.getDate());
  for (let offset = 0; offset < Math.max(days, 0); offset++) {
    const day = new Date(origin.getFullYear(), origin.getMonth(), origin.getDate() + offset);
    if (!hours.days.includes(day.getDay())) continue;
    const open = dateAt(day, hours.startMinute).getTime();
    const close = dateAt(day, hours.endMinute).getTime();
    let cursor = Math.max(open, now);
    if (cursor >= close) continue;
    for (const block of blocked) {
      if (block.end <= cursor || block.start >= close) continue;
      if (block.start > cursor) slots.push({ start: cursor, end: block.start });
      cursor = Math.max(cursor, block.end);
    }
    if (cursor < close) slots.push({ start: cursor, end: close });
  }
  return slots.filter((s) => s.end - s.start >= minimumMinutes * 60_000);
}

export function splitByDay(slots: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const slot of slots) {
    let cursor = slot.start;
    while (cursor < slot.end) {
      const d = new Date(cursor);
      const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
      const piece = Math.min(next, slot.end);
      out.push({ start: cursor, end: piece });
      cursor = piece;
    }
  }
  return out;
}

const WEEKDAYS: Record<Language, string[]> = { pt: ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"], en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] };
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");

export function timeText(ms: number, zone: string, language: Language): string {
  const w = wallClock(new Date(ms), zone);
  if (language === "pt") return `${two(w.hour)}:${two(w.minute)}`;
  return `${w.hour % 12 === 0 ? 12 : w.hour % 12}:${two(w.minute)} ${w.hour < 12 ? "AM" : "PM"}`;
}

export function dayLabel(ms: number, language: Language): string {
  const d = new Date(ms);
  return language === "pt" ? `${WEEKDAYS.pt[d.getDay()]}, ${two(d.getDate())}/${two(d.getMonth() + 1)}` : `${WEEKDAYS.en[d.getDay()]}, ${MONTHS_EN[d.getMonth()]} ${d.getDate()}`;
}

export function availabilityText(slots: Interval[], language: Language, at: Date, zone = localZone()): string {
  const pieces = splitByDay(merged(slots));
  if (pieces.length === 0) return language === "pt" ? "Sem horários livres no período." : "No free times in that period.";
  const label = `${zone}, ${offsetLabel(zone, at)}`;
  const lines = [language === "pt" ? `Tenho estes horários livres (${label}):` : `I'm free at these times (${label}):`];
  const order: number[] = [];
  const grouped = new Map<number, string[]>();
  for (const piece of pieces) {
    const d = new Date(piece.start);
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (!grouped.has(day)) {
      order.push(day);
      grouped.set(day, []);
    }
    const nextDay = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    const end = piece.end === nextDay ? "24:00" : timeText(piece.end, zone, language);
    grouped.get(day)!.push(`${timeText(piece.start, zone, language)}–${end}`);
  }
  const joiner = language === "pt" ? " e " : " and ";
  for (const day of order) lines.push(`• ${dayLabel(day, language)}: ${grouped.get(day)!.join(joiner)}`);
  return lines.join("\n");
}
