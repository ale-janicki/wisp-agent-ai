import { useEffect, useState } from "react";
import { createFeatureApi } from "../api/feature";
import type { ConversationSummary, SidecarInfo, TelegramView } from "../api/types";
import type { ApiEvent } from "../features/agenda/types";
import { sections } from "../state/topics";

/** The sidebar's counters and tab availability, read again every 30 s (the Mac's TabSources). */
export const SOURCES_MS = 30_000;

export type TabSources = {
  /** Open task lines, or null while unknown; `tasksConfigured` is false when the profile has no tasks file. */
  tasks: number | null;
  tasksConfigured: boolean | null;
  /** Events still to happen or running today. */
  agenda: number | null;
};

const unknown: TabSources = { tasks: null, tasksConfigured: null, agenda: null };

/** Today's events that have not ended and were not declined (the Mac's AgendaList.remaining). */
export function remaining(events: ApiEvent[], now: number): number {
  return events.filter((e) => !e.declined && !e.cancelled && new Date(e.end).getTime() > now).length;
}

/** Open conversations plus the Telegram topics with no conversation here, the latter only while Telegram is on (the Mac's sections.wisp + sections.telegram). */
export function conversationCount(conversations: ConversationSummary[], telegram: TelegramView | null): number {
  const split = sections(conversations, telegram?.enabled ? telegram.topics : null, []);
  return split.local.length + split.telegram.length;
}

export function useTabSources(info: SidecarInfo, fetchImpl: typeof fetch | undefined): TabSources {
  const [sources, setSources] = useState<TabSources>(unknown);

  useEffect(() => {
    let alive = true;
    const tasks = createFeatureApi(info, "tasks", fetchImpl);
    const agenda = createFeatureApi(info, "agenda", fetchImpl);

    const refresh = async () => {
      const [list, events] = await Promise.all([
        tasks.get<{ configured: boolean; open_count: number }>("/list").catch(() => null),
        (async () => {
          try {
            const status = await agenda.get<{ connected: boolean }>("/status");
            if (!status.connected) return null;
            const now = new Date();
            const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
            const r = await agenda.get<{ items: ApiEvent[] }>("/events", { start: day.toISOString(), end: next.toISOString() });
            return remaining(r.items, now.getTime());
          } catch {
            return null;
          }
        })(),
      ]);
      if (!alive) return;
      setSources((old) => ({
        tasksConfigured: list ? list.configured : old.tasksConfigured,
        tasks: list ? (list.configured ? list.open_count : null) : old.tasks,
        agenda: events,
      }));
    };

    void refresh();
    const timer = setInterval(() => void refresh(), SOURCES_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [info, fetchImpl]);

  return sources;
}
