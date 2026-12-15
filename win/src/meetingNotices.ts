import type { ApiEvent } from "./features/agenda/types";
import type { Notice } from "./notices";

/** The Mac's defaults: a heads-up 10 minutes before and the "Entrar" notice 1 minute before. */
export const LEAD_MINUTES = 1;
export const EARLY_MINUTES = 10;
export const HORIZON_MS = 48 * 3_600_000;
const MINUTE = 60_000;
/** An early heads-up that is already this late when seen (the app was closed, the PC slept) is not worth showing. */
const EARLY_GRACE_MS = 2 * MINUTE;
/** Minimum gap between the early alert and the near-start one. */
const EARLY_GAP_MS = MINUTE;
const MENU_HORIZON_MS = 12 * 3_600_000;
const MENU_TITLE_LIMIT = 22;

export type MeetingAlert = { id: string; key: string; title: string; fireAt: number; startAt: number; url: string; early: boolean };

const startOf = (e: ApiEvent) => new Date(e.start).getTime();
const endOf = (e: ApiEvent) => new Date(e.end).getTime();

/** Up to two alerts per timed, not declined event that has a link: an early one and a near-start one (the Mac's MeetingLinks.alerts). */
export type AlertTimes = { leadMinutes: number; earlyMinutes: number };

export function alertsFor(events: ApiEvent[], now: number, times: AlertTimes = { leadMinutes: LEAD_MINUTES, earlyMinutes: EARLY_MINUTES }): MeetingAlert[] {
  const lead = times.leadMinutes * MINUTE;
  const early = times.earlyMinutes * MINUTE;
  const alerts: MeetingAlert[] = [];
  for (const e of events) {
    const startAt = startOf(e);
    if (e.all_day || e.declined || e.cancelled || !e.meeting || !(startAt > now) || startAt - now > HORIZON_MS) continue;
    const base = { key: e.id, title: e.title || "Reunião", startAt, url: e.meeting.url };
    const startFire = startAt - lead;
    const earlyFire = startAt - early;
    if (early > lead && startFire - earlyFire >= EARLY_GAP_MS) {
      alerts.push({ ...base, id: `${e.id}#early`, fireAt: earlyFire, early: true });
    }
    if (lead > 0) alerts.push({ ...base, id: `${e.id}#start`, fireAt: startFire, early: false });
  }
  return alerts;
}

/** Alerts whose time has come, were not posted yet and whose meeting has not started, in fire order. */
export function due(alerts: MeetingAlert[], posted: ReadonlySet<string>, now: number): MeetingAlert[] {
  const nearStartDue = new Set(alerts.filter((a) => !a.early && a.fireAt <= now).map((a) => a.key));
  return alerts
    .filter((a) => a.fireAt <= now && a.startAt > now && !posted.has(a.id) && !(a.early && (nearStartDue.has(a.key) || now - a.fireAt > EARLY_GRACE_MS)))
    .sort((a, b) => a.fireAt - b.fireAt || a.id.localeCompare(b.id));
}

export function noticeFor(alert: MeetingAlert, now: number, hideTitle = false): Notice {
  const minutes = Math.max(0, Math.round((alert.startAt - now) / MINUTE));
  return {
    sourceId: `meeting:${alert.id}`,
    kind: "meeting",
    title: hideTitle ? "Reunião" : alert.title,
    preview: minutes === 0 ? "Começando agora" : `Começa em ${minutes} min`,
    time: now,
    target: { type: "event", id: alert.key },
    tone: alert.early ? "normal" : "warning",
    // The early heads-up is only a heads-up: Entrar belongs to the near-start notice.
    joinUrl: alert.early ? undefined : alert.url,
  };
}

export function countdown(start: number, end: number, now: number): string {
  if (now >= start) return now < end ? "agora" : "terminou";
  const seconds = Math.ceil((start - now) / 1000);
  if (seconds < 60) return `em ${seconds} s`;
  const minutes = Math.floor((seconds + 59) / 60);
  if (minutes < 60) return `em ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest === 0 ? `em ${hours} h` : `em ${hours} h ${rest} min`;
  return `em ${Math.floor(hours / 24)} d`;
}

export type NextMeeting = { label: string; url: string | null };

/** The tray's line for the next timed, not declined meeting within 12 hours (the Mac's menu bar item). */
export function nextMeeting(events: ApiEvent[], now: number, hideTitle = false): NextMeeting | null {
  const next = events
    .filter((e) => !e.all_day && !e.declined && !e.cancelled && endOf(e) > now && startOf(e) - now < MENU_HORIZON_MS)
    .sort((a, b) => startOf(a) - startOf(b))[0];
  if (!next) return null;
  const title = hideTitle ? "Reunião" : next.title || "Reunião";
  const clipped = title.length > MENU_TITLE_LIMIT ? `${title.slice(0, MENU_TITLE_LIMIT - 1)}…` : title;
  return { label: `${clipped} · ${countdown(startOf(next), endOf(next), now)}`, url: next.meeting?.url ?? null };
}
