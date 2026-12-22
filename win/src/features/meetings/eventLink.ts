import { createFeatureApi } from "../../api/feature";
import type { SidecarInfo } from "../../api/types";
import type { ApiEvent } from "../agenda/types";

/** How far past the start of the recording an event may begin and still be taken for it (the Mac's MeetingEventMatcher). */
export const LOOKAHEAD_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const LOOKUP_TIMEOUT_MS = 3000;

/** What `/api/meetings/record/start` reads as the agenda event a recording belongs to. */
export type EventBody = {
  id?: string;
  title: string;
  start: string;
  notes?: string;
  url?: string;
  organizer?: { name: string; email: string | null };
  attendees: { name: string; email: string | null }[];
};

const at = (iso: string) => new Date(iso).getTime();

/** The event the recording started at: the one overlapping the next five minutes the most, then with people, then the shortest. */
export function pickEvent(events: ApiEvent[], start: number): ApiEvent | null {
  const window = start + LOOKAHEAD_MS;
  const candidates = events
    .filter((e) => !e.all_day && !e.declined && !e.cancelled && at(e.end) > at(e.start))
    .map((event) => ({ event, overlap: Math.min(at(event.end), window) - Math.max(at(event.start), start) }))
    .filter((c) => c.overlap > 0);
  candidates.sort((a, b) => {
    if (a.overlap !== b.overlap) return b.overlap - a.overlap;
    const aPeople = a.event.attendees.length > 0;
    const bPeople = b.event.attendees.length > 0;
    if (aPeople !== bPeople) return aPeople ? -1 : 1;
    const aLength = at(a.event.end) - at(a.event.start);
    const bLength = at(b.event.end) - at(b.event.start);
    if (aLength !== bLength) return aLength - bLength;
    return a.event.id < b.event.id ? -1 : a.event.id > b.event.id ? 1 : 0;
  });
  return candidates[0]?.event ?? null;
}

export function eventBody(event: ApiEvent): EventBody {
  const organizer = event.attendees.find((a) => a.organizer);
  return {
    id: event.id,
    title: event.title || "Sem título",
    start: event.start,
    notes: event.notes ?? undefined,
    url: event.meeting?.url ?? event.url ?? undefined,
    organizer: organizer ? { name: organizer.name, email: organizer.email } : undefined,
    attendees: event.attendees.filter((a) => !a.me).map((a) => ({ name: a.name, email: a.email })),
  };
}

async function eventsBetween(info: SidecarInfo, fetchImpl: typeof fetch | undefined, from: number, to: number): Promise<ApiEvent[]> {
  const api = createFeatureApi(info, "agenda", fetchImpl);
  const got = await api.get<{ items: ApiEvent[] }>("/events", { start: new Date(from).toISOString(), end: new Date(to).toISOString() });
  return got.items;
}

/**
 * The agenda event that matches a recording starting now, or null: no calendar connected, none at this time, or no answer in
 * three seconds (a recording never waits on the agenda).
 */
export async function eventAt(info: SidecarInfo, fetchImpl: typeof fetch | undefined, now: number): Promise<EventBody | null> {
  const lookup = eventsBetween(info, fetchImpl, now - DAY_MS, now + DAY_MS)
    .then((events) => pickEvent(events, now))
    .then((event) => (event ? eventBody(event) : null))
    .catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const patience = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([lookup, patience]);
  } finally {
    clearTimeout(timer);
  }
}

export type TodayEvent = { id: string; time: string; title: string; body: EventBody };

const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const clockOf = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** Today's timed events, earliest first, for "Preparar a reunião"; empty when no calendar answers. */
export async function eventsToday(info: SidecarInfo, fetchImpl: typeof fetch | undefined, now: number): Promise<TodayEvent[]> {
  const from = startOfDay(now);
  try {
    const events = await eventsBetween(info, fetchImpl, from, from + DAY_MS);
    return events
      .filter((e) => !e.all_day && !e.cancelled && at(e.start) >= from && at(e.start) < from + DAY_MS)
      .sort((a, b) => at(a.start) - at(b.start))
      .map((e) => ({ id: e.id, time: clockOf(e.start), title: e.title || "Sem título", body: eventBody(e) }));
  } catch {
    return [];
  }
}
