import { useEffect, useRef } from "react";
import { createFeatureApi } from "./api/feature";
import type { SidecarInfo } from "./api/types";
import type { ApiEvent, Prefs, Status } from "./features/agenda/types";
import { setNextMeeting } from "./features/meetings/tray";
import { INVITE_HORIZON_MS, fresh, loadLedger, noticesFor as inviteNotices, saveLedger } from "./inviteNotices";
import { alertsFor, due, nextMeeting, noticeFor } from "./meetingNotices";
import type { Notice } from "./notices";

const TICK_MS = 10_000;
const REFRESH_MS = 2 * 60_000;

type Options = {
  info: SidecarInfo | null;
  fetchImpl?: typeof fetch;
  post: (notice: Notice) => void;
};

/** Watches the calendar for the pill's meeting notices and the tray's next meeting. Silent while Google is not connected. */
export function useMeetingWatch({ info, fetchImpl, post }: Options): void {
  const latest = useRef({ post });
  latest.current = { post };

  useEffect(() => {
    if (!info) return;
    const api = createFeatureApi(info, "agenda", fetchImpl);
    let events: ApiEvent[] = [];
    let prefs: Pick<Prefs, "meeting_alerts" | "alert_lead_minutes" | "early_alert_minutes" | "menu_bar_next" | "hide_titles_in_alerts"> = { meeting_alerts: true, alert_lead_minutes: 1, early_alert_minutes: 10, menu_bar_next: true, hide_titles_in_alerts: false };
    let loadedAt = Number.NEGATIVE_INFINITY;
    let shownInTray: string | null = null;
    const posted = new Set<string>();
    let ledger = loadLedger();
    let read = false;
    let alive = true;
    let busy = false;

    const refresh = async (now: number) => {
      try {
        const status = await api.get<Status>("/status");
        if (!status.connected) {
          events = [];
        } else {
          const r = await api.get<{ items: ApiEvent[] }>("/events", {
            start: new Date(now).toISOString(),
            end: new Date(now + INVITE_HORIZON_MS).toISOString(),
          });
          events = r.items;
          prefs = { ...prefs, ...(await api.get<Partial<Prefs>>("/prefs").catch(() => ({}))) };
          read = true;
        }
      } catch {
        // Keep what was known; the next refresh tries again.
      }
      loadedAt = now;
    };

    const tray = (now: number) => {
      const next = prefs.menu_bar_next ? nextMeeting(events, now, prefs.hide_titles_in_alerts) : null;
      const key = next ? `${next.label}|${next.url ?? ""}` : null;
      if (key === shownInTray) return;
      shownInTray = key;
      void setNextMeeting(next?.label ?? null, next?.url ?? null).catch(() => {});
    };

    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const now = Date.now();
        if (now - loadedAt >= REFRESH_MS) await refresh(now);
        if (!alive) return;
        const at = Date.now();
        tray(at);
        const alerts = prefs.meeting_alerts ? alertsFor(events, at, { leadMinutes: prefs.alert_lead_minutes, earlyMinutes: prefs.early_alert_minutes }) : [];
        for (const id of [...posted]) if (!alerts.some((a) => a.id === id)) posted.delete(id);
        if (read) {
          const seen = fresh(ledger, events, at);
          if (JSON.stringify(seen.ledger) !== JSON.stringify(ledger)) saveLedger(seen.ledger);
          ledger = seen.ledger;
          for (const notice of inviteNotices(seen.news, at)) latest.current.post(notice);
        }
        for (const alert of due(alerts, posted, at)) {
          posted.add(alert.id);
          latest.current.post(noticeFor(alert, at, prefs.hide_titles_in_alerts));
        }
      } finally {
        busy = false;
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), TICK_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [info, fetchImpl]);
}
