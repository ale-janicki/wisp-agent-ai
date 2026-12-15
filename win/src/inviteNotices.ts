import type { ApiEvent } from "./features/agenda/types";
import { preview, type Notice } from "./notices";

/** Invitations are announced for events up to two weeks ahead (the Mac's Invites.horizon). */
export const INVITE_HORIZON_MS = 14 * 86_400_000;
/** At most this many invite cards per read; the rest fold into one "Mais N convites" card. */
export const MAX_PER_TICK = 3;
export const MORE_SOURCE_ID = "invites:more";
export const SEEN_KEY = "wisp.invites.seen";

const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const two = (n: number) => String(n).padStart(2, "0");
const startOf = (e: ApiEvent) => new Date(e.start).getTime();

/** An invitation still to be answered: the user is an invitee (not the organizer), has not answered, and the event is ongoing or within the horizon. */
export function isPending(e: ApiEvent, now: number): boolean {
  if (e.declined || e.cancelled || !(new Date(e.end).getTime() > now) || startOf(e) > now + INVITE_HORIZON_MS) return false;
  const me = e.attendees.find((a) => a.me);
  return Boolean(me) && !me!.organizer && e.my_status === "needsAction";
}

export const pending = (events: ApiEvent[], now: number): ApiEvent[] =>
  events.filter((e) => isPending(e, now)).sort((a, b) => startOf(a) - startOf(b) || a.id.localeCompare(b.id));

/** One announcement per event; a one-off event also carries its start, so an id reused at another time counts as new. */
export const keyOf = (e: ApiEvent): string => (e.recurring ? e.id : `${e.id}|${startOf(e)}`);

/** "hoje às 12:30", "amanhã às 09:00" or "segunda, 30/11 às 14:00". */
export function whenLine(e: ApiEvent, now: number): string {
  const start = new Date(e.start);
  const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day0(start) - day0(new Date(now))) / 86_400_000);
  const day = days === 0 ? "hoje" : days === 1 ? "amanhã" : `${WEEKDAYS[start.getDay()]}, ${two(start.getDate())}/${two(start.getMonth() + 1)}`;
  return e.all_day ? `${day}, dia todo` : `${day} às ${two(start.getHours())}:${two(start.getMinutes())}`;
}

export function noticeFor(e: ApiEvent, now: number): Notice {
  const organizer = e.attendees.find((a) => a.organizer);
  const who = organizer && (organizer.name.trim() || organizer.email);
  const where = e.meeting ? e.meeting.provider : e.location?.trim();
  const second = `${whenLine(e, now)}${where ? ` · ${where}` : ""}`;
  return {
    sourceId: `invite:${keyOf(e)}`,
    kind: "invite",
    title: e.title || "Convite",
    preview: `${preview(who ? `Convite de ${who}` : "Convite")}\n${preview(second)}`,
    time: now,
    target: { type: "event", id: e.id },
    tone: "normal",
    canRespond: e.can_respond,
  };
}

export function noticesFor(events: ApiEvent[], now: number): Notice[] {
  const cards = events.slice(0, MAX_PER_TICK).map((e) => noticeFor(e, now));
  const rest = events.slice(MAX_PER_TICK);
  if (rest[0]) {
    cards.push({
      sourceId: MORE_SOURCE_ID,
      kind: "invite",
      title: rest.length === 1 ? "Mais 1 convite" : `Mais ${rest.length} convites`,
      preview: "Abra a Agenda para responder",
      time: now,
      target: { type: "event", id: rest[0].id },
      tone: "normal",
    });
  }
  return cards;
}

/** The invitations already announced, so a relaunch does not repeat them. `null` until the first read seeds it. */
export type Ledger = Record<string, number> | null;

/** What to announce now, and the ledger to keep. The first read only learns what is already pending. */
export function fresh(ledger: Ledger, events: ApiEvent[], now: number): { news: ApiEvent[]; ledger: Record<string, number> } {
  const list = pending(events, now);
  const known: Record<string, number> = {};
  for (const [key, until] of Object.entries(ledger ?? {})) if (until > now) known[key] = until;
  const news = ledger === null ? [] : list.filter((e) => !(keyOf(e) in known));
  for (const e of list) known[keyOf(e)] = Math.max(known[keyOf(e)] ?? 0, new Date(e.end).getTime());
  return { news, ledger: known };
}

export function loadLedger(): Ledger {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, number>) : null;
  } catch {
    return null;
  }
}

export function saveLedger(ledger: Record<string, number>): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(ledger));
  } catch {
    // The next read announces them again; better than failing the watch.
  }
}
