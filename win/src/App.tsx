import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFeatureApi } from "./api/feature";
import type { ServerEvent, TelegramView } from "./api/types";
import { NoticeCard } from "./components/NoticeCard";
import { Pill, type PillTone } from "./components/Pill";
import { requestReveal } from "./features/agenda/reveal";
import type { Choice } from "./features/agenda/types";
import { SECTION_KEY } from "./features/settings/SettingsTab";
import { noticeFor, type Notice, type NoticeTarget, type Tone } from "./notices";
import { AWAITING_APPROVAL, FAILED_TEXT, TRANSIENT_MS, bandText, resultText, toolStep } from "./pillText";
import { PillSurface } from "./PillSurface";
import { PanelShell } from "./shell/PanelShell";
import { RuntimeSetup } from "./shell/RuntimeSetup";
import { SELECTED_KEY } from "./shell/useSelectedFeature";
import { flushForQuit } from "./shell/quitFlush";
import { initialMode, listenShell, openTarget, quit, readSidecar, retrySidecar, setMode, toggleFullscreen, type ShellMode, type SidecarState } from "./shell/bridge";
import { useNoticeCenter } from "./shell/useNoticeCenter";
import { useShellSettings } from "./shell/useShellSettings";
import type { ChatDeps } from "./state/useChat";
import { usePersona } from "./state/usePersona";
import type { ChatSession } from "./shell/context";
import { useMeetingWatch } from "./useMeetingWatch";
import { useNoticeSources, useTopicNotices } from "./useNoticeSources";
import { WispSession } from "./WispSession";

const HOVER_OPEN_MS = 300;

/** The pill's own sizes: resting, widened for a line of text, or with a notice card under it. */
type Surface = "pill" | "panel" | "window";
const TONE: Record<Tone, PillTone> = { normal: "attention", warning: "busy", alert: "error" };

type Summary = { pendingPermission: boolean; thinking: boolean; failed: boolean; currentId: string | null };
const quiet: Summary = { pendingPermission: false, thinking: false, failed: false, currentId: null };

const storedTab = (): string | null => {
  try {
    return localStorage.getItem(SELECTED_KEY);
  } catch {
    return null;
  }
};
const store = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};

export function App({ deps }: { deps?: ChatDeps }) {
  const [sidecar, setSidecar] = useState<SidecarState>({ status: "preparing" });
  const [mode, setModeState] = useState<Surface>("pill");
  const [focusComposer, setFocusComposer] = useState(false);
  const [draft, setDraft] = useState("");
  const [summary, setSummary] = useState<Summary>(quiet);
  const [step, setStep] = useState<string | null>(null);
  const [transient, setTransient] = useState<string | null>(null);
  const [failedText, setFailedText] = useState<string | null>(null);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const [booted, setBooted] = useState(false);
  const [tab, setTab] = useState<string | null>(storedTab);
  const [request, setRequest] = useState<{ id: string; seq: number } | undefined>();

  const open = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const sidecarRef = useRef(sidecar);
  sidecarRef.current = sidecar;
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const openedByHover = useRef(false);
  const titles = useRef(new Map<string, string>());
  const sessionRef = useRef<Pick<ChatSession, "open" | "openTopic" | "state"> | null>(null);

  const fetchImpl = deps?.fetchImpl;
  const info = useMemo(() => (sidecar.status === "ready" ? { port: sidecar.port, token: sidecar.token } : null), [sidecar]);
  const { settings, noticeSettings, lastNoticeSettings } = useShellSettings(info, fetchImpl, mode);
  // The persona is read again whenever the mode changes and whenever the event stream (re)connects.
  const [connects, setConnects] = useState(0);
  const onOpen = useCallback(() => setConnects((n) => n + 1), []);
  const persona = usePersona(info, fetchImpl, `${mode}:${connects}`);
  const [telegram, setTelegram] = useState<TelegramView | null>(null);

  const onSummary = useCallback((s: Summary) => setSummary(s), []);

  // What the screen already shows needs no card: the open conversation, or the tasks list.
  const visible = useCallback((): NoticeTarget[] => {
    if (modeRef.current === "pill") return [];
    const followed = sessionRef.current?.state.following ?? null;
    if (tabRef.current === "conversa" && followed !== null) return [{ type: "topic", thread: followed }];
    if (tabRef.current === "conversa" && summaryRef.current.currentId) return [{ type: "conversation", id: summaryRef.current.currentId }];
    if (tabRef.current === "tasks") return [{ type: "reminders" }];
    return [];
  }, []);
  const center = useNoticeCenter({ noticeSettings, visible });
  const { prune, post } = center;

  // Opening the panel marks every notice seen; a changed screen drops the cards it makes redundant.
  useEffect(() => {
    void prune(mode !== "pill");
  }, [mode, tab, summary.currentId, prune]);

  const flash = useCallback((text: string, kind: "result" | "failed") => {
    if (fold.current) clearTimeout(fold.current);
    if (kind === "result") setTransient(text);
    else setFailedText(text);
    fold.current = setTimeout(() => {
      setTransient(null);
      setFailedText(null);
    }, TRANSIENT_MS);
  }, []);

  const onServerEvent = useCallback(
    (event: ServerEvent) => {
      if (event.type === "title") titles.current.set(event.conversation_id, event.title);
      const notice = noticeFor(event, (id) => titles.current.get(id));
      if (notice) void post(notice);
      if (event.conversation_id !== summaryRef.current.currentId) return;
      switch (event.type) {
        case "tool_use":
          setStep(toolStep(event.name, event.input));
          break;
        case "status":
          if (event.state !== "thinking") setStep(null);
          break;
        case "result": {
          setStep(null);
          setStatusLine(event.status?.trim() || null);
          if (event.is_error === true) flash(FAILED_TEXT, "failed");
          else {
            const text = resultText(event.status, event.text);
            if (text) flash(text, "result");
          }
          break;
        }
        case "error":
          setStep(null);
          flash(FAILED_TEXT, "failed");
          break;
      }
    },
    [post, flash],
  );

  const clearTimers = () => {
    if (open.current) clearTimeout(open.current);
    open.current = null;
  };

  const show = useCallback((next: Surface, byHover: boolean) => {
    clearTimers();
    openedByHover.current = next === "panel" && byHover;
    setFocusComposer(next === "panel" && !byHover);
    setModeState(next);
    if (next !== "pill") void setMode(next, !byHover);
  }, []);

  const goTo = useCallback((id: string) => {
    store(SELECTED_KEY, id);
    setTab(id);
    setRequest((r) => ({ id, seq: (r?.seq ?? 0) + 1 }));
  }, []);

  // A card was clicked: open what it is about, in the panel.
  const openNotice = useCallback(
    (notice: Notice) => {
      const target = notice.target;
      if (target.type === "conversation") {
        goTo("conversa");
        void sessionRef.current?.open(target.id);
      } else if (target.type === "topic") {
        goTo("conversa");
        const topic = sessionRef.current?.state.telegram?.topics?.find((t) => t.thread === target.thread);
        if (topic) void sessionRef.current?.openTopic(topic);
      } else if (target.type === "reminders") goTo("tasks");
      else if (target.type === "update") {
        store(SECTION_KEY, "about");
        goTo("settings");
      } else {
        if (target.type === "event") requestReveal(target.id);
        goTo("agenda");
      }
      if (modeRef.current === "pill") show("panel", false);
    },
    [goTo, show],
  );

  const takeNotice = useCallback(() => {
    const notice = center.open();
    if (notice) openNotice(notice);
    return notice !== null;
  }, [center, openNotice]);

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
      onToggle: () => {
        // With the window open the shortcut brings the window forward instead of leaving it.
        if (modeRef.current === "window") void setMode("window", true);
        else show(modeRef.current === "panel" ? "pill" : "panel", false);
      },
      onOpen: () => show("panel", false),
      onAgenda: () => {
        goTo("agenda");
        show(modeRef.current === "window" ? "window" : "panel", false);
      },
      onQuit: () => void flushForQuit().then(quit),
    }).then((fn) => (gone ? fn() : (off = fn)), () => {});
    // Rust already applied the saved mode; the page only learns it, and says nothing to Rust until then.
    void initialMode().then(
      (first) => {
        if (first === "window" && modeRef.current === "pill") setModeState("window");
        setBooted(true);
      },
      () => setBooted(true),
    );
    readSidecar().then(setSidecar, (e) => setSidecar({ status: "failed", message: String(e) }));
    return () => {
      gone = true;
      off?.();
    };
  }, [show, goTo, fetchImpl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      // Esc and the window shortcuts belong to the terminal (vim, completion, history search) while it has focus.
      const inTerminal = target?.closest("[data-terminal]") != null;
      if (e.key === "Escape") {
        // A search box with text clears itself first.
        const search = target instanceof HTMLInputElement && target.type === "search" && target.value !== "";
        if (modeRef.current === "panel" && !inTerminal && !search) show("pill", false);
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "w" && e.shiftKey) {
        e.preventDefault();
        if (modeRef.current !== "window") show("window", false);
      } else if (key === "w" && !e.shiftKey && modeRef.current === "window" && !inTerminal) {
        e.preventDefault();
        show("pill", false);
      }
    };
    const onFull = (e: KeyboardEvent) => {
      if (e.key === "F11" && modeRef.current === "window") {
        e.preventDefault();
        void toggleFullscreen();
      }
    };
    const onBlur = () => {
      if (modeRef.current === "panel" && !summaryRef.current.pendingPermission) show("pill", false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("keydown", onFull);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("keydown", onFull);
      window.removeEventListener("blur", onBlur);
    };
  }, [show]);

  // First run, like the Mac's setup window at launch: until setup is finished the app opens Ajustes by itself, once per launch.
  const askedSetup = useRef(false);
  useEffect(() => {
    if (!booted || !settings.loaded || settings.setupFinished || askedSetup.current) return;
    askedSetup.current = true;
    goTo("settings");
    if (modeRef.current === "pill") show("panel", false);
  }, [booted, settings.loaded, settings.setupFinished, goTo, show]);

  // The very first start on this PC prepares the runtime (minutes, needs internet): the setup screen opens by itself to show it.
  const askedRuntime = useRef(false);
  const preparingFresh = sidecar.status !== "ready" && sidecar.fresh === true;
  useEffect(() => {
    if (!booted || !preparingFresh || askedRuntime.current) return;
    askedRuntime.current = true;
    if (modeRef.current === "pill") show("panel", false);
  }, [booted, preparingFresh, show]);

  useMeetingWatch({ info, fetchImpl, post });
  useNoticeSources({ info, fetchImpl, post });
  const following = useCallback(() => sessionRef.current?.state.following ?? null, []);
  useTopicNotices({ info, fetchImpl, post, view: telegram, notices: lastNoticeSettings, following });

  const respond = useCallback(
    async (eventId: string, choice: Choice) => {
      const side = sidecarRef.current;
      if (side.status !== "ready") throw new Error("O Wisp ainda está preparando.");
      await createFeatureApi({ port: side.port, token: side.token }, "agenda", fetchImpl).post(`/events/${encodeURIComponent(eventId)}/rsvp`, { choice });
      center.dismiss();
    },
    [fetchImpl, center],
  );

  const join = useCallback(
    (url: string) => {
      void openTarget(url).catch(() => {});
      if (center.current) center.dismissSource(center.current.sourceId);
    },
    [center],
  );

  const shown = center.current;
  const pillShape: ShellMode = mode !== "pill" ? mode : shown ? "notice" : "pill";
  const text = mode === "pill" ? bandText({ failed: failedText, step: summary.pendingPermission ? AWAITING_APPROVAL : step, thinking: summary.thinking || summary.pendingPermission, transient, persona: persona.name }) : null;
  const surface: ShellMode = mode === "pill" && !shown && text ? "active" : pillShape;
  useEffect(() => {
    if (booted && mode === "pill") void setMode(surface, false);
  }, [surface, mode, booted]);

  if (sidecar.status !== "ready" || !info) {
    const failed = sidecar.status === "failed";
    const waiting = sidecar.status === "ready" ? ({ status: "preparing" } as const) : sidecar;
    // Opened (first run, the tray, the shortcut): the setup screen with the progress, the cause of a failure and Tentar de novo.
    if (mode !== "pill") return <RuntimeSetup state={waiting} onRetry={() => void retrySidecar()} />;
    return (
      <Pill
        label={failed ? `${sidecar.message} · Tentar de novo` : "Preparando o Wisp…"}
        tone={failed ? "error" : "busy"}
        onMouseEnter={() => {}}
        onMouseLeave={() => {}}
        onDragStart={clearTimers}
        onClick={() => {
          if (failed) void retrySidecar();
          else show("panel", false);
        }}
      />
    );
  }

  const chatStatus = (): { label: string; tone: "ok" | "busy" | "error" } => {
    if (summary.failed) return { label: "Erro", tone: "error" };
    if (!settings.loaded) return { label: "Verificando…", tone: "busy" };
    if (!settings.setupFinished) return { label: "Configuração pendente", tone: "busy" };
    return summary.thinking ? { label: "Pensando…", tone: "busy" } : { label: "Pronto", tone: "ok" };
  };

  // The dot is only for what asks for attention: an unseen notice, an approval waiting, a failure, or work in progress.
  const tone: PillTone = summary.failed
    ? "error"
    : center.unseen
      ? TONE[center.unseen]
      : summary.pendingPermission
        ? "busy"
        : summary.thinking
          ? "busy"
          : "idle";

  const card = (notice: Notice) => (
    <NoticeCard
      notice={notice}
      badge={center.queue.pending.length}
      avatarUrl={persona.avatar}
      onOpen={takeNotice}
      onDismiss={center.dismiss}
      onHover={center.hover}
      onJoin={join}
      onRespond={respond}
    />
  );

  const pillEnter = () => {
    clearTimers();
    // Resting on the pill opens the panel, unless a notice is on screen.
    if (shown) return;
    open.current = setTimeout(() => show("panel", true), HOVER_OPEN_MS);
  };

  return (
    <WispSession info={info} deps={{ ...deps, onServerEvent, onOpen }} onSummary={onSummary} personaUser={persona.user} onTelegram={setTelegram}>
      {(session, bus) => {
        sessionRef.current = session;
        return mode !== "pill" ? (
          <PanelShell
            value={{
              info,
              bus,
              fetchImpl,
              session,
              draft,
              setDraft,
              focusComposer,
            }}
            windowed={mode === "window"}
            onToggleWindow={() => show(mode === "window" ? "panel" : "window", false)}
            status={chatStatus()}
            statusLine={statusLine}
            persona={persona}
            brainAvailable={settings.brain}
            request={request}
            onTab={setTab}
            floating={shown ? card(shown) : undefined}
            onMouseEnter={() => {}}
            onMouseLeave={() => {
              // Opened by resting on the pill, the panel closes as soon as the pointer leaves it.
              if (openedByHover.current && modeRef.current === "panel") show("pill", false);
            }}
            onEngage={() => {
              openedByHover.current = false;
            }}
          />
        ) : (
          <PillSurface
            bus={bus}
            info={info}
            fetchImpl={fetchImpl}
            label={text ?? "Wisp"}
            tone={tone}
            text={text}
            avatarUrl={persona.avatar}
            arrivals={center.arrivals}
            notice={shown}
            badge={center.queue.pending.length}
            onMouseEnter={pillEnter}
            onMouseLeave={clearTimers}
            onDragStart={clearTimers}
            onClick={() => {
              if (shown) takeNotice();
              else show("panel", false);
            }}
            onNoticeHover={center.hover}
            onNoticeOpen={takeNotice}
            onNoticeDismiss={center.dismiss}
            onJoin={join}
            onRespond={respond}
          />
        );
      }}
    </WispSession>
  );
}
