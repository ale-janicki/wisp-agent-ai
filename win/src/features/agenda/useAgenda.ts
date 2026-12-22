/** The Agenda's state and actions (the Mac's CalendarModel): what is loaded, what is selected, and every write with its undo. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFeatureEvents } from "../../shell/context";
import { useOpenExternal, copyText } from "../home/external";
import type { useRichApi } from "../home/richApi";
import { DEFAULT_COLOR, addDays, monthWindow, isWritable, matches, parseEvent, rangeFor, startOfDay, weekStart, SCHEDULE_DAYS, type CalEvent } from "./calendar";
import { availabilityText, busyIntervals, freeSlots, merged, type Interval } from "./availability";
import { createBody, editBody, isEmpty, type Draft, type Form } from "./form";
import { UndoStack } from "./undo";
import type { ApiEvent, CalendarInfo, Choice, Prefs, Quick, Reminder, RemindersState, Scope, ViewMode } from "./types";
import { move as moveSpan, resizeEnd, resizeStart, sameSpan } from "./gridMath";

type Api = ReturnType<typeof useRichApi>;
type Fields = Record<string, unknown>;

export type Detail = { kind: "event"; event: CalEvent } | { kind: "draft"; draft: Draft };
export type PendingScope = { event: CalEvent; action: { type: "edit"; body: Fields } | { type: "delete" } };

const MODE_KEY = "wisp.agenda.mode";
const SEARCH_REACH_DAYS = 365;
const UPCOMING_BEFORE_MS = 3_600_000;
const UPCOMING_AHEAD_MS = 48 * 3_600_000;
const REFRESH_MS = 120_000;
const SCHEDULE_STEP = 30;
const SCHEDULE_CAP = 365;

export const DEFAULT_PREFS: Prefs = {
  mode: "week",
  hidden_calendars: [],
  secondary_zones: [],
  working_days: [1, 2, 3, 4, 5],
  work_start: 540,
  work_end: 1080,
  availability_language: "pt",
  alert_lead_minutes: 1,
  early_alert_minutes: 10,
  meeting_alerts: true,
  menu_bar_next: true,
  show_sidebar: false,
  hide_titles_in_alerts: false,
};

/** What the sidecar sent, over the defaults; anything that is not the preferences leaves them as they were. */
const merge = (sent: Partial<Prefs> | null | undefined, previous: Prefs = DEFAULT_PREFS): Prefs => (sent && Array.isArray(sent.hidden_calendars) ? { ...DEFAULT_PREFS, ...sent } : previous);

function savedMode(): ViewMode {
  try {
    const value = localStorage.getItem(MODE_KEY);
    return value === "day" || value === "week" || value === "month" || value === "schedule" ? value : "week";
  } catch {
    return "week";
  }
}

const message = (error: unknown, fallback: string): string => (error instanceof Error && error.message ? error.message : fallback);
const enc = encodeURIComponent;
const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** The next timed meeting with a link that has not ended, among events within the next 48 hours. */
export function nextWithLink(events: CalEvent[], now: number): CalEvent | null {
  return (
    events
      .filter((e) => !e.all_day && !e.declined && !e.cancelled && e.meeting && e.end.getTime() > now && e.start.getTime() - now <= UPCOMING_AHEAD_MS)
      .sort((a, b) => a.start.getTime() - b.start.getTime())[0] ?? null
  );
}

export function useAgenda(api: Api, meetings: Api, now: () => Date, connected: boolean) {
  const openExternal = useOpenExternal();
  const [prefs, setPrefs] = useState<Prefs>(() => ({ ...DEFAULT_PREFS, mode: savedMode() }));
  const [calendars, setCalendars] = useState<CalendarInfo[]>([]);
  // In week mode the anchor is the first visible day (the grid scrolls through days); it starts on the week's first day.
  const [anchor, setAnchorRaw] = useState(() => (savedMode() === "week" ? weekStart(now()) : startOfDay(now())));
  // Month mode scrolls through weeks: the first week in view once the scroll settled (null: the week of the anchor), and a counter that sends the view back to the anchor.
  const [monthTop, setMonthTop] = useState<Date | null>(null);
  const [jump, setJump] = useState(0);
  /** Navigation (arrows, Hoje, a typed date): the view goes to the new anchor, so what the scroll last reported no longer holds. */
  const setAnchor = useCallback((next: Date | ((d: Date) => Date)) => {
    setMonthTop(null);
    setAnchorRaw(next);
  }, []);
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pendingScope, setPendingScope] = useState<PendingScope | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CalEvent | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPool, setSearchPool] = useState<CalEvent[]>([]);
  const [availabilityOn, setAvailabilityOn] = useState(false);
  const [slots, setSlots] = useState<Interval[]>([]);
  const [reminders, setReminders] = useState<RemindersState>({ access: "granted", items: [] });
  const [remindersBusy, setRemindersBusy] = useState(false);
  const [upcoming, setUpcoming] = useState<CalEvent | null>(null);
  const [scheduleBefore, setScheduleBefore] = useState(0);
  const [scheduleAfter, setScheduleAfter] = useState(SCHEDULE_DAYS);
  const [tick, setTick] = useState(0);
  // A background refresh bumps `poll`: events, calendars and upcoming reload. It keeps the current events on screen (no loading state, no error banner),
  // and never starts while a read or a write is in flight.
  const [poll, setPoll] = useState(0);
  const quiet = useRef(false);
  const inflight = useRef(false);
  const requests = useRef(0);
  const writes = useRef(0);
  const [canUndo, setCanUndo] = useState(false);
  // The recording folder linked to each event the sidecar was asked about (null: none); the sidecar keeps the link, this is only a cache.
  const [recordings, setRecordings] = useState<Record<string, string | null>>({});

  const mode = prefs.mode;
  const hiddenKey = prefs.hidden_calendars.join("\n");

  // --- writing, with undo ------------------------------------------------------------------------------------------------
  const undo = useMemo(
    () =>
      new UndoStack({
        create: (body) => api.post<ApiEvent>("/events", body),
        update: (id, body, scope) => api.patch<ApiEvent>(`/events/${enc(id)}`, { ...body, scope }),
        remove: async (id, scope) => void (await api.delete(`/events/${enc(id)}?scope=${scope}`)),
        master: async (event) => {
          const id = event.recurring_event_id;
          return id ? parseEvent(await api.get<ApiEvent>(`/events/${enc(id)}`)) : null;
        },
      }),
    [api],
  );

  const reload = useCallback(() => setTick((n) => n + 1), []);
  const say = useCallback((text: string) => setToast(text), []);
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  // --- preferences and calendars -----------------------------------------------------------------------------------------
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    api.get<Prefs>("/prefs").then((p) => alive && setPrefs((prev) => merge(p, prev))).catch(() => {});
    return () => {
      alive = false;
    };
  }, [api, connected]);

  const savePrefs = useCallback(
    (change: Partial<Prefs>) => {
      setPrefs((p) => ({ ...p, ...change }));
      if (change.mode) {
        try {
          localStorage.setItem(MODE_KEY, change.mode);
        } catch {
          // The server keeps it too.
        }
      }
      api.put<Prefs>("/prefs", change).then((p) => setPrefs((prev) => merge(p, prev))).catch(() => {});
    },
    [api],
  );

  const loadCalendars = useCallback(async () => {
    try {
      const r = await api.get<{ items: CalendarInfo[] }>("/calendars");
      setCalendars(r.items);
    } catch {
      // The events read reports the problem.
    }
  }, [api]);
  useEffect(() => {
    if (connected) void loadCalendars();
  }, [connected, loadCalendars, tick, poll]);

  const calendarOf = useCallback((e: { calendar_id?: string }) => calendars.find((c) => c.id === e.calendar_id), [calendars]);
  const colorOf = useCallback((e: { calendar_id?: string }) => calendarOf(e)?.color ?? DEFAULT_COLOR, [calendarOf]);
  const writableCalendars = useMemo(() => calendars.filter((c) => c.writable), [calendars]);
  const defaultCalendar = useCallback((): string | null => {
    const hidden = new Set(prefs.hidden_calendars);
    const pool = writableCalendars.filter((c) => !hidden.has(c.id));
    return (pool.find((c) => c.primary) ?? pool[0] ?? null)?.id ?? null;
  }, [writableCalendars, prefs.hidden_calendars]);

  const setCalendarVisible = useCallback(
    (ids: string[], visible: boolean) => {
      const hidden = new Set(prefs.hidden_calendars);
      for (const id of ids) (visible ? hidden.delete(id) : hidden.add(id));
      savePrefs({ hidden_calendars: [...hidden] });
      setCalendars((list) => list.map((c) => (ids.includes(c.id) ? { ...c, visible } : c)));
    },
    [prefs.hidden_calendars, savePrefs],
  );

  // --- reading events ----------------------------------------------------------------------------------------------------
  const range = useMemo(() => {
    if (mode === "schedule") return { start: addDays(startOfDay(anchor), -scheduleBefore), end: addDays(startOfDay(anchor), scheduleAfter) };
    if (mode === "week") return { start: startOfDay(anchor), end: addDays(startOfDay(anchor), 7) };
    if (mode === "month") return monthWindow(monthTop ?? weekStart(anchor));
    return rangeFor(mode, anchor);
  }, [mode, anchor, monthTop, scheduleBefore, scheduleAfter]);
  const rangeKey = `${range.start.getTime()}-${range.end.getTime()}`;

  useEffect(() => {
    if (!connected) return;
    let alive = true;
    const silent = quiet.current;
    quiet.current = false;
    if (!silent) setLoading(true);
    const id = ++requests.current;
    inflight.current = true;
    api
      .get<{ items: ApiEvent[] }>("/events", { start: range.start.toISOString(), end: range.end.toISOString() })
      .then((r) => {
        if (!alive) return;
        setEvents(r.items.map(parseEvent));
        setProblem(null);
      })
      .catch((error) => {
        if (alive && !silent) setProblem(message(error, "Não consegui ler a agenda."));
      })
      .finally(() => {
        if (requests.current === id) inflight.current = false;
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, connected, rangeKey, tick, hiddenKey, poll]);

  // The visible range follows changes made elsewhere (phone, web): every REFRESH_MS while the app is visible, and when the window or the page comes back.
  useEffect(() => {
    if (!connected) return;
    const refresh = () => {
      if (document.hidden || inflight.current || writes.current > 0) return;
      inflight.current = true;
      quiet.current = true;
      setPoll((n) => n + 1);
    };
    const timer = setInterval(refresh, REFRESH_MS);
    const visible = () => {
      if (!document.hidden) refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [connected]);

  // The next meeting with a link, for "Entrar" in the toolbar and Ctrl+J.
  const refreshUpcoming = useCallback(async () => {
    const at = now().getTime();
    try {
      const r = await api.get<{ items: ApiEvent[] }>("/events", { start: new Date(at - UPCOMING_BEFORE_MS).toISOString(), end: new Date(at + UPCOMING_AHEAD_MS).toISOString() });
      setUpcoming(nextWithLink(r.items.map(parseEvent), at));
    } catch {
      setUpcoming(null);
    }
  }, [api, now]);
  useEffect(() => {
    if (!connected) return;
    void refreshUpcoming();
    const timer = setInterval(() => void refreshUpcoming(), 120_000);
    return () => clearInterval(timer);
  }, [connected, refreshUpcoming, tick, hiddenKey, poll]);

  const joinEvent = useCallback((e: CalEvent) => e.meeting && openExternal(e.meeting.url), [openExternal]);
  const joinNext = useCallback(async () => {
    await refreshUpcoming();
    const at = now().getTime();
    const next = nextWithLink(events, at) ?? upcoming;
    if (!next?.meeting) return say("Nenhuma reunião com link por perto.");
    openExternal(next.meeting.url);
  }, [events, upcoming, now, openExternal, refreshUpcoming, say]);

  // --- navigation --------------------------------------------------------------------------------------------------------
  const switchMode = useCallback(
    (next: ViewMode, adjust: boolean) => {
      // A plain switch: coming to Semana starts on the week's first day; leaving it lands on today when it is on screen, else the middle of the week (the Mac's anchor).
      // focus() picks its own day, so it switches without adjusting.
      if (adjust) {
        setAnchor((d) => {
          if (next === "week") return weekStart(d);
          if (mode !== "week") return d;
          const today = startOfDay(now());
          return today >= d && today < addDays(d, 7) ? today : addDays(d, 3);
        });
      }
      savePrefs({ mode: next });
    },
    [mode, now, savePrefs],
  );
  const setMode = useCallback((next: ViewMode) => switchMode(next, true), [switchMode]);
  // A mode that arrives from the sidecar's preferences also starts the week on its first day.
  const lastMode = useRef(mode);
  useEffect(() => {
    if (lastMode.current === mode) return;
    lastMode.current = mode;
    setMonthTop(null);
    if (mode === "week") setAnchor((d) => weekStart(d));
  }, [mode, setAnchor]);
  /** The month list scrolled and settled on `top`: load around it, and let the title follow `month`. */
  const scrolledMonth = useCallback((top: Date, month: Date) => {
    setMonthTop((t) => (t && t.getTime() === top.getTime() ? t : top));
    setAnchorRaw((d) => (d.getTime() === month.getTime() ? d : month));
  }, []);
  const focus = useCallback(
    (day: Date, nextMode: ViewMode = mode) => {
      setAnchor(nextMode === "week" ? weekStart(day) : startOfDay(day));
      setJump((n) => n + 1);
      setScheduleBefore(0);
      setScheduleAfter(SCHEDULE_DAYS);
      if (nextMode !== mode) switchMode(nextMode, false);
    },
    [mode, setAnchor, switchMode],
  );
  const goToday = useCallback(() => focus(now()), [focus, now]);

  const select = useCallback(
    (event: CalEvent) => {
      setDetail({ kind: "event", event });
      if (event.recurring && !event.recurrence) {
        api
          .get<ApiEvent>(`/events/${enc(event.id)}`)
          .then((full) => setDetail((d) => (d?.kind === "event" && d.event.id === event.id ? { kind: "event", event: parseEvent(full) } : d)))
          .catch(() => {});
      }
    },
    [api],
  );
  const closeDetail = useCallback(() => setDetail(null), []);

  const reveal = useCallback(
    (event: CalEvent) => {
      focus(event.start, mode === "month" || mode === "schedule" ? mode : "week");
      select(event);
    },
    [focus, mode, select],
  );
  const revealById = useCallback(
    async (id: string) => {
      try {
        reveal(parseEvent(await api.get<ApiEvent>(`/events/${enc(id)}`)));
      } catch {
        say("Não achei esse evento na agenda.");
      }
    },
    [api, reveal, say],
  );

  // --- drafts and creating -----------------------------------------------------------------------------------------------
  const newDraft = useCallback(
    (start: Date, end: Date, allDay = false) => {
      setDetail({ kind: "draft", draft: { start, end, allDay, calendarId: defaultCalendar() } });
    },
    [defaultCalendar],
  );
  const newAllDayDraft = useCallback((day: Date) => newDraft(startOfDay(day), addDays(startOfDay(day), 1), true), [newDraft]);

  const created = useCallback(
    (made: ApiEvent) => {
      const event = parseEvent(made);
      reload();
      // To the event's day, as the Mac does (focus, then select).
      focus(event.start);
      setDetail({ kind: "event", event });
      return event;
    },
    [focus, reload],
  );

  const commitDraft = useCallback(
    async (form: Form) => {
      try {
        created(await undo.create(createBody(form)));
        setCanUndo(undo.canUndo);
      } catch (error) {
        say(message(error, "Não consegui criar o evento."));
      }
    },
    [created, say, undo],
  );

  /** Creates what the quick bar understood, in the calendar it named (or the default one). Returns a problem to show, or null. */
  const commitQuick = useCallback(
    async (parsed: Quick): Promise<string | null> => {
      let target = defaultCalendar();
      if (parsed.calendar_name) {
        const wanted = fold(parsed.calendar_name);
        const found = writableCalendars.find((c) => fold(c.title) === wanted);
        if (!found) return `Não achei um calendário editável chamado "${parsed.calendar_name}".`;
        target = found.id;
      }
      const body: Fields = { title: parsed.title || "Sem título", start: parsed.start, end: parsed.end, all_day: parsed.all_day };
      if (parsed.location) body.location = parsed.location;
      if (target) body.calendar_id = target;
      try {
        const event = created(await undo.create(body));
        setCanUndo(undo.canUndo);
        setQuickOpen(false);
        say(`Criado: ${event.title}`);
        return null;
      } catch (error) {
        return message(error, "Não consegui criar o evento.");
      }
    },
    [created, defaultCalendar, say, undo, writableCalendars],
  );

  // --- editing -----------------------------------------------------------------------------------------------------------
  const patchLocally = useCallback((event: CalEvent, body: Fields) => {
    if (event.recurring) return;
    const next = { ...event };
    if (typeof body.title === "string") next.title = body.title;
    if (typeof body.start === "string" && typeof body.end === "string" && body.all_day === false) {
      next.start = new Date(body.start);
      next.end = new Date(body.end);
    }
    setEvents((list) => list.map((e) => (e.id === event.id ? next : e)));
  }, []);

  const readOnlyMessage = useCallback(
    (event: CalEvent) => `"${calendarOf(event)?.title ?? event.title}" é somente leitura.`,
    [calendarOf],
  );

  const runWrite = useCallback(
    async (action: () => Promise<ApiEvent | void>, onDone?: (made: ApiEvent | void) => void) => {
      writes.current++;
      try {
        const made = await action();
        onDone?.(made);
        const notice = undo.takeNotice();
        if (notice) say(notice);
      } catch (error) {
        say(message(error, "Não consegui salvar."));
      } finally {
        writes.current--;
      }
      setCanUndo(undo.canUndo);
      reload();
    },
    [reload, say, undo],
  );

  const edit = useCallback(
    (event: CalEvent, body: Fields, scope?: Scope) => {
      if (isEmpty(body)) return;
      if (!isWritable(event)) return say(readOnlyMessage(event));
      if (event.recurring && !scope) return setPendingScope({ event, action: { type: "edit", body } });
      patchLocally(event, body);
      void runWrite(
        () => undo.update(event, body, scope ?? "thisOnly"),
        (made) => {
          if (made) setDetail((d) => (d?.kind === "event" && d.event.id === event.id ? { kind: "event", event: parseEvent(made) } : d));
        },
      );
    },
    [patchLocally, readOnlyMessage, runWrite, say, undo],
  );

  const wholeDay = (d: Date) => startOfDay(d).getTime() === d.getTime();

  const moveEvent = useCallback(
    (event: CalEvent, deltaMinutes: number, deltaDays: number) => {
      const span = moveSpan({ start: event.start, end: event.end }, deltaMinutes, deltaDays);
      if (span.start.getTime() === event.start.getTime()) return;
      edit(event, { all_day: false, start: span.start.toISOString(), end: span.end.toISOString() });
    },
    [edit],
  );
  const moveAllDay = useCallback(
    (event: CalEvent, deltaDays: number) => {
      if (deltaDays === 0 || !wholeDay(event.start)) return;
      const start = addDays(event.start, deltaDays);
      const last = addDays(new Date(event.end.getTime() - 1), deltaDays);
      const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      edit(event, { all_day: true, start: key(start), end: key(last) });
    },
    [edit],
  );
  const resizeEvent = useCallback(
    (event: CalEvent, edge: "top" | "bottom", deltaMinutes: number) => {
      const span = { start: event.start, end: event.end };
      const changed = edge === "top" ? resizeStart(span, deltaMinutes) : resizeEnd(span, deltaMinutes);
      if (sameSpan(changed, span)) return;
      edit(event, edge === "top" ? { all_day: false, start: changed.start.toISOString(), end: event.end.toISOString() } : { all_day: false, start: event.start.toISOString(), end: changed.end.toISOString() });
    },
    [edit],
  );

  const saveForm = useCallback((event: CalEvent, form: Form) => edit(event, editBody(form, event)), [edit]);

  // --- deleting ----------------------------------------------------------------------------------------------------------
  const deleteEvent = useCallback(
    (event: CalEvent, scope?: Scope) => {
      if (!isWritable(event)) return say(readOnlyMessage(event));
      if (event.recurring && !scope) return setPendingScope({ event, action: { type: "delete" } });
      void runWrite(
        () => undo.remove(event, scope ?? "thisOnly"),
        () => setDetail((d) => (d?.kind === "event" && d.event.id === event.id ? null : d)),
      );
    },
    [readOnlyMessage, runWrite, say, undo],
  );
  const requestDelete = useCallback(
    (event: CalEvent) => {
      if (!isWritable(event)) return say(readOnlyMessage(event));
      setPendingDelete(event);
    },
    [readOnlyMessage, say],
  );
  const confirmDelete = useCallback(() => {
    if (!pendingDelete) return;
    const event = pendingDelete;
    setPendingDelete(null);
    deleteEvent(event);
  }, [deleteEvent, pendingDelete]);
  const resolveScope = useCallback(
    (scope: Scope) => {
      if (!pendingScope) return;
      const { event, action } = pendingScope;
      setPendingScope(null);
      if (action.type === "edit") edit(event, action.body, scope);
      else deleteEvent(event, scope);
    },
    [deleteEvent, edit, pendingScope],
  );
  const cancelScope = useCallback(() => {
    setPendingScope(null);
    reload();
  }, [reload]);
  const deleteSelected = useCallback(() => {
    if (detail?.kind === "event") requestDelete(detail.event);
  }, [detail, requestDelete]);

  const undoLast = useCallback(async () => {
    try {
      const text = await undo.undo();
      if (text) say(text);
    } catch (error) {
      say(`Não consegui desfazer: ${message(error, "erro desconhecido")}`);
    }
    setCanUndo(undo.canUndo);
    reload();
  }, [reload, say, undo]);

  // --- invitations -------------------------------------------------------------------------------------------------------
  const respond = useCallback(
    async (event: CalEvent, choice: Choice): Promise<string | null> => {
      const mark = (e: CalEvent): CalEvent => ({ ...e, my_status: choice, attendees: e.attendees.map((a) => (a.me ? { ...a, status: choice } : a)), declined: choice === "declined" });
      setEvents((list) => list.map((e) => (e.id === event.id ? mark(e) : e)));
      setDetail((d) => (d?.kind === "event" && d.event.id === event.id ? { kind: "event", event: mark(d.event) } : d));
      writes.current++;
      try {
        const updated = parseEvent(await api.post<ApiEvent>(`/events/${enc(event.id)}/rsvp`, { choice }));
        setDetail((d) => (d?.kind === "event" && d.event.id === event.id ? { kind: "event", event: updated } : d));
        return null;
      } catch (error) {
        return message(error, "Não consegui responder ao convite.");
      } finally {
        writes.current--;
        reload();
      }
    },
    [api, reload],
  );

  // --- recording and notes -----------------------------------------------------------------------------------------------
  const recordAndTranscribe = useCallback(
    async (event: CalEvent) => {
      const me = (a: CalEvent["attendees"][number]) => a.me;
      const organizer = event.attendees.find((a) => a.organizer);
      const body = {
        id: event.id,
        title: event.title || "Sem título",
        calendar: calendarOf(event)?.title,
        start: event.start.toISOString(),
        notes: event.notes ?? undefined,
        url: event.meeting?.url ?? event.url ?? undefined,
        organizer: organizer ? { name: organizer.name, email: organizer.email } : undefined,
        attendees: event.attendees.filter((a) => !me(a)).map((a) => ({ name: a.name, email: a.email })),
      };
      try {
        const started = await meetings.post<{ meeting?: string | null }>("/record/start", { event: body });
        const folder = started?.meeting;
        if (typeof folder === "string" && folder) setRecordings((m) => ({ ...m, [event.id]: folder }));
      } catch (error) {
        return say(message(error, "A gravação não está disponível agora."));
      }
      if (event.meeting) openExternal(event.meeting.url);
      say(`Gravando: ${event.title}`);
    },
    [calendarOf, meetings, openExternal, say],
  );

  // The selected event asks the sidecar which recording belongs to it (meta.event.id), wherever that recording was started.
  // "No recording" is remembered too, so selecting the event again does not ask again; the meetings feature starting or stopping a recording forgets it.
  const selectedEventId = detail?.kind === "event" ? detail.event.id : null;
  const known = useRef(recordings);
  known.current = recordings;
  const [forgot, setForgot] = useState(0);
  useFeatureEvents("meetings", (e) => {
    if (e.type !== "state" && e.type !== "meetings") return;
    if (Object.values(known.current).some((folder) => folder === null)) {
      setRecordings((m) => Object.fromEntries(Object.entries(m).filter(([, folder]) => folder !== null)));
      setForgot((n) => n + 1);
    }
  });
  useEffect(() => {
    if (!connected || !selectedEventId || selectedEventId in known.current) return;
    let alive = true;
    meetings
      .get<{ meeting: string | null }>(`/meetings/by-event/${enc(selectedEventId)}`)
      .then((r) => alive && setRecordings((m) => ({ ...m, [selectedEventId]: r.meeting })))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [connected, meetings, selectedEventId, forgot]);

  /** The recording folder of the meeting linked to this event, if there is one. */
  const recordingFolder = useCallback((event: CalEvent): string | null => recordings[event.id] ?? null, [recordings]);
  const openRecordingFolder = useCallback(
    async (event: CalEvent) => {
      const folder = recordings[event.id];
      if (!folder) return;
      try {
        await meetings.post(`/meetings/${enc(folder)}/open-folder`);
      } catch {
        say("Não consegui abrir a pasta da gravação.");
      }
    },
    [meetings, recordings, say],
  );

  // --- search ------------------------------------------------------------------------------------------------------------
  const openSearch = useCallback(() => setSearchOpen(true), []);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
  }, []);
  useEffect(() => {
    if (!searchOpen || !connected) return;
    let alive = true;
    const today = startOfDay(now());
    api
      .get<{ items: ApiEvent[] }>("/events", { start: addDays(today, -SEARCH_REACH_DAYS).toISOString(), end: addDays(today, SEARCH_REACH_DAYS).toISOString() })
      .then((r) => alive && setSearchPool(r.items.map(parseEvent)))
      .catch((error) => alive && setProblem(message(error, "Não consegui ler a agenda.")));
    return () => {
      alive = false;
    };
  }, [api, connected, searchOpen, now, tick]);
  const searchResults = useMemo(
    () => searchPool.filter((e) => matches(e, searchQuery)).sort((a, b) => a.start.getTime() - b.start.getTime()),
    [searchPool, searchQuery],
  );

  // --- availability ------------------------------------------------------------------------------------------------------
  const hours = useMemo(() => ({ days: prefs.working_days, startMinute: prefs.work_start, endMinute: prefs.work_end }), [prefs.working_days, prefs.work_start, prefs.work_end]);
  const generateAvailability = useCallback(() => {
    const first = startOfDay(anchor);
    const days = mode === "day" ? 1 : 7;
    const seen = new Set<string>();
    const mine = events.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
    setSlots(freeSlots(first, days, busyIntervals(mine), hours, now().getTime()));
  }, [anchor, events, hours, mode, now]);
  const addSlot = useCallback((start: Date, end: Date) => setSlots((s) => merged([...s, { start: start.getTime(), end: end.getTime() }])), []);
  const removeSlot = useCallback((slot: Interval) => setSlots((s) => s.filter((x) => x.start !== slot.start || x.end !== slot.end)), []);
  const text = useMemo(() => availabilityText(slots, prefs.availability_language, now()), [slots, prefs.availability_language, now]);
  const copyAvailability = useCallback(async () => {
    say((await copyText(text)) ? "Horários copiados." : "Não consegui copiar.");
  }, [say, text]);

  // --- reminders ---------------------------------------------------------------------------------------------------------
  const loadReminders = useCallback(async () => {
    setRemindersBusy(true);
    try {
      setReminders(await api.get<RemindersState>("/reminders"));
    } catch {
      setReminders({ access: "unavailable", items: [] });
    }
    setRemindersBusy(false);
  }, [api]);
  const completeReminder = useCallback(
    async (reminder: Reminder) => {
      setReminders((r) => ({ ...r, items: r.items.filter((i) => i.id !== reminder.id) }));
      try {
        await api.post("/reminders/complete", { id: reminder.id });
      } catch (error) {
        say(message(error, "Não consegui concluir o lembrete."));
      }
      void loadReminders();
    },
    [api, loadReminders, say],
  );

  // --- schedule ----------------------------------------------------------------------------------------------------------
  const moreLater = useCallback(() => setScheduleAfter((n) => Math.min(n + SCHEDULE_STEP, SCHEDULE_CAP)), []);
  const moreEarlier = useCallback(() => setScheduleBefore((n) => Math.min(n + SCHEDULE_STEP, SCHEDULE_CAP)), []);

  return {
    prefs, savePrefs, calendars, writableCalendars, colorOf, calendarOf, setCalendarVisible, defaultCalendar, loadCalendars,
    mode, setMode, anchor, setAnchor, jump, scrolledMonth, focus, goToday, range, events, loading, problem, setProblem,
    detail, setDetail, select, closeDetail, reveal, revealById, toast, say, reload, tick,
    newDraft, newAllDayDraft, commitDraft, commitQuick, quickOpen, setQuickOpen,
    edit, saveForm, moveEvent, moveAllDay, resizeEvent, deleteEvent, requestDelete, confirmDelete, deleteSelected,
    pendingScope, pendingDelete, setPendingDelete, resolveScope, cancelScope, undoLast, canUndo,
    respond, recordAndTranscribe, recordingFolder, openRecordingFolder, upcoming, joinEvent, joinNext,
    searchOpen, openSearch, closeSearch, searchQuery, setSearchQuery, searchResults,
    availabilityOn, setAvailabilityOn, slots, setSlots, generateAvailability, addSlot, removeSlot, availabilityText: text, copyAvailability,
    reminders, remindersBusy, loadReminders, completeReminder, moreLater, moreEarlier,
  };
}

export type Agenda = ReturnType<typeof useAgenda>;
