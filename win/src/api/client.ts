import type {
  Conversation,
  ConversationSummary,
  EngineId,
  EngineOverview,
  FileInfo,
  Persona,
  Readiness,
  SidecarInfo,
  StageResult,
  TelegramView,
  TopicTranscript,
  UsageWindows,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The sentence the sidecar sent in the error body (`{"error": "..."}`), when there was one. */
    readonly detail?: string,
  ) {
    super(message);
  }
}

async function errorSentence(res: Response): Promise<string | undefined> {
  try {
    const body = JSON.parse(await res.text()) as { error?: unknown };
    return typeof body.error === "string" && body.error.trim() ? body.error.trim() : undefined;
  } catch {
    return undefined;
  }
}

export type WispClient = ReturnType<typeof createClient>;

export function baseUrl(info: SidecarInfo): string {
  return `http://127.0.0.1:${info.port}`;
}

export type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export function createRequester(info: SidecarInfo, fetchImpl: typeof fetch = (...a) => fetch(...a)): Requester {
  const base = baseUrl(info);

  return async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${info.token}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new ApiError(res.status, `${method} ${path} -> ${res.status}`, await errorSentence(res));
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  };
}

export function createClient(info: SidecarInfo, fetchImpl: typeof fetch = (...a) => fetch(...a)) {
  const call = createRequester(info, fetchImpl);
  const enc = encodeURIComponent;
  const auth = { Authorization: `Bearer ${info.token}` };

  async function upload(file: Blob, name: string): Promise<StageResult> {
    const res = await fetchImpl(`${baseUrl(info)}/attachments?name=${enc(name)}`, {
      method: "PUT",
      headers: { ...auth, "Content-Type": "application/octet-stream" },
      body: file,
    });
    if (!res.ok) throw new ApiError(res.status, `PUT /attachments -> ${res.status}`);
    return (await res.json()) as StageResult;
  }

  /** A photo from anywhere on this PC that the bot's deny list lets out, as the bytes the chat draws. */
  async function attachmentImage(path: string): Promise<Blob> {
    const res = await fetchImpl(`${baseUrl(info)}/files/image?path=${enc(path)}`, { headers: auth });
    if (!res.ok) throw new ApiError(res.status, `GET /files/image -> ${res.status}`);
    return res.blob();
  }

  return {
    health: () => call<unknown>("GET", "/health"),
    listConversations: async () =>
      (await call<{ items: ConversationSummary[] }>("GET", "/conversations")).items,
    createConversation: async (title?: string) =>
      (await call<{ id: string }>("POST", "/conversations", title ? { title } : {})).id,
    getConversation: (id: string) => call<Conversation>("GET", `/conversations/${enc(id)}`),
    sendMessage: (id: string, text: string, attachments: string[] = []) =>
      call<void>("POST", `/conversations/${enc(id)}/messages`, { text, attachments }),
    stop: (id: string) => call<void>("POST", `/conversations/${enc(id)}/stop`),
    answerPermission: (requestId: string, allow: boolean, message?: string, always?: boolean) =>
      call<void>("POST", `/permissions/${enc(requestId)}`, {
        allow,
        ...(message ? { message } : {}),
        ...(always ? { always: true } : {}),
      }),
    renameConversation: (id: string, title: string) =>
      call<{ id: string; title: string }>("PATCH", `/conversations/${enc(id)}`, { title }),
    deleteConversation: (id: string) => call<void>("DELETE", `/conversations/${enc(id)}`),
    reopenConversation: (id: string) => call<void>("POST", `/conversations/${enc(id)}/reopen`),
    stageAttachments: (paths: string[]) => call<StageResult>("POST", "/attachments", { paths }),
    uploadAttachment: upload,
    discardAttachment: (path: string) => call<void>("DELETE", `/attachments?path=${enc(path)}`),
    attachmentImage,
    engines: () => call<EngineOverview>("GET", "/engines"),
    setEngine: (engine: EngineId) => call<{ active: EngineId }>("PUT", "/engines/active", { engine }),
    usage: () => call<UsageWindows>("GET", "/usage"),
    persona: () => call<Persona>("GET", "/persona"),
    fileInfo: (path: string, reply = false) => call<FileInfo>("GET", `/files/info?path=${enc(path)}${reply ? "&scope=reply" : ""}`),
    readiness: (recheck = false) => call<Readiness>("GET", `/readiness${recheck ? "?recheck=1" : ""}`),
    telegram: (fresh = false) => call<TelegramView>("GET", `/telegram${fresh ? "?fresh=1" : ""}`),
    shareToTelegram: (conversationId: string) =>
      call<{ thread: number }>("POST", "/telegram/share", { conversation_id: conversationId }),
    setPhone: (conversationId: string, away: boolean) =>
      call<{ away: boolean }>("POST", "/telegram/phone", { conversation_id: conversationId, away }),
    closeTopic: (thread: number) => call<void>("POST", "/telegram/close", { thread }),
    setTopicOrder: (order: number[]) => call<{ order: number[] }>("PUT", "/telegram/order", { order }),
    topicTranscript: (thread: number, since?: number) =>
      call<TopicTranscript>("GET", `/telegram/topics/${thread}${since === undefined ? "" : `?since=${since}`}`),
    adoptTopic: async (thread: number) => (await call<{ id: string }>("POST", `/telegram/topics/${thread}/adopt`)).id,
    pins: async () => (await call<{ pins: string[] }>("GET", "/api/settings/pins")).pins,
    setPins: async (pins: string[]) => (await call<{ pins: string[] }>("PUT", "/api/settings/pins", { pins })).pins,
  };
}
