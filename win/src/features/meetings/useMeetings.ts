import { useCallback, useEffect, useRef, useState } from "react";
import { useShell } from "../../shell/context";
import { createCall, MeetingsError } from "./api";
import { eventAt, eventsToday, type EventBody, type TodayEvent } from "./eventLink";
import { ensureTrayWatcher } from "./tray";
import type { Detail, Line, MeetingsState, ModelItem, Row, SettingsPayload, Sources } from "./types";

export type Toast = { text: string; tone: "info" | "error" };
export type Prep = { busy: boolean; message: string | null };

/** Where the Brain tab looks for the note it should open on arrival (the Agenda and Tarefas use the same key). */
export const BRAIN_OPEN_KEY = "wisp.brain.open";

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function useMeetings() {
  const { info, bus, fetchImpl, navigate } = useShell();
  ensureTrayWatcher(bus);
  const call = useRef(createCall(info, fetchImpl));
  call.current = createCall(info, fetchImpl);
  const [state, setState] = useState<MeetingsState | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [models, setModels] = useState<{ items: ModelItem[]; attribution: string }>({ items: [], attribution: "" });
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [todayEvents, setTodayEvents] = useState<TodayEvent[]>([]);
  const [prep, setPrep] = useState<Prep>({ busy: false, message: null });
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;
  const recording = useRef<string | null>(null);

  const fail = useCallback((error: unknown) => setToast({ text: reason(error), tone: "error" }), []);

  const loadState = useCallback(async () => setState(await call.current<MeetingsState>("GET", "/state")), []);
  const loadRows = useCallback(async () => setRows((await call.current<{ items: Row[] }>("GET", "/meetings")).items), []);
  const loadModels = useCallback(
    async () => setModels(await call.current<{ items: ModelItem[]; attribution: string }>("GET", "/models")),
    [],
  );
  const loadSettings = useCallback(async () => setSettings(await call.current<SettingsPayload>("GET", "/settings")), []);
  const loadDetail = useCallback(async (id: string | null) => {
    if (!id) return setDetail(null);
    try {
      const got = await call.current<Detail>("GET", `/meetings/${encodeURIComponent(id)}`);
      if (selectedRef.current === id) setDetail(got);
    } catch {
      if (selectedRef.current === id) setDetail(null);
    }
  }, []);
  const loadEvents = useCallback(async () => setTodayEvents(await eventsToday(info, fetchImpl, Date.now())), [info, fetchImpl]);

  useEffect(() => {
    void Promise.all([loadState(), loadRows(), loadModels(), loadSettings()]).catch(fail);
  }, [loadState, loadRows, loadModels, loadSettings, fail]);

  useEffect(
    () =>
      bus.subscribe("meetings", (event) => {
        switch (event.type) {
          case "state":
            setState(event.state as MeetingsState);
            break;
          case "transcript":
            setLines(event.lines as Line[]);
            break;
          case "meetings":
            void loadRows().catch(fail);
            void loadDetail(selectedRef.current);
            break;
          case "meeting":
            if (event.id === selectedRef.current) void loadDetail(selectedRef.current);
            break;
          case "model":
          case "models":
            void loadModels().catch(fail);
            break;
          case "notice":
            setToast({ text: String(event.message), tone: event.tone === "info" ? "info" : "error" });
            break;
          case "webhook_result":
            setToast(
              event.ok
                ? { text: `Enviei "${String(event.title ?? "a reunião")}" para ${String(event.host ?? "o webhook")}.`, tone: "info" }
                : { text: String(event.message ?? "o envio falhou"), tone: "error" },
            );
            void loadDetail(selectedRef.current);
            break;
        }
      }),
    [bus, loadRows, loadDetail, loadModels, fail],
  );

  useEffect(() => {
    if (state?.phase === "idle") setLines([]);
  }, [state?.phase]);

  // The meeting that was just recorded opens by itself when the recording ends, as on the Mac.
  useEffect(() => {
    if (!state) return;
    if (state.phase !== "idle" && state.meeting) recording.current = state.meeting;
    else if (state.phase === "idle" && recording.current) {
      setSelected(recording.current);
      recording.current = null;
    }
  }, [state]);

  useEffect(() => {
    void loadDetail(selected);
  }, [selected, loadDetail]);

  const run = useCallback(
    async <T,>(method: string, path: string, body?: unknown): Promise<T | undefined> => {
      try {
        return await call.current<T>(method, path, body ?? {});
      } catch (error) {
        if (!(error instanceof MeetingsError && path === "/record/start")) fail(error);
        return undefined;
      }
    },
    [fail],
  );

  const act = useCallback(
    async (method: string, path: string, body?: unknown) => {
      const got = await run<MeetingsState | Detail | undefined>(method, path, body);
      if (got && "phase" in got) setState(got);
      else if (got && "row" in got && selectedRef.current === got.row.id) setDetail(got);
      return got;
    },
    [run],
  );

  const prepare = useCallback(
    async (title: string, description: string, event: EventBody | null) => {
      setPrep({ busy: true, message: null });
      try {
        const got = await call.current<{ checklist: unknown[]; cancelled?: boolean }>("POST", "/copilot/prep", {
          title,
          description,
          ...(event ? { event } : {}),
        });
        setPrep({ busy: false, message: got.cancelled || got.checklist.length > 0 ? null : "O motor não sugeriu nada para esse evento." });
      } catch (error) {
        setPrep({ busy: false, message: `Não consegui preparar: ${reason(error)}` });
      }
      await loadState();
    },
    [loadState],
  );

  const openBrainPath = useCallback(
    (path: string) => {
      localStorage.setItem(BRAIN_OPEN_KEY, JSON.stringify({ path }));
      navigate("brain");
    },
    [navigate],
  );

  /** A `[[link]]` in the note: the Brain tab resolves it (and offers to create it when it does not exist), as for a link in a Brain note. */
  const openBrainLink = useCallback(
    (target: string, heading: string) => {
      localStorage.setItem(BRAIN_OPEN_KEY, JSON.stringify({ link: { target, heading } }));
      navigate("brain");
    },
    [navigate],
  );

  return {
    state,
    rows,
    lines,
    selected,
    detail,
    models,
    settings,
    toast,
    todayEvents,
    prep,
    dismissToast: () => setToast(null),
    notify: (text: string) => setToast({ text, tone: "info" }),
    select: (id: string | null) => setSelected(id),
    start: async () => {
      setSelected(null);
      const event = await eventAt(info, fetchImpl, Date.now());
      await act("POST", "/record/start", event ? { event } : {});
    },
    stop: () => act("POST", "/record/stop"),
    pause: () => act("POST", "/record/pause"),
    resume: () => act("POST", "/record/resume"),
    bookmark: () => act("POST", "/record/bookmark", {}),
    setSources: (sources: Sources) => act("PUT", "/record/sources", { sources }),
    dismissMessage: () => act("POST", "/record/message/dismiss"),
    openPermission: (action: string) => run("POST", `/permissions/${encodeURIComponent(action)}/open`),
    generateNote: (id: string) => act("POST", `/meetings/${encodeURIComponent(id)}/note`),
    cancelNote: (id: string) => act("POST", `/meetings/${encodeURIComponent(id)}/cancel`),
    improve: (id: string) => act("POST", `/meetings/${encodeURIComponent(id)}/improve`),
    retry: (id: string) => act("POST", `/meetings/${encodeURIComponent(id)}/retry`),
    saveToBrain: (id: string) => act("POST", `/meetings/${encodeURIComponent(id)}/brain`, {}),
    /** Opens the saved note in the Brain tab; a note outside the brain folder opens in Explorer instead. */
    openBrainNote: async (id: string) => {
      const got = await run<{ path: string | null }>("POST", `/meetings/${encodeURIComponent(id)}/open-brain-note`);
      if (got?.path) openBrainPath(got.path);
    },
    openBrainPath,
    openBrainLink,
    openFolder: (id: string) => act("POST", `/meetings/${encodeURIComponent(id)}/open-folder`),
    allowWebhook: async (id: string) => {
      const got = await run<{ confirm: string }>("POST", `/meetings/${encodeURIComponent(id)}/webhook/confirm`);
      if (got?.confirm) await act("POST", `/meetings/${encodeURIComponent(id)}/webhook/allow`, { confirm: got.confirm });
    },
    dismissWebhook: (id: string) => act("POST", `/meetings/${encodeURIComponent(id)}/webhook/dismiss`),
    downloadModel: async (id: string) => {
      await run("POST", `/models/${encodeURIComponent(id)}/download`);
      await loadModels();
    },
    cancelModel: async (id: string) => {
      await run("POST", `/models/${encodeURIComponent(id)}/cancel`);
      await loadModels();
    },
    putSettings: async (changes: Record<string, unknown>) => {
      const got = await run<SettingsPayload>("PUT", "/settings", changes);
      if (got) setSettings(got);
      await loadModels();
    },
    putWebhook: async (changes: Record<string, unknown>) => {
      await run("PUT", "/webhook", changes);
      await loadSettings();
    },
    revealSecret: async () => (await run<{ secret: string | null }>("GET", "/webhook/secret"))?.secret ?? null,
    setCopilot: (changes: Record<string, boolean>) => act("PUT", "/copilot", changes),
    dismissNudge: (id = "") => act("POST", "/copilot/nudge/dismiss", id ? { id } : undefined),
    prepare,
    cancelPrep: () => run("POST", "/copilot/prep/cancel"),
    loadEvents,
    toggleCheck: async (id: string, done: boolean) => {
      await run("PUT", `/copilot/checklist/${encodeURIComponent(id)}`, { done });
      await loadState();
    },
    reloadSettings: loadSettings,
    info,
    fetchImpl,
  };
}

export type Meetings = ReturnType<typeof useMeetings>;
