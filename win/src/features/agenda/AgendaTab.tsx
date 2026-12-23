import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, MoreIcon, PlusIcon, SearchIcon, SidebarIcon, VideoIcon } from "../../shell/icons";
import { useFeatureEvents } from "../../shell/context";
import { useRichApi } from "../home/richApi";
import { addDays, agendaKey, isTyping, step, titleFor } from "./calendar";
import { ConnectAccounts } from "./ConnectAccounts";
import { DeleteDialog, ScopeDialog } from "./Dialogs";
import { EventDetail } from "./EventDetail";
import { MonthView } from "./MonthView";
import { AgendaSettings, AvailabilityBar, SearchResults } from "./Panels";
import { QuickBar } from "./QuickBar";
import { onReveal, takeReveal } from "./reveal";
import { ScheduleView } from "./ScheduleView";
import { SidePanel } from "./SidePanel";
import { TimeGrid, weekDays } from "./TimeGrid";
import { useAgenda } from "./useAgenda";
import type { Status, ViewMode } from "./types";
import { localZone } from "./zones";
import styles from "./AgendaTab.module.css";

const MODES: { mode: ViewMode; label: string; key: string }[] = [
  { mode: "day", label: "Dia", key: "D" },
  { mode: "week", label: "Semana", key: "W" },
  { mode: "month", label: "Mês", key: "M" },
  { mode: "schedule", label: "Agenda", key: "A" },
];

export function AgendaTab({ now = () => new Date() }: { now?: () => Date } = {}) {
  const api = useRichApi("agenda");
  const meetings = useRichApi("meetings");
  const [status, setStatus] = useState<Status | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [, setClock] = useState(0);

  const loadStatus = useCallback(() => api.get<Status>("/status").then(setStatus).catch(() => {}), [api]);
  useEffect(() => void loadStatus(), [loadStatus]);
  useFeatureEvents("agenda", (event) => {
    if (event.type === "auth") void loadStatus();
  });

  const connected = status?.connected === true;
  const agenda = useAgenda(api, meetings, now, connected);
  const { mode, prefs, detail } = agenda;
  const current = now();
  const selectedId = detail?.kind === "event" ? detail.event.id : null;

  // The now line and the countdowns move once a minute.
  useEffect(() => {
    const timer = setInterval(() => setClock((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  // A notice that was clicked asks for its event.
  const { revealById } = agenda;
  useEffect(() => {
    if (!connected) return;
    const waiting = takeReveal();
    if (waiting) void revealById(waiting);
    return onReveal((id) => {
      takeReveal();
      void revealById(id);
    });
  }, [connected, revealById]);

  const closeSettings = () => setSettingsOpen(false);
  const keys = useRef({ agenda, settingsOpen });
  keys.current = { agenda, settingsOpen };
  // Keys as on the Mac; capture phase so Esc closes the detail before the shell treats it as "collapse the panel".
  useEffect(() => {
    if (!connected) return;
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      const a = k.agenda;
      if (a.pendingScope || a.pendingDelete) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const key = e.key.toLowerCase();
        if (key === "z" && !isTyping(e.target)) void a.undoLast();
        else if (key === "j") void a.joinNext();
        else return;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        if (a.detail) a.closeDetail();
        else if (k.settingsOpen) setSettingsOpen(false);
        else if (a.quickOpen) a.setQuickOpen(false);
        else if (a.searchOpen) a.closeSearch();
        else return;
      } else {
        if (isTyping(e.target)) return;
        if (e.key === "Delete" || e.key === "Backspace") return;
        const action = agendaKey(e.key);
        if (!action) return;
        if (action.type === "step") a.setAnchor((d) => step(a.mode, d, action.direction));
        else if (action.type === "today") a.goToday();
        else if (action.type === "mode") a.setMode(action.mode);
        else if (action.type === "search") a.openSearch();
        else a.setQuickOpen(true);
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [connected]);

  if (status === null) return <div className={styles.tab} aria-busy />;
  if (!connected) {
    return (
      <div className={styles.tab}>
        <ConnectAccounts status={status} reload={loadStatus} page />
      </div>
    );
  }

  const days = mode === "day" ? [agenda.anchor] : weekDays(agenda.anchor);
  const sideOpen = prefs.show_sidebar;
  const writableNames = agenda.writableCalendars.map((c) => c.title);
  const search = agenda.searchOpen;
  const drafting = detail?.kind === "draft" ? detail.draft : null;
  const joinTitle = agenda.upcoming?.title || "reunião";

  const body = () => {
    if (search && agenda.searchQuery) return <SearchResults agenda={agenda} />;
    if (mode === "month") {
      return (
        <MonthView
          anchor={agenda.anchor}
          jump={agenda.jump}
          events={agenda.events}
          now={current}
          selectedId={selectedId}
          colorOf={agenda.colorOf}
          loading={agenda.loading}
          onVisible={agenda.scrolledMonth}
          onSelect={agenda.select}
          onOpenDay={(d) => agenda.focus(d, "day")}
          onBackground={agenda.closeDetail}
          onCreateAllDay={agenda.newAllDayDraft}
        />
      );
    }
    if (mode === "schedule") {
      return (
        <ScheduleView
          anchor={agenda.anchor}
          from={agenda.range.start}
          to={agenda.range.end}
          events={agenda.events}
          now={current}
          selectedId={selectedId}
          calendarTitle={(e) => agenda.calendarOf(e)?.title}
          colorOf={agenda.colorOf}
          loading={agenda.loading}
          onSelect={agenda.select}
          onJoin={agenda.joinEvent}
          onMoreLater={agenda.moreLater}
          onMoreEarlier={agenda.moreEarlier}
        />
      );
    }
    return (
      <TimeGrid
        days={days}
        events={agenda.events}
        now={current}
        selectedId={selectedId}
        colorOf={agenda.colorOf}
        loading={agenda.loading}
        primaryZone={localZone()}
        zones={prefs.secondary_zones}
        draft={drafting}
        availability={{ on: agenda.availabilityOn, slots: agenda.slots, onAdd: agenda.addSlot, onRemove: agenda.removeSlot }}
        onSelect={agenda.select}
        onOpenDay={(d) => agenda.focus(d, "day")}
        onBackground={agenda.closeDetail}
        onCreate={(start, end) => agenda.newDraft(start, end)}
        onMove={agenda.moveEvent}
        onResize={agenda.resizeEvent}
        onMoveAllDay={agenda.moveAllDay}
        onShift={(n) => agenda.setAnchor((d) => addDays(d, n))}
      />
    );
  };

  return (
    <div className={styles.tab}>
      <div className={styles.toolbar}>
        <button type="button" className={`${styles.icon} ${sideOpen ? styles.on : ""}`} onClick={() => agenda.savePrefs({ show_sidebar: !sideOpen })} aria-label="Calendários, lembretes e fusos" title="Calendários, lembretes e fusos">
          <SidebarIcon size={16} />
        </button>
        <button type="button" className={styles.pill} onClick={agenda.goToday} title="Hoje (T)">
          Hoje
        </button>
        <button type="button" className={styles.icon} onClick={() => agenda.setAnchor(step(mode, agenda.anchor, -1))} aria-label="Anterior" title="Anterior (K)">
          <ChevronLeftIcon size={16} />
        </button>
        <button type="button" className={styles.icon} onClick={() => agenda.setAnchor(step(mode, agenda.anchor, 1))} aria-label="Próximo" title="Próximo (J)">
          <ChevronRightIcon size={16} />
        </button>
        {search ? (
          <>
            <input className={`${styles.field} ${styles.searchField}`} aria-label="Buscar" placeholder="Buscar título, local ou notas" autoFocus value={agenda.searchQuery} onChange={(e) => agenda.setSearchQuery(e.target.value)} />
            <button type="button" className={styles.pill} onClick={agenda.closeSearch}>
              Fechar
            </button>
          </>
        ) : (
          <h2 className={styles.title}>{titleFor(mode, mode === "week" ? addDays(agenda.anchor, 3) : agenda.anchor)}</h2>
        )}
        <span className={styles.spacer} />
        {agenda.upcoming && (
          <button type="button" className={`${styles.pill} ${styles.accent}`} onClick={() => agenda.joinEvent(agenda.upcoming!)} title={`Entrar em ${joinTitle} (Ctrl+J)`}>
            <VideoIcon size={12} /> Entrar
          </button>
        )}
        <div role="tablist" aria-label="Visualização" className={styles.segmented}>
          {MODES.map((m) => (
            <button key={m.mode} type="button" role="tab" aria-selected={mode === m.mode} title={`${m.label} (${m.key})`} className={mode === m.mode ? styles.segOn : ""} onClick={() => agenda.setMode(m.mode)}>
              {m.label}
            </button>
          ))}
        </div>
        <button type="button" className={`${styles.icon} ${agenda.quickOpen ? styles.on : ""}`} onClick={() => agenda.setQuickOpen(!agenda.quickOpen)} aria-label="Novo evento" title="Novo evento (N)">
          <PlusIcon size={14} />
        </button>
        <div className={styles.menuWrap}>
          <button type="button" className={`${styles.icon} ${menuOpen ? styles.on : ""}`} aria-label="Mais" aria-haspopup="menu" aria-expanded={menuOpen} title="Mais" onClick={() => setMenuOpen((o) => !o)}>
            <MoreIcon size={16} />
          </button>
          {menuOpen && (
            <div role="menu" className={styles.menu} onMouseLeave={() => setMenuOpen(false)}>
              <button type="button" role="menuitem" onClick={() => (setMenuOpen(false), agenda.openSearch())}>
                <SearchIcon size={12} /> Buscar
              </button>
              <button type="button" role="menuitem" onClick={() => (setMenuOpen(false), agenda.setAvailabilityOn(true))}>
                Disponibilidade
              </button>
              <button type="button" role="menuitem" onClick={() => (setMenuOpen(false), agenda.closeDetail(), setSettingsOpen(true))}>
                Ajustes da Agenda
              </button>
            </div>
          )}
        </div>
      </div>
      {agenda.quickOpen && <QuickBar now={now} calendarNames={writableNames} onCommit={agenda.commitQuick} />}
      {agenda.problem && (
        <div className={styles.error} role="alert">
          {agenda.problem}
        </div>
      )}
      <div className={styles.workspace}>
        {sideOpen && <SidePanel agenda={agenda} status={status} now={current} reloadStatus={loadStatus} />}
        <div className={styles.main}>{body()}</div>
        {detail && <EventDetail key={detail.kind === "event" ? detail.event.id : "draft"} agenda={agenda} detail={detail} />}
        {!detail && settingsOpen && <AgendaSettings agenda={agenda} onClose={closeSettings} />}
      </div>
      {(agenda.availabilityOn || agenda.toast) && (
        <div className={styles.bottom}>
          {agenda.availabilityOn && <AvailabilityBar agenda={agenda} />}
          {agenda.toast && (
            <div className={styles.toast} role="status">
              {agenda.toast}
            </div>
          )}
        </div>
      )}
      {agenda.pendingScope && <ScopeDialog event={agenda.pendingScope.event} isDelete={agenda.pendingScope.action.type === "delete"} onChoose={agenda.resolveScope} onCancel={agenda.cancelScope} />}
      {agenda.pendingDelete && <DeleteDialog event={agenda.pendingDelete} onConfirm={agenda.confirmDelete} onCancel={() => agenda.setPendingDelete(null)} />}
    </div>
  );
}
