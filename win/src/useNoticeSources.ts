import { useEffect, useRef } from "react";
import { createClient } from "./api/client";
import { createFeatureApi } from "./api/feature";
import type { Message, SidecarInfo, TelegramTopic, TelegramView } from "./api/types";
import { appVersion } from "./appVersion";
import type { TaskItem } from "./features/tasks/filter";
import { allows, preview, type Notice, type NoticeSettings } from "./notices";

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

/**
 * Topics with news: ones not seen before (unless they belong to a conversation here) and ones with more turns or a later use;
 * none on the first read, and never the topic being followed on screen (the desktop app's topicNews).
 */
export function newTopics(old: TelegramTopic[] | null, now: TelegramTopic[], following: number | null): TelegramTopic[] {
  if (!old) return [];
  const before = new Map(old.map((t) => [t.thread, t]));
  return now.filter((topic) => {
    if (topic.thread === following) return false;
    const previous = before.get(topic.thread);
    if (!previous) return topic.conversation_id === null;
    return topic.turns > previous.turns || (topic.last_used ?? 0) > (previous.last_used ?? 0);
  });
}

/** The last words said in a topic, on one line, or null when nothing in it has text. */
export function lastWords(messages: Message[]): string | null {
  for (const message of [...messages].reverse()) {
    const text = message.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ");
    if (text.trim()) return preview(text);
  }
  return null;
}

/** A topic that belongs to a conversation here is a reply; one that does not is a Telegram notice. */
export function topicNotice(topic: TelegramTopic, title: string | undefined, last: string | null, time: number): Notice {
  return {
    sourceId: `topic:${topic.thread}`,
    kind: topic.conversation_id ? "reply" : "telegram",
    title: title || topic.name,
    preview: last ?? "Nova mensagem no tópico",
    time,
    target: { type: "topic", thread: topic.thread },
    tone: "normal",
  };
}

export function updateNotice(version: string, time: number): Notice {
  return { sourceId: "update", kind: "update", title: "Atualização disponível", preview: `O Wisp ${version} já pode ser instalado.`, time, target: { type: "update" }, tone: "normal" };
}

/** `post` answers whether the notice was actually queued (false: settings or the screen suppressed it). */
type Options = { info: SidecarInfo | null; fetchImpl?: typeof fetch; post: (notice: Notice) => unknown };

type TopicOptions = {
  info: SidecarInfo | null;
  fetchImpl?: typeof fetch;
  post: (notice: Notice) => unknown;
  /** The chat's own Telegram view (the one source, read by the chat every 30 s), or null until it is known. */
  view: TelegramView | null;
  /** The notice switches from the shell's last read of Ajustes; topics are only followed while Telegram or reply notices are on. */
  notices: () => NoticeSettings | null;
  /** The Telegram thread being followed on screen, which needs no notice. */
  following: () => number | null;
};

/** Notices for news in a Telegram topic, found whenever the chat reads its Telegram view again (nothing is polled here). */
export function useTopicNotices({ info, fetchImpl, post, view, notices, following }: TopicOptions): void {
  const latest = useRef({ post, notices, following });
  latest.current = { post, notices, following };
  const known = useRef<TelegramTopic[] | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    // Off, unreadable or switched off forgets what was seen, so turning it on again learns the list instead of announcing all of it.
    if (!info || !view?.enabled || !view.topics) {
      known.current = null;
      return;
    }
    const settings = latest.current.notices();
    if (settings && !allows(settings, "telegram") && !allows(settings, "reply")) {
      known.current = null;
      return;
    }
    const news = newTopics(known.current, view.topics, latest.current.following());
    known.current = view.topics;
    if (news.length === 0) return;
    const client = createClient(info, fetchImpl);
    void (async () => {
      for (const topic of news) {
        const read = await client.topicTranscript(topic.thread).catch(() => null);
        if (!mounted.current) return;
        latest.current.post(topicNotice(topic, read?.title, lastWords(read?.messages ?? []), Date.now()));
      }
    })();
  }, [info, fetchImpl, view]);
}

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
