import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFeatureApi } from "./api/feature";
import type { ServerEvent } from "./api/types";
import { Pill, type PillTone } from "./components/Pill";
import { NOTICE_MS, allows, noticeFor, offer, type Notice, type NoticeSettings } from "./notices";
import { PanelShell } from "./shell/PanelShell";
import { SELECTED_KEY } from "./shell/useSelectedFeature";
import { listenShell, openTarget, quit, readSidecar, setMode, type ShellMode, type SidecarState } from "./shell/bridge";
import type { ChatDeps } from "./state/useChat";
import { useMeetingWatch } from "./useMeetingWatch";
import { WispSession } from "./WispSession";

const HOVER_OPEN_MS = 300;
const LEAVE_COLLAPSE_MS = 600;

export function App({ deps }: { deps?: ChatDeps }) {
  const [sidecar, setSidecar] = useState<SidecarState>({ status: "preparing" });
  const [mode, setModeState] = useState<ShellMode>("pill");
  const [focusComposer, setFocusComposer] = useState(false);
  const [draft, setDraft] = useState("");
  const [pendingPermission, setPendingPermission] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);

  const open = useRef<ReturnType<typeof setTimeout> | null>(null);
  const close = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const sidecarRef = useRef(sidecar);
  sidecarRef.current = sidecar;
  const titles = useRef(new Map<string, string>());
  const blockedRef = useRef(false);
  blockedRef.current = draft.trim() !== "" || pendingPermission;

  const onSummary = useCallback((s: { pendingPermission: boolean; thinking: boolean }) => {
    setPendingPermission(s.pendingPermission);
    setThinking(s.thinking);
  }, []);

  const fetchImpl = deps?.fetchImpl;

  // A notice that arrives while only the pill is showing queues up, if Ajustes lets it.
  const postNotice = useCallback(
    (notice: Notice) => {
      const side = sidecarRef.current;
      if (modeRef.current !== "pill" || side.status !== "ready") return;
      void createFeatureApi({ port: side.port, token: side.token }, "settings", fetchImpl)
        .get<{ notices: NoticeSettings }>("/state")
        .then(
          (state) => state.notices,
          () => null,
        )
        .then((settings) => {
          if (settings && !allows(settings, notice.kind)) return;
          if (modeRef.current === "pill") setNotices((queue) => offer(queue, notice));
        });
    },
    [fetchImpl],
  );

  // A reply or an approval becomes a notice.
  const onServerEvent = useCallback(
    (event: ServerEvent) => {
      if (event.type === "title") titles.current.set(event.conversation_id, event.title);
      const notice = noticeFor(event, (id) => titles.current.get(id));
      if (notice) postNotice(notice);
    },
    [postNotice],
  );

  const shown = notices[0];
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setNotices((queue) => queue.slice(1)), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  const clearTimers = () => {
    if (open.current) clearTimeout(open.current);
    if (close.current) clearTimeout(close.current);
    open.current = close.current = null;
  };

  const show = useCallback((next: ShellMode, byHover: boolean) => {
    clearTimers();
    if (next !== "pill") setNotices([]);
    setFocusComposer(next === "panel" && !byHover);
    setModeState(next);
    void setMode(next, next !== "pill" && !byHover);
  }, []);

  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void listenShell({
      onClose: () => modeRef.current === "window" && show("pill", false),
      onBookmark: () => {
        const side = sidecarRef.current;
        if (side.status !== "ready") return;
        void createFeatureApi({ port: side.port, token: side.token }, "meetings", fetchImpl)
          .post("/record/bookmark", {})
          .catch(() => {});
      },
      onSidecar: setSidecar,
      onToggle: () => show(modeRef.current === "panel" ? "pill" : "panel", false),
      onOpen: () => show("panel", false),
    }).then((fn) => (gone ? fn() : (off = fn)), () => {});
    readSidecar().then(setSidecar, (e) => setSidecar({ status: "failed", message: String(e) }));
    return () => {
      gone = true;
      off?.();
    };
  }, [show, fetchImpl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Esc belongs to the terminal (vim, completion, history search) while it has focus.
      const inTerminal = e.target instanceof Element && e.target.closest("[data-terminal]") !== null;
      if (e.key === "Escape" && modeRef.current === "panel" && !inTerminal) show("pill", false);
    };
    const onBlur = () => {
      if (modeRef.current === "panel" && !pendingPermission) show("pill", false);
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [show, pendingPermission]);

  const pillEnter = () => {
    clearTimers();
    open.current = setTimeout(() => show("panel", true), HOVER_OPEN_MS);
  };
  const pillLeave = () => clearTimers();
  const panelEnter = () => {
    if (close.current) clearTimeout(close.current);
    close.current = null;
  };
  const panelLeave = () => {
    if (modeRef.current === "window") return;
    const typing = document.activeElement instanceof HTMLTextAreaElement;
    if (blockedRef.current || typing) return;
    close.current = setTimeout(() => show("pill", false), LEAVE_COLLAPSE_MS);
  };

  const info = useMemo(
    () => (sidecar.status === "ready" ? { port: sidecar.port, token: sidecar.token } : null),
    [sidecar],
  );

  useMeetingWatch({ info, fetchImpl, canPost: () => modeRef.current === "pill", post: postNotice });

  if (sidecar.status !== "ready" || !info) {
    const failed = sidecar.status === "failed";
    return (
      <Pill
        label={failed ? sidecar.message : "Preparando o Wisp…"}
        tone={failed ? "error" : "busy"}
        onMouseEnter={() => {}}
        onMouseLeave={() => {}}
        onDragStart={clearTimers}
        onClick={() => {
          if (failed) void quit();
        }}
      />
    );
  }

  const chatStatus = (s: { error: string | null }, busy: boolean) =>
    s.error ? ({ label: "Erro", tone: "error" } as const) : busy ? ({ label: "Pensando…", tone: "busy" } as const) : ({ label: "Pronto", tone: "ok" } as const);

  const tone: PillTone = shown || pendingPermission ? "attention" : thinking ? "busy" : "idle";
  const noticeText = shown ? `${shown.title} · ${shown.preview}` : undefined;
  const label = noticeText ?? (pendingPermission ? "Esperando tua aprovação" : thinking ? "Pensando…" : "Wisp");

  return (
    <WispSession
      info={info}
      deps={{ ...deps, onServerEvent }}
      onSummary={onSummary}
    >
      {(session, bus) =>
        mode !== "pill" ? (
          <PanelShell
            value={{
              info,
              bus,
              fetchImpl: deps?.fetchImpl,
              session,
              draft,
              setDraft,
              focusComposer,
            }}
            windowed={mode === "window"}
            onToggleWindow={() => show(mode === "window" ? "panel" : "window", false)}
            status={chatStatus(session.state, thinking)}
            onMouseEnter={panelEnter}
            onMouseLeave={panelLeave}
          />
        ) : (
          <Pill
            label={label}
            tone={tone}
            hint={noticeText}
            action={
              shown?.joinUrl
                ? {
                    label: "Entrar",
                    onClick: () => {
                      void openTarget(shown.joinUrl!).catch(() => {});
                      setNotices((queue) => queue.filter((n) => n.sourceId !== shown.sourceId));
                    },
                  }
                : undefined
            }
            onMouseEnter={pillEnter}
            onMouseLeave={pillLeave}
            onDragStart={clearTimers}
            onClick={() => {
              if (shown?.conversationId) {
                try {
                  localStorage.setItem(SELECTED_KEY, "conversa");
                } catch {}
                void session.open(shown.conversationId);
              } else if (shown?.kind === "meeting") {
                try {
                  localStorage.setItem(SELECTED_KEY, "agenda");
                } catch {}
              }
              show("panel", false);
            }}
          />
        )
      }
    </WispSession>
  );
}
