import type { ConversationSummary, TelegramTopic } from "../api/types";

/** Pins name a Telegram topic by its thread: the bot keeps it, while the conversation linked to it can change. */
export const topicPinKey = (thread: number): string => `tg:${thread}`;

export type TopicEntry = { topic: TelegramTopic; record: ConversationSummary | null };
export type Sections = { local: ConversationSummary[]; telegram: TopicEntry[] };

/** Pinned items first, in pin order; everything else keeps its order. Pins with no item are ignored. */
export function pinnedFirst<T>(items: T[], pins: string[], key: (item: T) => string): T[] {
  if (pins.length === 0) return items;
  const rank = new Map<string, number>();
  pins.forEach((pin, index) => {
    if (!rank.has(pin)) rank.set(pin, index);
  });
  const pinned = items.filter((i) => rank.has(key(i))).sort((a, b) => rank.get(key(a))! - rank.get(key(b))!);
  return [...pinned, ...items.filter((i) => !rank.has(key(i)))];
}

/** The open conversations split in two: the local ones, and the topics (each with the conversation linked to it). */
export function sections(conversations: ConversationSummary[], topics: TelegramTopic[] | null, pins: string[]): Sections {
  const open = conversations.filter((c) => c.closed !== true);
  if (!topics) return { local: pinnedFirst(open, pins, (c) => c.id), telegram: [] };
  const byId = new Map(open.map((c) => [c.id, c]));
  const taken = new Set<string>();
  const entries = topics.map((topic) => {
    const record = topic.conversation_id ? (byId.get(topic.conversation_id) ?? null) : null;
    if (record) taken.add(record.id);
    return { topic, record };
  });
  return {
    local: pinnedFirst(open.filter((c) => !taken.has(c.id)), pins, (c) => c.id),
    telegram: pinnedFirst(entries, pins, (e) => topicPinKey(e.topic.thread)),
  };
}

export type DragResult = { order: number[]; pins: string[] };

const sameSet = (a: number[], b: number[]) => a.length === b.length && new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));

/**
 * A drag over the shown (pinned-first) thread ids: a new saved topic order or a new pin order, never both.
 * A drop across the boundary of the pinned block changes nothing (null).
 */
export function applyDrag(shown: number[], final: number[], pinnedCount: number, order: number[], pins: string[]): DragResult | null {
  if (final.join() === shown.join() || !sameSet(final, shown) || pinnedCount < 0 || pinnedCount > shown.length) return null;
  if (!sameSet(final.slice(0, pinnedCount), shown.slice(0, pinnedCount))) return null;
  if (final.slice(0, pinnedCount).join() !== shown.slice(0, pinnedCount).join()) {
    const moved = final.slice(0, pinnedCount).map(topicPinKey);
    const members = new Set(moved);
    const queue = [...moved];
    return { order, pins: pins.map((p) => (members.has(p) ? (queue.shift() ?? p) : p)) };
  }
  const unpinned = final.slice(pinnedCount);
  const members = new Set(unpinned);
  const seen = new Set<number>();
  const saved = order.filter((t) => !seen.has(t) && seen.add(t));
  const fresh = shown.slice(pinnedCount).filter((t) => !seen.has(t));
  const queue = [...unpinned];
  return { order: [...fresh, ...saved].map((t) => (members.has(t) ? (queue.shift() ?? t) : t)), pins };
}

const fold = (text: string | null | undefined) =>
  (text ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export const matches = (text: string | null | undefined, query: string): boolean => fold(text).includes(fold(query));

export type Hit =
  | { kind: "local"; item: ConversationSummary }
  | { kind: "topic"; entry: TopicEntry }
  | { kind: "closed"; item: ConversationSummary };

/** Local conversations, then topics, then the closed ones; a blank query finds nothing. */
export function search(query: string, shown: Sections, all: ConversationSummary[]): Hit[] {
  const q = query.trim();
  if (!q) return [];
  const local = shown.local.filter((c) => matches(c.title, q) || matches(c.preview, q)).map((item): Hit => ({ kind: "local", item }));
  const topics = shown.telegram
    .filter((e) => matches(e.topic.name, q) || matches(e.record?.title, q) || matches(e.record?.preview, q))
    .map((entry): Hit => ({ kind: "topic", entry }));
  const closed = all
    .filter((c) => c.closed === true && (matches(c.title, q) || matches(c.preview, q)))
    .map((item): Hit => ({ kind: "closed", item }));
  return [...local, ...topics, ...closed];
}
