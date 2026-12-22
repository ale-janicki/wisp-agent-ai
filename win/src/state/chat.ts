import type {
  Block,
  Conversation,
  ConversationSummary,
  EngineOverview,
  Message,
  Readiness,
  ServerEvent,
  StagedFile,
  TelegramView,
  ThinkingState,
  ToolResultBlock,
  ToolUseBlock,
  UsageWindows,
} from "../api/types";

export type PendingPermission = {
  requestId: string;
  conversationId: string;
  toolName: string;
  input: unknown;
  summary?: string;
  detail?: string;
  summaryTruncated?: boolean;
  requiresExpansion?: boolean;
  canPersist?: boolean;
  persistRules?: string[];
  persistWhere?: string[];
  asker?: string;
};

/** A note from the app (not from the model): it sits in the transcript where it arrived, `at` messages in. */
export type Note = { text: string; at: number };

/** The step the pill and the header show while a tool runs: "Bash: ls -la". */
export function toolStep(name: string, input: unknown): string {
  const values = input && typeof input === "object" ? Object.keys(input).sort().map((k) => (input as Record<string, unknown>)[k]) : [];
  const first = values.find((v): v is string => typeof v === "string" && v.trim() !== "");
  const summary = first ? first.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  return summary ? `${name}: ${summary}` : name;
}

export const topicId = (thread: number) => `tg:${thread}`;
export const topicOf = (id: string | null): number | null => (id?.startsWith("tg:") ? Number(id.slice(3)) : null);

export type ChatState = {
  conversations: ConversationSummary[];
  currentId: string | null;
  title: string;
  messages: Message[];
  streaming: string;
  liveTools: Block[];
  status: Record<string, ThinkingState>;
  permissions: PendingPermission[];
  error: string | null;
  closed: boolean;
  notes: Record<string, Note[]>;
  steps: Record<string, string>;
  lines: Record<string, string>;
  waiting: Record<string, boolean>;
  telegramNotice: Record<string, string>;
  loading: boolean;
  away: boolean;
  authRequired: boolean;
  readiness: Readiness | null;
  telegram: TelegramView | null;
  stamp: number | null;
  /** The Telegram topic whose session the screen is following (re-read while it is idle). */
  following: number | null;
  unseen: string[];
  usage: UsageWindows | null;
  engines: EngineOverview | null;
  pending: StagedFile[];
  attachNotice: string | null;
  pins: string[];
};

export const initialChat: ChatState = {
  conversations: [],
  currentId: null,
  title: "",
  messages: [],
  streaming: "",
  liveTools: [],
  status: {},
  permissions: [],
  error: null,
  closed: false,
  notes: {},
  steps: {},
  lines: {},
  waiting: {},
  telegramNotice: {},
  loading: false,
  away: false,
  authRequired: false,
  readiness: null,
  telegram: null,
  stamp: null,
  following: null,
  unseen: [],
  usage: null,
  engines: null,
  pending: [],
  attachNotice: null,
  pins: [],
};

export type ChatAction =
  | { type: "list"; items: ConversationSummary[] }
  | { type: "opening" }
  | { type: "opened"; conversation: Conversation; following?: number | null; stamp?: number | null }
  | { type: "topic-opened"; thread: number; title: string; messages: Message[]; stamp: number }
  | { type: "topic-read"; thread: number; messages: Message[]; stamp: number }
  | { type: "readiness"; readiness: Readiness }
  | { type: "telegram"; view: TelegramView }
  | { type: "telegram-notice"; id: string; text: string | null }
  | { type: "note"; id: string; text: string }
  | { type: "away"; id: string; away: boolean }
  | { type: "reset-current" }
  | { type: "sent"; text: string }
  | { type: "failed"; message: string }
  | { type: "permission-answered"; requestId: string }
  | { type: "permission-gone"; requestId: string }
  | { type: "renamed"; id: string; title: string }
  | { type: "removed"; id: string }
  | { type: "reopened"; id: string }
  | { type: "pins"; pins: string[] }
  | { type: "retried" }
  | { type: "engines"; engines: EngineOverview }
  | { type: "usage"; usage: UsageWindows }
  | { type: "attached"; files: StagedFile[]; notice: string | null }
  | { type: "detached"; path: string }
  | { type: "attach-failed"; message: string }
  | { type: "event"; event: ServerEvent };

export const ATTACHMENT_LIMIT = 10;

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "list":
      return { ...state, conversations: action.items };
    case "opening":
      return { ...state, loading: true };
    case "topic-opened":
      return {
        ...state,
        currentId: topicId(action.thread),
        title: action.title,
        messages: action.messages,
        closed: false,
        away: false,
        loading: false,
        stamp: action.stamp,
        following: action.thread,
        streaming: "",
        liveTools: [],
        error: null,
      };
    case "topic-read":
      return state.following === action.thread ? { ...state, messages: action.messages, stamp: action.stamp } : state;
    case "readiness":
      return { ...state, readiness: action.readiness, authRequired: action.readiness.state === "claudeLoggedOut" };
    case "telegram":
      return { ...state, telegram: action.view };
    case "telegram-notice": {
      const { [action.id]: _gone, ...rest } = state.telegramNotice;
      return { ...state, telegramNotice: action.text ? { ...rest, [action.id]: action.text } : rest };
    }
    case "note":
      return withNote(state, action.id, action.text);
    case "away":
      return {
        ...state,
        away: action.id === state.currentId ? action.away : state.away,
        conversations: state.conversations.map((c) => (c.id === action.id ? { ...c, away: action.away } : c)),
      };
    case "opened":
      return {
        ...state,
        currentId: action.conversation.id,
        title: action.conversation.title,
        messages: action.conversation.messages,
        notes: { ...state.notes, [action.conversation.id]: withoutPersisted(state.notes[action.conversation.id], action.conversation.messages) },
        closed: action.conversation.closed === true,
        away: action.conversation.away === true,
        loading: false,
        stamp: action.stamp ?? null,
        following: action.following ?? null,
        telegramNotice: Object.fromEntries(Object.entries(state.telegramNotice).filter(([id]) => id !== action.conversation.id)),
        unseen: state.unseen.filter((id) => id !== action.conversation.id),
        streaming: "",
        liveTools: [],
        error: null,
      };
    case "reset-current":
      return { ...state, currentId: null, title: "", messages: [], streaming: "", liveTools: [], error: null, closed: false, away: false, loading: false, stamp: null, following: null };
    case "sent":
      return {
        ...state,
        error: null,
        pending: [],
        attachNotice: null,
        messages: [...state.messages, { role: "user", blocks: [{ type: "text", text: action.text }] }],
      };
    case "renamed":
      return {
        ...state,
        title: action.id === state.currentId ? action.title : state.title,
        conversations: state.conversations.map((c) => (c.id === action.id ? { ...c, title: action.title } : c)),
      };
    case "removed":
      return {
        ...state,
        pins: state.pins.filter((id) => id !== action.id),
        conversations: state.conversations.filter((c) => c.id !== action.id),
        permissions: state.permissions.filter((p) => p.conversationId !== action.id),
        unseen: state.unseen.filter((id) => id !== action.id),
        ...(action.id === state.currentId
          ? { currentId: null, title: "", messages: [], streaming: "", liveTools: [], error: null, closed: false, away: false, following: null }
          : {}),
      };
    case "reopened":
      return {
        ...state,
        closed: action.id === state.currentId ? false : state.closed,
        conversations: state.conversations.map((c) => (c.id === action.id ? { ...c, closed: false } : c)),
      };
    case "pins":
      return { ...state, pins: action.pins };
    case "retried":
      return {
        ...state,
        error: null,
        status: state.currentId ? { ...state.status, [state.currentId]: "idle" } : state.status,
      };
    case "engines":
      return { ...state, engines: action.engines };
    case "usage":
      return { ...state, usage: action.usage };
    case "attached": {
      const known = new Set(state.pending.map((f) => f.path));
      const merged = [...state.pending, ...action.files.filter((f) => !known.has(f.path))].slice(0, ATTACHMENT_LIMIT);
      return { ...state, pending: merged, attachNotice: action.notice };
    }
    case "detached":
      return { ...state, pending: state.pending.filter((f) => f.path !== action.path), attachNotice: null };
    case "attach-failed":
      return { ...state, attachNotice: action.message };
    case "failed":
      return { ...state, error: action.message, loading: false };
    case "permission-answered":
    case "permission-gone":
      return { ...state, permissions: state.permissions.filter((p) => p.requestId !== action.requestId) };
    case "event":
      return applyEvent(state, action.event);
  }
}

function applyEvent(state: ChatState, event: ServerEvent): ChatState {
  const current = event.conversation_id === state.currentId;
  switch (event.type) {
    case "status":
      return {
        ...state,
        status: { ...state.status, [event.conversation_id]: event.state },
        steps: event.state === "thinking" ? state.steps : without(state.steps, event.conversation_id),
        waiting: event.state === "thinking" ? state.waiting : without(state.waiting, event.conversation_id),
        streaming: current && event.state === "idle" ? "" : state.streaming,
      };
    case "text_delta":
      return current ? { ...state, streaming: state.streaming + event.text } : state;
    case "assistant_message":
      return current ? { ...state, streaming: "", messages: [...state.messages, event.message] } : state;
    case "tool_use":
      if (!current) return { ...state, steps: { ...state.steps, [event.conversation_id]: toolStep(event.name, event.input) } };
      return { ...state, steps: { ...state.steps, [event.conversation_id]: toolStep(event.name, event.input) }, liveTools: [...state.liveTools, { type: "tool_use", id: event.id, name: event.name, input: event.input }] };
    case "tool_result":
      if (!current) return state;
      return {
        ...state,
        liveTools: [
          ...state.liveTools,
          { type: "tool_result", tool_use_id: event.tool_use_id, content: event.content, is_error: event.is_error },
        ],
      };
    case "permission_request":
      if (state.permissions.some((p) => p.requestId === event.request_id)) return state;
      return {
        ...state,
        permissions: [
          ...state.permissions,
          {
            requestId: event.request_id,
            conversationId: event.conversation_id,
            toolName: event.tool_name,
            input: event.input,
            summary: event.summary,
            detail: event.detail,
            summaryTruncated: event.summary_truncated,
            requiresExpansion: event.requires_expansion,
            canPersist: event.can_persist,
            persistRules: event.persist_rules,
            persistWhere: event.persist_where,
            asker: event.asker,
          },
        ],
      };
    case "error":
      return { ...state, error: event.message, status: { ...state.status, [event.conversation_id]: "error" } };
    case "result": {
      const line = event.is_error ? undefined : event.status;
      const lines = line ? { ...state.lines, [event.conversation_id]: line } : without(state.lines, event.conversation_id);
      return event.is_error || current || state.unseen.includes(event.conversation_id)
        ? { ...state, lines }
        : { ...state, lines, unseen: [...state.unseen, event.conversation_id] };
    }
    case "permission_cancelled":
      return { ...state, permissions: state.permissions.filter((p) => p.requestId !== event.request_id) };
    case "auth_required":
      return { ...state, authRequired: true };
    case "waiting":
      return { ...state, waiting: { ...state.waiting, [event.conversation_id]: event.waiting } };
    case "phone":
      return chatReducer(state, { type: "away", id: event.conversation_id, away: event.away });
    case "telegram_notice":
      return chatReducer(state, { type: "telegram-notice", id: event.conversation_id, text: event.text });
    case "title":
      return {
        ...state,
        title: current ? event.title : state.title,
        conversations: state.conversations.map((c) => (c.id === event.conversation_id ? { ...c, title: event.title } : c)),
      };
    case "system":
      return withNote(state, event.conversation_id, event.text);
    case "usage":
      return { ...state, usage: { five_hour: event.five_hour, seven_day: event.seven_day } };
  }
}

function without<T>(map: Record<string, T>, id: string): Record<string, T> {
  if (!(id in map)) return map;
  const { [id]: _gone, ...rest } = map;
  return rest;
}

/** The notes the sidecar already kept in the conversation (they come back inside the messages), one for one. */
function withoutPersisted(notes: Note[] | undefined, messages: Message[]): Note[] {
  const kept = messages.filter((m) => m.role === "system").map((m) => m.blocks.map((b) => (b.type === "text" ? b.text : "")).join(""));
  return (notes ?? []).filter((note) => {
    const at = kept.indexOf(note.text);
    if (at < 0) return true;
    kept.splice(at, 1);
    return false;
  });
}

function withNote(state: ChatState, id: string, text: string): ChatState {
  const at = id === state.currentId ? state.messages.length : Infinity;
  return { ...state, notes: { ...state.notes, [id]: [...(state.notes[id] ?? []), { text, at }] } };
}

export const togglePinned = (pins: string[], id: string): string[] =>
  pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id];

/** Moves a pinned conversation `delta` places inside the pinned block; anything else is left alone. */
export function movePinned(pins: string[], id: string, delta: number): string[] {
  const from = pins.indexOf(id);
  if (from < 0) return pins;
  const to = Math.min(Math.max(from + delta, 0), pins.length - 1);
  if (to === from) return pins;
  const next = pins.filter((p) => p !== id);
  next.splice(to, 0, id);
  return next;
}

export type ToolEntry = { use: ToolUseBlock; result?: ToolResultBlock };

export function collectTools(messages: Message[], live: Block[]): Map<string, ToolEntry> {
  const map = new Map<string, ToolEntry>();
  const blocks = [...messages.flatMap((m) => m.blocks), ...live];
  for (const b of blocks) if (b.type === "tool_use" && !map.has(b.id)) map.set(b.id, { use: b });
  for (const b of blocks) {
    if (b.type !== "tool_result") continue;
    const entry = map.get(b.tool_use_id);
    if (entry) entry.result = b;
  }
  return map;
}

export function liveOnlyTools(messages: Message[], live: Block[]): ToolUseBlock[] {
  const persisted = new Set(
    messages.flatMap((m) => m.blocks).flatMap((b) => (b.type === "tool_use" ? [b.id] : [])),
  );
  const seen = new Set<string>();
  const out: ToolUseBlock[] = [];
  for (const b of live) {
    if (b.type !== "tool_use" || persisted.has(b.id) || seen.has(b.id)) continue;
    seen.add(b.id);
    out.push(b);
  }
  return out;
}
