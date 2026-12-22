import type { ServerEvent } from "./api/types";
import type { NoticeKey } from "./features/settings/types";

export type NoticeKind = Exclude<NoticeKey, "doNotDisturb">;
/** The kind switches and Não perturbe; `systemToasts` is the Mac's "Também como notificação" (on unless turned off). */
export type NoticeSettings = Record<NoticeKey, boolean> & { systemToasts?: boolean };
export type Tone = "normal" | "warning" | "alert";

/** What a notice opens when it is clicked (the Mac's NoticeTarget). */
export type NoticeTarget =
  | { type: "conversation"; id: string }
  | { type: "reminders" }
  | { type: "update" }
  | { type: "event"; id: string }
  | { type: "topic"; thread: number };

export type Notice = {
  sourceId: string;
  kind: NoticeKind;
  title: string;
  preview: string;
  /** When it arrived, in epoch milliseconds. */
  time: number;
  target: NoticeTarget;
  tone: Tone;
  /** The meeting link the card offers as "Entrar". */
  joinUrl?: string;
  /** An invite card: whether the connected account can answer it here (Sim / Talvez / Não) instead of opening the Agenda. */
  canRespond?: boolean;
};

/** How long a notice stays up, how long after the pointer leaves it, and how many may wait behind it (the Mac's NoticeQueue). */
export const SHOW_MS = 6000;
export const AFTER_HOVER_MS = 2000;
export const MAX_PENDING = 3;
const PREVIEW_LIMIT = 140;
const RANK: Record<Tone, number> = { normal: 0, warning: 1, alert: 2 };

export const allows = (settings: NoticeSettings, kind: NoticeKind): boolean => !settings.doNotDisturb && settings[kind];

export function preview(text: string): string {
  const line = text.split(/\s+/).filter(Boolean).join(" ");
  return line.length > PREVIEW_LIMIT ? `${line.slice(0, PREVIEW_LIMIT - 1).trimEnd()}…` : line;
}

export const targetKey = (target: NoticeTarget): string => {
  switch (target.type) {
    case "conversation":
    case "event":
      return `${target.type}:${target.id}`;
    case "topic":
      return `topic:${target.thread}`;
    default:
      return target.type;
  }
};

export const louder = (a: Tone | null, b: Tone): Tone => (a === null || RANK[b] > RANK[a] ? b : a);

export type NoticeQueue = {
  current: Notice | null;
  pending: Notice[];
  hovering: boolean;
  /** Milliseconds the current notice still has when the clock is stopped. */
  remaining: number;
  /** When the clock last started, or null while it is stopped (hovering). */
  since: number | null;
};

export const emptyQueue: NoticeQueue = { current: null, pending: [], hovering: false, remaining: 0, since: null };

export type Outcome = "shown" | "queued" | "updated" | "suppressed";

export const badge = (queue: NoticeQueue): number => queue.pending.length;

export const loudest = (queue: NoticeQueue): Tone | null =>
  [queue.current, ...queue.pending].reduce<Tone | null>((top, n) => (n ? louder(top, n.tone) : top), null);

export const deadline = (queue: NoticeQueue): number | null =>
  queue.current && queue.since !== null ? queue.since + queue.remaining : null;

/** The near-start meeting notice carries Entrar: it must not wait behind other cards or be dropped. */
const isUrgent = (n: Notice): boolean => n.kind === "meeting" && n.tone === "warning";

const restart = (queue: NoticeQueue, now: number): NoticeQueue => ({ ...queue, remaining: SHOW_MS, since: queue.hovering ? null : now });

function advance(queue: NoticeQueue, now: number): NoticeQueue {
  const [next, ...rest] = queue.pending;
  if (!next) return { ...queue, current: null, pending: [], hovering: false, remaining: 0, since: null };
  return restart({ ...queue, current: next, pending: rest }, now);
}

function trim(pending: Notice[]): Notice[] {
  const out = [...pending];
  while (out.length > MAX_PENDING) {
    const at = out.findIndex((n) => !isUrgent(n));
    if (at < 0) break;
    out.splice(at, 1);
  }
  return out;
}

export function offer(
  queue: NoticeQueue,
  notice: Notice,
  settings: NoticeSettings,
  visible: readonly NoticeTarget[],
  now: number,
): { queue: NoticeQueue; outcome: Outcome } {
  const key = targetKey(notice.target);
  if (!allows(settings, notice.kind) || visible.some((t) => targetKey(t) === key)) return { queue, outcome: "suppressed" };
  if (queue.current?.sourceId === notice.sourceId) return { queue: restart({ ...queue, current: notice }, now), outcome: "updated" };
  const at = queue.pending.findIndex((n) => n.sourceId === notice.sourceId);
  if (at >= 0) return { queue: { ...queue, pending: queue.pending.map((n, i) => (i === at ? notice : n)) }, outcome: "updated" };
  if (!queue.current) return { queue: restart({ ...queue, current: notice }, now), outcome: "shown" };
  if (isUrgent(notice)) {
    const next = { ...queue, pending: trim([queue.current, ...queue.pending]), current: notice };
    return { queue: restart(next, now), outcome: "shown" };
  }
  return { queue: { ...queue, pending: trim([...queue.pending, notice]) }, outcome: "queued" };
}

/** The pointer rests on the card: the clock stops. When it leaves, the notice gets at least two more seconds. */
export function hover(queue: NoticeQueue, on: boolean, now: number): NoticeQueue {
  if (on === queue.hovering || (!queue.current && on)) return queue;
  if (on) {
    const left = deadline(queue);
    return { ...queue, hovering: true, remaining: left === null ? queue.remaining : Math.max(0, left - now), since: null };
  }
  return { ...queue, hovering: false, remaining: Math.max(queue.remaining, AFTER_HOVER_MS), since: now };
}

export function expire(queue: NoticeQueue, now: number): NoticeQueue {
  const at = deadline(queue);
  return at !== null && now >= at ? advance(queue, now) : queue;
}

export const dismiss = (queue: NoticeQueue, now: number): NoticeQueue => advance(queue, now);

/** Drops one notice wherever it is: on screen, the next one comes up; waiting, it just leaves. */
export function remove(queue: NoticeQueue, sourceId: string, now: number): NoticeQueue {
  if (queue.current?.sourceId === sourceId) return advance(queue, now);
  return { ...queue, pending: queue.pending.filter((n) => n.sourceId !== sourceId) };
}

/** Takes the notice on screen (the card was clicked): the next one comes up. */
export const take = (queue: NoticeQueue, now: number): { queue: NoticeQueue; taken: Notice | null } => ({
  queue: advance(queue, now),
  taken: queue.current,
});

/** Drops what settings no longer allow or what the screen already shows. */
export function prune(queue: NoticeQueue, settings: NoticeSettings, visible: readonly NoticeTarget[], now: number): NoticeQueue {
  const seen = new Set(visible.map(targetKey));
  const keep = (n: Notice) => allows(settings, n.kind) && !seen.has(targetKey(n.target));
  const pending = queue.pending.filter(keep);
  const kept = pending.length === queue.pending.length ? queue : { ...queue, pending };
  return kept.current && !keep(kept.current) ? advance(kept, now) : kept;
}

/** What a chat event means for the pill, or null when it is not worth an interruption. */
export function noticeFor(event: ServerEvent, titleOf: (conversationId: string) => string | undefined, now = Date.now()): Notice | null {
  if (event.type === "result" && event.is_error !== true) {
    const body = preview(event.text ?? "");
    if (!body) return null;
    return {
      sourceId: `conversation:${event.conversation_id}`,
      kind: "reply",
      title: titleOf(event.conversation_id) || "Wisp",
      preview: body,
      time: now,
      target: { type: "conversation", id: event.conversation_id },
      tone: "normal",
    };
  }
  if (event.type === "permission_request") {
    return {
      sourceId: `approval:${event.conversation_id}`,
      kind: "approval",
      title: `O ${event.asker || "Claude"} precisa da tua aprovação`,
      preview: preview(event.summary ? `Quer ${event.summary}` : `Quer usar ${event.tool_name}`),
      time: now,
      target: { type: "conversation", id: event.conversation_id },
      tone: "warning",
    };
  }
  return null;
}
