import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { ApiError, createClient } from "../api/client";
import { connectEvents } from "../api/events";
import type { EngineId, FeatureEvent, ServerEvent, SidecarInfo, TelegramTopic } from "../api/types";
import { composeAttachments } from "./attachments";
import { ATTACHMENT_LIMIT, chatReducer, initialChat, movePinned, togglePinned, topicId, topicOf } from "./chat";
import { applyDrag } from "./topics";

export type ChatDeps = {
  fetchImpl?: typeof fetch;
  createSource?: (url: string) => EventSource;
  onFeatureEvent?: (event: FeatureEvent) => void;
  /** Every chat event as it arrives, for things that live outside the chat state (the pill's notices). */
  onServerEvent?: (event: ServerEvent) => void;
  /** The event stream (re)connected, for things that read again then (the persona). */
  onOpen?: () => void;
  /** How the persona calls the user, from the app's one persona read; goes into the text written for attachments. */
  personaUser?: string;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const refusedAll = "Não consegui preparar o anexo";
export const TELEGRAM_REFRESH_MS = 30_000;
export const FOLLOW_MS = 3_000;

export function useChat(info: SidecarInfo, deps: ChatDeps = {}) {
  const [state, dispatch] = useReducer(chatReducer, initialChat);
  const client = useMemo(() => createClient(info, deps.fetchImpl), [info, deps.fetchImpl]);
  const stateRef = useRef(state);
  stateRef.current = state;
  const currentRef = useRef<string | null>(null);
  currentRef.current = state.currentId;
  const pendingRef = useRef(state.pending);
  pendingRef.current = state.pending;
  const pinsRef = useRef(state.pins);
  pinsRef.current = state.pins;
  const images = useRef(new Map<string, Promise<string>>());

  const readinessBlocks = useRef(false);
  readinessBlocks.current = state.readiness?.blocks === true;

  const guard = useCallback(async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (e) {
      dispatch({ type: "failed", message: message(e) });
    }
  }, []);

  const wantedPins = useRef<string[] | null>(null);
  const sentPins = useRef<string[] | null>(null);
  const flushing = useRef(false);
  const knownIds = useRef<Set<string> | null>(null);
  const pinsLoaded = useRef(false);

  // One PUT at a time; whatever was asked for last is sent after the one in flight, and a failure
  // only reloads the server's list when nothing newer was asked for in the meantime.
  const flushPins = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      while (wantedPins.current && wantedPins.current.join("\n") !== (sentPins.current ?? []).join("\n")) {
        const batch = wantedPins.current;
        try {
          await client.setPins(batch);
          sentPins.current = batch;
        } catch (e) {
          dispatch({ type: "failed", message: message(e) });
          if (wantedPins.current === batch) {
            wantedPins.current = null;
            const server = await client.pins().catch(() => null);
            if (server && wantedPins.current === null) {
              sentPins.current = server;
              pinsRef.current = server;
              dispatch({ type: "pins", pins: server });
            }
          }
        }
      }
      wantedPins.current = null;
    } finally {
      flushing.current = false;
    }
  }, [client]);

  const savePins = useCallback(
    (pins: string[]) => {
      pinsRef.current = pins;
      wantedPins.current = pins;
      dispatch({ type: "pins", pins });
      void flushPins();
    },
    [flushPins],
  );

  const pruneStalePins = useCallback(() => {
    const ids = knownIds.current;
    if (!ids || !pinsLoaded.current) return;
    const kept = pinsRef.current.filter((id) => ids.has(id));
    if (kept.length !== pinsRef.current.length) savePins(kept);
  }, [savePins]);

  const refreshList = useCallback(
    () =>
      guard(async () => {
        const items = await client.listConversations();
        knownIds.current = new Set(items.map((c) => c.id));
        dispatch({ type: "list", items });
        pruneStalePins();
      }),
    [client, guard, pruneStalePins],
  );

  const open = useCallback(
    (id: string, following: number | null = null) =>
      guard(async () => {
        dispatch({ type: "opening" });
        const conversation = await client.getConversation(id);
        dispatch({ type: "opened", conversation, following });
      }),
    [client, guard],
  );

  const followingRef = useRef<number | null>(null);
  followingRef.current = state.following;
  const stampRef = useRef<number | null>(null);
  stampRef.current = state.stamp;
  const telegramRef = useRef(state.telegram);
  telegramRef.current = state.telegram;
  const personaUser = useRef("");
  personaUser.current = deps.personaUser ?? "";
  const onOpenRef = useRef(deps.onOpen);
  onOpenRef.current = deps.onOpen;
  const refreshReadiness = useCallback(
    (recheck = false) => client.readiness(recheck).then((readiness) => dispatch({ type: "readiness", readiness }), () => undefined),
    [client],
  );

  const refreshTelegram = useCallback(
    (fresh = false) => client.telegram(fresh).then((view) => dispatch({ type: "telegram", view }), () => undefined),
    [client],
  );

  const refreshPins = useCallback(
    () =>
      client.pins().then(
        (pins) => {
          if (flushing.current || wantedPins.current) return;
          pinsLoaded.current = true;
          sentPins.current = pins;
          pinsRef.current = pins;
          dispatch({ type: "pins", pins });
          pruneStalePins();
        },
        () => undefined,
      ),
    [client, pruneStalePins],
  );

  const refreshUsage = useCallback(
    () => client.usage().then((usage) => dispatch({ type: "usage", usage }), () => undefined),
    [client],
  );

  useEffect(
    () =>
      connectEvents({
        info,
        createSource: deps.createSource,
        onFeatureEvent: deps.onFeatureEvent,
        onEvent: (event) => {
          dispatch({ type: "event", event });
          deps.onServerEvent?.(event);
          if (event.type === "auth_required") void refreshReadiness();
          if (event.type === "status" && event.state === "idle") {
            void refreshList();
            if (event.conversation_id === currentRef.current) void open(event.conversation_id, followingRef.current);
          }
        },
        onOpen: () => {
          onOpenRef.current?.();
          void refreshList();
          void refreshUsage();
          void refreshPins();
          void refreshReadiness();
          void refreshTelegram();
          if (currentRef.current && topicOf(currentRef.current) === null) void open(currentRef.current, followingRef.current);
        },
      }),
    [info, deps.createSource, deps.onFeatureEvent, deps.onServerEvent, refreshList, refreshUsage, refreshPins, refreshReadiness, refreshTelegram, open],
  );

  // The Telegram list is read again every 30 s, as the Mac does.
  useEffect(() => {
    const timer = setInterval(() => {
      if (telegramRef.current?.enabled) void refreshTelegram();
    }, TELEGRAM_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshTelegram]);

  // A followed topic is re-read while nothing is running here: what the phone says shows up on its own.
  const idle = state.currentId === null || state.status[state.currentId] !== "thinking";
  useEffect(() => {
    const thread = state.following;
    if (thread === null || !idle) return;
    const timer = setInterval(() => {
      void client.topicTranscript(thread, stampRef.current ?? undefined).then((read) => {
        if (!read.unchanged && read.messages) dispatch({ type: "topic-read", thread, messages: read.messages, stamp: read.stamp });
      }, () => undefined);
    }, FOLLOW_MS);
    return () => clearInterval(timer);
  }, [client, state.following, idle]);

  const send = useCallback(
    (text: string) =>
      guard(async () => {
        const files = pendingRef.current;
        if (!text.trim() && files.length === 0) return;
        if (readinessBlocks.current) return;
        let id = currentRef.current;
        const thread = topicOf(id);
        if (thread !== null) {
          // A topic with no conversation here gets one that resumes its session, on the first message.
          id = await client.adoptTopic(thread);
          dispatch({ type: "opened", conversation: await client.getConversation(id), following: thread });
        } else if (!id) {
          id = await client.createConversation();
          dispatch({ type: "opened", conversation: { id, title: "", messages: [] } });
        }
        dispatch({
          type: "sent",
          text: files.length > 0 ? composeAttachments(files, text, undefined, personaUser.current || undefined) : text,
        });
        try {
          await client.sendMessage(id, text, files.map((f) => f.path));
        } catch (e) {
          if (files.length > 0) dispatch({ type: "attached", files, notice: null });
          throw e;
        }
        void refreshList();
      }),
    [client, guard, refreshList],
  );

  const stop = useCallback(
    () => guard(async () => void (currentRef.current && (await client.stop(currentRef.current)))),
    [client, guard],
  );

  const answer = useCallback(
    (requestId: string, allow: boolean, note?: string, always?: boolean) =>
      (async () => {
        try {
          await client.answerPermission(requestId, allow, note, always);
          dispatch({ type: "permission-answered", requestId });
        } catch (e) {
          // Only a request that died with its session (404/409) loses its card; any other error keeps it to retry.
          if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 409)) {
            dispatch({ type: "failed", message: message(e) });
            return;
          }
          const conversationId = stateRef.current.permissions.find((p) => p.requestId === requestId)?.conversationId;
          const asker = stateRef.current.permissions.find((p) => p.requestId === requestId)?.asker ?? "Claude";
          dispatch({ type: "permission-gone", requestId });
          if (conversationId) {
            dispatch({ type: "note", id: conversationId, text: `não consegui responder ao ${asker.toLowerCase()}: a sessão acabou` });
          } else dispatch({ type: "failed", message: message(e) });
        }
      })(),
    [client],
  );

  const rename = useCallback(
    (id: string, title: string) =>
      guard(async () => {
        const done = await client.renameConversation(id, title);
        dispatch({ type: "renamed", id, title: done.title });
      }),
    [client, guard],
  );

  const remove = useCallback(
    (id: string) =>
      guard(async () => {
        await client.deleteConversation(id);
        dispatch({ type: "removed", id });
        if (pinsRef.current.includes(id)) savePins(pinsRef.current.filter((p) => p !== id));
      }),
    [client, guard, savePins],
  );

  const reopen = useCallback(
    (id: string) =>
      guard(async () => {
        await client.reopenConversation(id);
        dispatch({ type: "reopened", id });
      }),
    [client, guard],
  );

  const togglePin = useCallback((id: string) => savePins(togglePinned(pinsRef.current, id)), [savePins]);

  const movePin = useCallback((id: string, delta: number) => savePins(movePinned(pinsRef.current, id, delta)), [savePins]);

  /** "Retomar": drops the failed state so the next message starts a fresh run, then re-reads the conversation. */
  const retry = useCallback(() => {
    dispatch({ type: "retried" });
    if (currentRef.current) void open(currentRef.current);
  }, [open]);

  const room = () => ATTACHMENT_LIMIT - pendingRef.current.length;

  const attachPaths = useCallback(
    (paths: string[]) =>
      guard(async () => {
        const take = paths.slice(0, Math.max(0, room()));
        if (take.length === 0) return;
        try {
          const staged = await client.stageAttachments(take);
          dispatch({ type: "attached", files: staged.files, notice: staged.notice });
        } catch (e) {
          dispatch({ type: "attach-failed", message: `${refusedAll}: ${message(e)}` });
        }
      }),
    [client, guard],
  );

  const attachFiles = useCallback(
    (files: File[]) =>
      guard(async () => {
        for (const file of files.slice(0, Math.max(0, room()))) {
          try {
            const staged = await client.uploadAttachment(file, file.name || "arquivo");
            dispatch({ type: "attached", files: staged.files, notice: staged.notice });
          } catch (e) {
            dispatch({ type: "attach-failed", message: `${refusedAll}: ${message(e)}` });
          }
        }
      }),
    [client, guard],
  );

  const detach = useCallback(
    (path: string) => {
      dispatch({ type: "detached", path });
      void client.discardAttachment(path).catch(() => undefined);
    },
    [client],
  );

  const imageUrl = useCallback(
    (path: string) => {
      let url = images.current.get(path);
      if (!url) {
        url = client.attachmentImage(path).then((blob) => URL.createObjectURL(blob));
        url.catch(() => images.current.delete(path));
        images.current.set(path, url);
      }
      return url;
    },
    [client],
  );

  const fileInfo = useCallback((path: string, reply: boolean) => client.fileInfo(path, reply), [client]);

  const refreshEngines = useCallback(
    () => client.engines().then((engines) => dispatch({ type: "engines", engines }), () => undefined),
    [client],
  );

  const chooseEngine = useCallback(
    (engine: EngineId) =>
      guard(async () => {
        await client.setEngine(engine);
        dispatch({ type: "engines", engines: await client.engines() });
        void refreshReadiness();
      }),
    [client, guard, refreshReadiness],
  );

  /** "Verificar de novo": asks the sidecar again (login included) and retries a failed turn once it is fine. */
  const recheck = useCallback(async () => {
    const readiness = await client.readiness(true).catch(() => null);
    if (!readiness) return;
    dispatch({ type: "readiness", readiness });
    if (!readiness.blocks && stateRef.current.error) dispatch({ type: "retried" });
  }, [client]);

  const openTopic = useCallback(
    (topic: TelegramTopic) =>
      guard(async () => {
        if (topic.conversation_id) {
          await open(topic.conversation_id, topic.thread);
          return;
        }
        dispatch({ type: "opening" });
        const read = await client.topicTranscript(topic.thread);
        dispatch({ type: "topic-opened", thread: topic.thread, title: read.title ?? topic.name, messages: read.messages ?? [], stamp: read.stamp });
      }),
    [client, guard, open],
  );

  const telegramFailure = useCallback(
    (id: string, e: unknown) =>
      dispatch({ type: "telegram-notice", id, text: e instanceof ApiError && e.detail ? e.detail : message(e) }),
    [],
  );

  const sharing = useRef<string | null>(null);
  const [, bump] = useReducer((n: number) => n + 1, 0);

  const withSharing = useCallback(
    async (id: string, job: () => Promise<void>) => {
      if (sharing.current) return;
      sharing.current = id;
      bump();
      dispatch({ type: "telegram-notice", id, text: null });
      try {
        await job();
      } catch (e) {
        telegramFailure(id, e);
      } finally {
        sharing.current = null;
        bump();
      }
    },
    [telegramFailure],
  );

  const shareToTelegram = useCallback(
    (id: string) =>
      withSharing(id, async () => {
        await client.shareToTelegram(id);
        await refreshTelegram(true);
      }),
    [client, withSharing, refreshTelegram],
  );

  const continueOnPhone = useCallback(
    (id: string) =>
      withSharing(id, async () => {
        await client.setPhone(id, true);
        dispatch({ type: "away", id, away: true });
        await refreshTelegram(true);
      }),
    [client, withSharing, refreshTelegram],
  );

  const returnToDesktop = useCallback(
    (id: string) =>
      withSharing(id, async () => {
        await client.setPhone(id, false);
        dispatch({ type: "away", id, away: false });
      }),
    [client, withSharing],
  );

  const closingTopics = useRef(new Set<number>());
  const closeTopic = useCallback(
    async (thread: number) => {
      if (closingTopics.current.has(thread)) return;
      closingTopics.current.add(thread);
      bump();
      try {
        await client.closeTopic(thread);
        if (stateRef.current.currentId === topicId(thread)) dispatch({ type: "reset-current" });
      } catch (e) {
        dispatch({ type: "failed", message: e instanceof ApiError && e.detail ? e.detail : message(e) });
      } finally {
        closingTopics.current.delete(thread);
        bump();
      }
      await refreshTelegram(true);
      void refreshList();
    },
    [client, refreshTelegram, refreshList],
  );

  /** A drag over the shown Telegram rows: a new saved order or a new pin order, never both. */
  const dragTopics = useCallback(
    (shown: number[], final: number[], pinnedCount: number) => {
      const saved = telegramRef.current?.topics?.map((t) => t.thread) ?? [];
      const result = applyDrag(shown, final, pinnedCount, saved, pinsRef.current);
      if (!result) return;
      if (result.pins.join("\n") !== pinsRef.current.join("\n")) savePins(result.pins);
      else {
        const next = telegramRef.current;
        if (next?.topics) {
          const byThread = new Map(next.topics.map((t) => [t.thread, t]));
          dispatch({ type: "telegram", view: { ...next, topics: result.order.map((n) => byThread.get(n)).filter((t): t is TelegramTopic => !!t) } });
        }
        void client.setTopicOrder(result.order).catch(() => undefined);
      }
    },
    [client, savePins],
  );

  const newConversation = useCallback(() => {
    // A send right after this (Início on a closed conversation) must already see no current one.
    currentRef.current = null;
    dispatch({ type: "reset-current" });
  }, []);

  return {
    state,
    open,
    send,
    stop,
    answer,
    newConversation,
    rename,
    remove,
    reopen,
    retry,
    togglePin,
    movePin,
    attachPaths,
    attachFiles,
    detach,
    imageUrl,
    refreshEngines,
    chooseEngine,
    recheck,
    refreshReadiness,
    fileInfo,
    openTopic,
    shareToTelegram,
    continueOnPhone,
    returnToDesktop,
    closeTopic,
    dragTopics,
    refreshTelegram,
    sharingId: sharing.current,
    closingTopics: closingTopics.current,
  };
}
