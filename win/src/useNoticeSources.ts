import { useEffect, useRef } from "react";
import { createFeatureApi } from "./api/feature";
import type { SidecarInfo } from "./api/types";
import { appVersion } from "./appVersion";
import type { TaskItem } from "./features/tasks/filter";
import { preview, type Notice } from "./notices";

const POLL_MS = 30_000;
const UPDATE_FIRST_MS = 20_000;
const UPDATE_EVERY_MS = 6 * 3_600_000;
export const UPDATE_SEEN_KEY = "wisp.update.noticed";
const AUTO_KEY = "wisp.updates.auto";

const identity = (item: TaskItem): string => item.alert_id ?? item.line;

/** Urgent task lines not seen before; none on the first read, which only learns what is already there (the Mac's Notices.newAlerts). */
export function newAlerts(old: TaskItem[] | null, now: TaskItem[]): TaskItem[] {
  if (!old) return [];
  const known = new Set(old.map(identity));
  return now.filter((item) => !known.has(identity(item)));
}

export function alertNotice(item: TaskItem, time: number): Notice {
  return {
    sourceId: `alert:${identity(item)}`,
    kind: "reminder",
    title: "Alerta",
    preview: preview(item.title),
    time,
    target: { type: "reminders" },
    tone: "alert",
  };
}

export function updateNotice(version: string, time: number): Notice {
  return { sourceId: "update", kind: "update", title: "Atualização disponível", preview: `O Wisp ${version} já pode ser instalado.`, time, target: { type: "update" }, tone: "normal" };
}

/** `post` answers whether the notice was actually queued (false: settings or the screen suppressed it). */
type Options = { info: SidecarInfo | null; fetchImpl?: typeof fetch; post: (notice: Notice) => unknown };

/** Notices that come from the user's own files and the release feed: new urgent tasks (polled every 30 s, the Mac's rhythm) and a new Windows release. */
export function useNoticeSources({ info, fetchImpl, post }: Options): void {
  const latest = useRef(post);
  latest.current = post;

  useEffect(() => {
    if (!info) return;
    const tasks = createFeatureApi(info, "tasks", fetchImpl);
    let known: TaskItem[] | null = null;
    let alive = true;

    const poll = async () => {
      try {
        const list = await tasks.get<{ configured: boolean; groups: { items: TaskItem[] }[] }>("/list");
        if (!alive || !list.configured) return;
        const urgent = list.groups.flatMap((g) => g.items).filter((i) => i.urgent);
        const news = newAlerts(known, urgent);
        known = urgent;
        for (const item of news.reverse()) latest.current(alertNotice(item, Date.now()));
      } catch {
        // The file may be busy or missing; the next poll tries again.
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [info, fetchImpl]);

  useEffect(() => {
    if (!info) return;
    const settings = createFeatureApi(info, "settings", fetchImpl);
    let alive = true;
    const check = async () => {
      try {
        if (localStorage.getItem(AUTO_KEY) === "off") return;
        const current = await appVersion("");
        if (!current) return;
        const result = await settings.get<{ ok: boolean; available?: { version: string } | null }>("/updates/check", { current });
        const version = result.ok ? result.available?.version : undefined;
        if (!alive || !version || localStorage.getItem(UPDATE_SEEN_KEY) === version) return;
        // Only a notice that was really shown counts as announced; one held back by Não perturbe is offered again.
        if ((await latest.current(updateNotice(version, Date.now()))) !== false) localStorage.setItem(UPDATE_SEEN_KEY, version);
      } catch {
        // No network or no release feed: nothing to announce.
      }
    };
    const first = setTimeout(() => void check(), UPDATE_FIRST_MS);
    const timer = setInterval(() => void check(), UPDATE_EVERY_MS);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [info, fetchImpl]);
}
