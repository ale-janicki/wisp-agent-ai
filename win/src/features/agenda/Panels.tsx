import type { CSSProperties } from "react";
import { CloseIcon } from "../../shell/icons";
import { type CalEvent } from "./calendar";
import type { Agenda } from "./useAgenda";
import type { Prefs } from "./types";
import styles from "./AgendaTab.module.css";

const resultDay = new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

/** What the search found (the Mac's SearchResults): a click reveals the event in the grid. */
export function SearchResults({ agenda }: { agenda: Agenda }) {
  const found = agenda.searchResults;
  return (
    <div className={styles.results}>
      {found.length === 0 && <p className={styles.message}>{agenda.searchQuery.trim().length < 2 ? "Digite ao menos 2 letras" : "Nada encontrado"}</p>}
      {found.map((e: CalEvent) => (
        <button
          key={e.id}
          type="button"
          className={styles.resultRow}
          style={{ "--cal": agenda.colorOf(e) } as CSSProperties}
          onClick={() => {
            agenda.reveal(e);
            agenda.closeSearch();
          }}
        >
          <span className={styles.bar} aria-hidden />
          <span>
            <span className={styles.blockTitle}>{e.title || "Sem título"}</span>
            <span className={styles.caption}>{e.all_day ? resultDay.format(e.start).replace(/, \d\d:\d\d$/, "") : resultDay.format(e.start)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

const hourOf = (minutes: number) => Math.floor(minutes / 60);

/** Free times as text to paste: generated from the working hours, or drawn on the grid (the Mac's AvailabilityBar). */
export function AvailabilityBar({ agenda }: { agenda: Agenda }) {
  const { prefs } = agenda;
  const hours = (start: number, end: number) => agenda.savePrefs({ work_start: start * 60, work_end: Math.max(end, start + 1) * 60 });
  return (
    <div className={styles.availability} role="region" aria-label="Disponibilidade">
      <div className={styles.availabilityHead}>
        <strong>Disponibilidade</strong>
        <span className={styles.caption}>Arraste na grade para marcar horários livres, ou gere a partir do expediente.</span>
        <button type="button" className={styles.icon} aria-label="Fechar disponibilidade" onClick={() => agenda.setAvailabilityOn(false)}>
          <CloseIcon size={12} />
        </button>
      </div>
      <pre className={styles.availabilityText} aria-label="Texto dos horários">
        {agenda.availabilityText}
      </pre>
      <div className={styles.availabilityActions}>
        <button type="button" className={styles.pill} onClick={agenda.generateAvailability}>
          Gerar do expediente
        </button>
        <button type="button" className={styles.pill} onClick={() => agenda.setSlots([])}>
          Limpar
        </button>
        <div role="radiogroup" aria-label="Idioma" className={styles.segmented}>
          {(["pt", "en"] as const).map((lang) => (
            <button key={lang} type="button" role="radio" aria-checked={prefs.availability_language === lang} className={prefs.availability_language === lang ? styles.segOn : ""} onClick={() => agenda.savePrefs({ availability_language: lang })}>
              {lang === "pt" ? "pt-BR" : "English"}
            </button>
          ))}
        </div>
        <label className={styles.row}>
          <input className={`${styles.field} ${styles.short}`} type="number" min={0} max={22} aria-label="Início do expediente" value={hourOf(prefs.work_start)} onChange={(e) => hours(Math.min(22, Math.max(0, Number(e.target.value) || 0)), hourOf(prefs.work_end))} />
          h–
          <input className={`${styles.field} ${styles.short}`} type="number" min={1} max={24} aria-label="Fim do expediente" value={hourOf(prefs.work_end)} onChange={(e) => hours(hourOf(prefs.work_start), Math.min(24, Math.max(1, Number(e.target.value) || 1)))} />h
        </label>
        <span className={styles.spacer} />
        <button type="button" className={`${styles.pill} ${styles.accent}`} disabled={agenda.slots.length === 0} onClick={() => void agenda.copyAvailability()}>
          Copiar texto
        </button>
      </div>
    </div>
  );
}

const EARLY = [0, 5, 10, 15, 30];
const LEAD = [0, 1, 2, 5];
const DAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const minutesLabel = (n: number) => (n === 0 ? "Desligado" : `${n} min antes`);

/** "Ajustes da Agenda": the meeting alerts, the working hours of the availability, and what the tray shows. */
export function AgendaSettings({ agenda, onClose }: { agenda: Agenda; onClose: () => void }) {
  const { prefs, savePrefs } = agenda;
  const toggleDay = (day: number) => savePrefs({ working_days: prefs.working_days.includes(day) ? prefs.working_days.filter((d) => d !== day) : [...prefs.working_days, day].sort() });
  const flag = (key: keyof Prefs, label: string) => (
    <label className={styles.row}>
      <input type="checkbox" checked={Boolean(prefs[key])} onChange={(e) => savePrefs({ [key]: e.target.checked } as Partial<Prefs>)} /> {label}
    </label>
  );
  const choose = (key: "early_alert_minutes" | "alert_lead_minutes", label: string, choices: number[]) => (
    <label className={styles.labelled}>
      <span className={styles.caption}>{label}</span>
      <select className={styles.field} aria-label={label} value={prefs[key]} disabled={!prefs.meeting_alerts} onChange={(e) => savePrefs({ [key]: Number(e.target.value) } as Partial<Prefs>)}>
        {(choices.includes(prefs[key]) ? choices : [...choices, prefs[key]].sort((a, b) => a - b)).map((n) => (
          <option key={n} value={n}>
            {minutesLabel(n)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <aside className={styles.detail} aria-label="Ajustes da Agenda">
      <header className={styles.detailHead}>
        <span className={styles.caption}>Ajustes da Agenda</span>
        <button type="button" className={styles.icon} onClick={onClose} title="Fechar" aria-label="Fechar ajustes">
          <CloseIcon size={14} />
        </button>
      </header>
      <section className={styles.settingsGroup}>
        <div className={styles.caption}>Avisos de reunião</div>
        {flag("meeting_alerts", "Avisar antes das reuniões com link")}
        {choose("early_alert_minutes", "Aviso antecipado", EARLY)}
        {choose("alert_lead_minutes", "Aviso perto do início (com Entrar)", LEAD)}
        {flag("hide_titles_in_alerts", "Ocultar títulos nos avisos e na bandeja")}
        {flag("menu_bar_next", "Mostrar a próxima reunião na bandeja")}
      </section>
      <section className={styles.settingsGroup}>
        <div className={styles.caption}>Expediente (Disponibilidade)</div>
        <div className={styles.dayRow} role="group" aria-label="Dias do expediente">
          {DAYS.map((name, day) => (
            <button key={name} type="button" role="checkbox" aria-checked={prefs.working_days.includes(day)} className={`${styles.pill} ${prefs.working_days.includes(day) ? styles.accent : ""}`} onClick={() => toggleDay(day)}>
              {name}
            </button>
          ))}
        </div>
      </section>
    </aside>
  );
}
