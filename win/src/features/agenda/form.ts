/** The event form and what it sends: a new event, or only the fields that changed (the Mac's EventForm / EventEdit). */
import { dayKey, lastDay, sameDay, type CalEvent } from "./calendar";
import { localZone, wallString, zonedTime } from "./zones";
import type { Frequency, Recurrence, RecurrenceEnd } from "./types";

export type RecForm = {
  original: Recurrence | null;
  frequency: Frequency | null;
  interval: number;
  endMode: "never" | "count" | "until";
  endCount: number;
  endUntil: string;
  touched: boolean;
};

/** Start and end are the value of a datetime-local input (wall clock in `timeZone`), or a date for an all-day event (end = the last day). */
export type Form = {
  title: string;
  allDay: boolean;
  start: string;
  end: string;
  calendarId: string;
  timeZone: string;
  location: string;
  url: string;
  notes: string;
  alarm: number | null;
  rec: RecForm;
};

/** A new event being drawn: where it starts and ends, before it is saved. */
export type Draft = { start: Date; end: Date; allDay: boolean; calendarId: string | null; title?: string; location?: string };

export const ALARMS: { label: string; value: number | null }[] = [
  { label: "Nenhum", value: null },
  { label: "Na hora", value: 0 },
  { label: "5 min antes", value: -300 },
  { label: "10 min antes", value: -600 },
  { label: "15 min antes", value: -900 },
  { label: "30 min antes", value: -1800 },
  { label: "1 hora antes", value: -3600 },
  { label: "1 dia antes", value: -86400 },
];

export const FREQUENCIES: { value: Frequency | null; label: string }[] = [
  { value: null, label: "Nunca" },
  { value: "daily", label: "Diariamente" },
  { value: "weekly", label: "Semanalmente" },
  { value: "monthly", label: "Mensalmente" },
  { value: "yearly", label: "Anualmente" },
];

export function recFrom(original: Recurrence | null | undefined, fallbackUntil: string): RecForm {
  const end = original?.end;
  return {
    original: original ?? null,
    frequency: original?.frequency ?? null,
    interval: original?.interval ?? 1,
    endMode: end?.mode ?? "never",
    endCount: end?.mode === "count" ? end.count : 5,
    endUntil: end?.mode === "until" ? end.until : fallbackUntil,
    touched: false,
  };
}

const endOf = (rec: RecForm): RecurrenceEnd =>
  rec.endMode === "count" ? { mode: "count", count: Math.max(1, rec.endCount) } : rec.endMode === "until" ? { mode: "until", until: rec.endUntil } : { mode: "never" };

const sameEnd = (a: RecurrenceEnd, b: RecurrenceEnd) => a.mode === b.mode && (a.mode !== "count" || a.count === (b as { count: number }).count) && (a.mode !== "until" || a.until === (b as { until: string }).until);

/** What to send for the repeat rule: `undefined` keeps it, `null` removes it, a rule sets it. Untouched means keep. */
export function recChange(rec: RecForm): { frequency: Frequency; interval: number; end: RecurrenceEnd } | null | undefined {
  if (!rec.touched) return undefined;
  if (!rec.frequency) return rec.original ? null : undefined;
  const next = { frequency: rec.frequency, interval: Math.max(1, rec.interval), end: endOf(rec) };
  const o = rec.original;
  if (o && o.frequency === next.frequency && o.interval === next.interval && sameEnd(o.end, next.end)) return undefined;
  return next;
}

/** The rule a form describes, whether or not it was touched (a new event, or a recreated one). */
export const recRule = (rec: RecForm): { frequency: Frequency; interval: number; end: RecurrenceEnd } | null =>
  rec.frequency ? { frequency: rec.frequency, interval: Math.max(1, rec.interval), end: endOf(rec) } : null;

export function editRec(rec: RecForm, change: Partial<RecForm>): RecForm {
  return { ...rec, ...change, touched: true };
}

const day = (d: Date) => dayKey(d);
const todayZone = () => localZone();

export function formFromEvent(e: CalEvent, calendarId = e.calendar_id ?? ""): Form {
  const zone = e.time_zone ?? "";
  const last = lastDay(e);
  return {
    title: e.title,
    allDay: e.all_day,
    start: e.all_day ? day(e.start) : wallString(e.start, zone || todayZone()),
    end: e.all_day ? day(last) : wallString(e.end, zone || todayZone()),
    calendarId,
    timeZone: zone,
    location: e.location ?? "",
    url: e.url ?? "",
    notes: e.notes ?? "",
    alarm: e.alarm ?? null,
    rec: recFrom(e.recurrence, day(e.start)),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
const localWall = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function formFromDraft(draft: Draft, fallbackCalendar: string): Form {
  const last = new Date(draft.end.getFullYear(), draft.end.getMonth(), draft.end.getDate() - (draft.allDay && draft.end > draft.start ? 1 : 0));
  return {
    title: draft.title ?? "",
    allDay: draft.allDay,
    start: draft.allDay ? day(draft.start) : localWall(draft.start),
    end: draft.allDay ? day(sameDay(draft.start, last) || last < draft.start ? draft.start : last) : localWall(draft.end),
    calendarId: draft.calendarId ?? fallbackCalendar,
    timeZone: "",
    location: draft.location ?? "",
    url: "",
    notes: "",
    alarm: null,
    rec: recFrom(null, day(draft.start)),
  };
}

/** The instants of a timed form, read in the form's zone (the PC's own when it has none). */
export function instants(form: Form): { start: Date; end: Date } {
  const zone = form.timeZone || todayZone();
  const start = zonedTime(form.start, zone);
  const end = zonedTime(form.end, zone);
  return { start, end: end < start ? start : end };
}

/** The switch of "Dia todo": an all-day event spans whole days, a timed one gets a sensible hour (9:00 for one hour). */
export function setAllDay(form: Form, on: boolean): Form {
  if (on === form.allDay) return form;
  if (on) {
    const first = form.start.slice(0, 10);
    const last = form.end.slice(0, 10);
    return { ...form, allDay: true, start: first, end: last < first ? first : last, timeZone: "" };
  }
  const first = form.start.slice(0, 10);
  const start = `${first}T09:00`;
  const end = `${first}T10:00`;
  return { ...form, allDay: false, start, end };
}

/** A new start keeps the length: when it passes the end, the end moves along (at least 15 minutes). */
export function setStart(form: Form, start: string): Form {
  if (form.allDay) return { ...form, start, end: form.end < start ? start : form.end };
  const zone = form.timeZone || todayZone();
  const before = zonedTime(form.start, zone).getTime();
  const after = zonedTime(start, zone).getTime();
  const end = zonedTime(form.end, zone).getTime();
  if (Number.isNaN(after) || end > after) return { ...form, start };
  const length = Math.max(900_000, end - before);
  return { ...form, start, end: wallString(new Date(after + length), zone) };
}

type Fields = Record<string, unknown>;

function timeFields(form: Form): Fields {
  if (form.allDay) return { all_day: true, start: form.start.slice(0, 10), end: (form.end < form.start ? form.start : form.end).slice(0, 10) };
  const { start, end } = instants(form);
  const zone = form.timeZone;
  return {
    all_day: false,
    start: zone ? `${wallString(start, zone)}:00` : start.toISOString(),
    end: zone ? `${wallString(end, zone)}:00` : end.toISOString(),
  };
}

export function createBody(form: Form): Fields {
  const body: Fields = { title: form.title.trim() || "Sem título", ...timeFields(form) };
  if (form.calendarId) body.calendar_id = form.calendarId;
  if (form.timeZone && !form.allDay) body.time_zone = form.timeZone;
  if (form.location.trim()) body.location = form.location.trim();
  if (form.url.trim()) body.url = form.url.trim();
  if (form.notes.trim()) body.notes = form.notes;
  if (form.alarm !== null) body.alarm = form.alarm;
  const rec = recRule(form.rec);
  if (rec) body.recurrence = rec;
  return body;
}

/** Only what the user changed, compared with the event as it was loaded. Empty when nothing changed. */
export function editBody(form: Form, event: CalEvent): Fields {
  const body: Fields = {};
  const was = formFromEvent(event);
  if (form.title !== event.title) body.title = form.title.trim() || "Sem título";
  const zoneChanged = form.timeZone !== was.timeZone;
  const timeChanged =
    form.allDay !== event.all_day ||
    (form.allDay
      ? form.start.slice(0, 10) !== was.start || form.end.slice(0, 10) !== was.end
      : instants(form).start.getTime() !== event.start.getTime() || instants(form).end.getTime() !== event.end.getTime() || zoneChanged);
  if (timeChanged) Object.assign(body, timeFields(form));
  if (zoneChanged && !form.allDay) body.time_zone = form.timeZone;
  if (form.calendarId && form.calendarId !== (event.calendar_id ?? "")) body.calendar_id = form.calendarId;
  if (form.location !== was.location) body.location = form.location;
  if (form.url !== was.url) body.url = form.url;
  if (form.notes !== was.notes) body.notes = form.notes;
  if (form.alarm !== was.alarm) body.alarm = form.alarm;
  const rec = recChange(form.rec);
  if (rec !== undefined) body.recurrence = rec;
  return body;
}

export const isEmpty = (body: Fields): boolean => Object.keys(body).length === 0;

const TIME_KEYS = ["all_day", "start", "end", "time_zone"];

/** The values `event` has now for exactly the fields `applied` changes: sending it back undoes the edit. */
export function previousBody(event: CalEvent, applied: Fields): Fields {
  const was = formFromEvent(event);
  const back: Fields = {};
  if ("title" in applied) back.title = event.title;
  if (TIME_KEYS.some((k) => k in applied)) {
    Object.assign(back, timeFields(was));
    if (!was.allDay) back.time_zone = was.timeZone;
  }
  if ("calendar_id" in applied && event.calendar_id) back.calendar_id = event.calendar_id;
  if ("location" in applied) back.location = was.location;
  if ("url" in applied) back.url = was.url;
  if ("notes" in applied) back.notes = was.notes;
  if ("alarm" in applied) back.alarm = was.alarm;
  if ("recurrence" in applied) back.recurrence = recRule(was.rec);
  return back;
}

/** A new event that recreates `event` (undo of a delete): its fields as they are now, with the repeat rule of the series. */
export function recreateBody(event: CalEvent): Fields {
  return createBody(formFromEvent(event));
}
