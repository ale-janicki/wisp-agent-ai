import type { ServerEvent } from "./api/types";
import type { NoticeKey } from "./features/settings/types";

export type NoticeKind = Exclude<NoticeKey, "doNotDisturb">;
export type NoticeSettings = Record<NoticeKey, boolean>;

export type Notice = {
  sourceId: string;
  kind: NoticeKind;
  title: string;
  preview: string;
  conversationId: string | null;
  /** The meeting link the pill offers as "Entrar". */
  joinUrl?: string;
};

/** How long a notice stays in the pill, and how many may wait behind it (the Mac's NoticeQueue). */
export const NOTICE_MS = 6000;
export const MAX_PENDING = 3;
const PREVIEW_LIMIT = 140;

export const allows = (settings: NoticeSettings, kind: NoticeKind): boolean => !settings.doNotDisturb && settings[kind];

export function preview(text: string): string {
  const line = text.split(/\s+/).filter(Boolean).join(" ");
  return line.length > PREVIEW_LIMIT ? `${line.slice(0, PREVIEW_LIMIT - 1).trimEnd()}…` : line;
}

/** A notice for the same source replaces the one waiting or showing; otherwise it queues behind. */
export function offer(queue: Notice[], notice: Notice): Notice[] {
  const at = queue.findIndex((n) => n.sourceId === notice.sourceId);
  if (at >= 0) return queue.map((n, i) => (i === at ? notice : n));
  const next = [...queue, notice];
  return next.length > MAX_PENDING + 1 ? [next[0]!, ...next.slice(2)] : next;
}

/** What a chat event means for the pill, or null when it is not worth an interruption. */
export function noticeFor(event: ServerEvent, titleOf: (conversationId: string) => string | undefined): Notice | null {
  if (event.type === "result" && event.is_error !== true) {
    const body = preview(event.text ?? "");
    if (!body) return null;
    return {
      sourceId: `conversation:${event.conversation_id}`,
      kind: "reply",
      title: titleOf(event.conversation_id) || "Wisp",
      preview: body,
      conversationId: event.conversation_id,
    };
  }
  if (event.type === "permission_request") {
    return {
      sourceId: `approval:${event.conversation_id}`,
      kind: "approval",
      title: `O ${event.asker || "Claude"} precisa da tua aprovação`,
      preview: preview(event.summary ? `Quer ${event.summary}` : `Quer usar ${event.tool_name}`),
      conversationId: event.conversation_id,
    };
  }
  return null;
}
