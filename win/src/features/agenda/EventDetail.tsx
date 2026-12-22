import { useEffect, useMemo, useState } from "react";
import { CloseIcon } from "../../shell/icons";
import { useShell } from "../../shell/context";
import { useRichApi } from "../home/richApi";
import { isTyping, isWritable, whenLabel, type CalEvent } from "./calendar";
import { ALARMS, FREQUENCIES, editBody, editRec, formFromDraft, formFromEvent, instants, isEmpty, setAllDay, setStart, type Form } from "./form";
import { COMMON_ZONES, localZone, offsetLabel, zoneLabel } from "./zones";
import { CALENDAR_APPS } from "./providers";
import { appendingLink, fileName, markdown, obsidianUrl, wikilinks } from "./meetingNote";
import type { Agenda, Detail } from "./useAgenda";
import type { Choice, Frequency } from "./types";
import styles from "./AgendaTab.module.css";

const CHOICES: { choice: Choice; label: string }[] = [
  { choice: "accepted", label: "Aceitar" },
  { choice: "tentative", label: "Talvez" },
  { choice: "declined", label: "Recusar" },
];
const STATUS_ICON: Record<string, string> = { accepted: "✓", declined: "✕", tentative: "?", needsAction: "·" };
const STATUS_LABEL: Record<string, string> = { accepted: "aceitou", declined: "recusou", tentative: "talvez", needsAction: "sem resposta" };
const BRAIN_OPEN_KEY = "wisp.brain.open";

const eventKey = (e: CalEvent) => [e.id, e.start.getTime(), e.end.getTime(), e.title, e.notes ?? "", e.my_status ?? "", e.recurrence?.frequency ?? "", e.calendar_id ?? ""].join("|");

export function EventDetail({ agenda, detail }: { agenda: Agenda; detail: Detail }) {
  const event = detail.kind === "event" ? detail.event : null;
  const draft = detail.kind === "draft" ? detail.draft : null;
  const { navigate } = useShell();
  const brain = useRichApi("brain");
  const settings = useRichApi("settings");
  const home = useRichApi("home");
  const fallbackCalendar = agenda.defaultCalendar() ?? "";
  const key = event ? eventKey(event) : `draft|${draft!.start.getTime()}|${draft!.end.getTime()}|${draft!.allDay}`;
  const [form, setForm] = useState<Form>(() => (event ? formFromEvent(event) : formFromDraft(draft!, fallbackCalendar)));
  const [loaded, setLoaded] = useState(key);
  const [rsvpBusy, setRsvpBusy] = useState(false);
  const [rsvpError, setRsvpError] = useState<string | null>(null);
  // The form follows the event (a drag, a reload) unless the key is the same: typing is never overwritten.
  if (loaded !== key) {
    setLoaded(key);
    setForm(event ? formFromEvent(event) : formFromDraft(draft!, fallbackCalendar));
  }

  const readOnly = event ? !isWritable(event) : false;
  const writable = agenda.writableCalendars.filter((c) => c.writable || c.id === form.calendarId);
  const change = event ? editBody(form, event) : null;
  const dirty = event ? !isEmpty(change!) : true;
  const valid = form.allDay ? true : !Number.isNaN(instants(form).start.getTime());
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));

  const save = () => {
    if (readOnly || !dirty || !valid) return;
    if (event) agenda.saveForm(event, form);
    else void agenda.commitDraft(form);
  };

  // Delete asks to remove the selected event, as on the Mac. Ctrl+Enter saves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && e.ctrlKey) {
        e.preventDefault();
        save();
        return;
      }
      if ((e.key !== "Delete" && e.key !== "Backspace") || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || !event) return;
      e.preventDefault();
      agenda.requestDelete(event);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const invitee = event ? event.attendees.some((a) => a.me && !a.organizer) : false;
  const respond = async (choice: Choice) => {
    if (!event) return;
    setRsvpBusy(true);
    setRsvpError(null);
    setRsvpError(await agenda.respond(event, choice));
    setRsvpBusy(false);
  };
  const current = CHOICES.find((c) => c.choice === event?.my_status)?.choice ?? null;
  const calendar = event ? agenda.calendarOf(event) : undefined;

  const names = useMemo(() => {
    const found = wikilinks(form.notes);
    return event ? found : [];
  }, [form.notes, event]);

  const openBrainNote = async (name: string) => {
    try {
      const r = await brain.get<{ path: string | null }>("/resolve", { name });
      if (!r.path) return agenda.say("Não achei essa nota no cérebro.");
      localStorage.setItem(BRAIN_OPEN_KEY, JSON.stringify({ path: r.path }));
      navigate("brain");
    } catch {
      agenda.say("Não consegui abrir a nota; confira se o cérebro está configurado.");
    }
  };
  const openInObsidian = async (name: string) => {
    const failed = "Não consegui abrir a nota no Obsidian; confira se ele está instalado e se o cérebro está configurado.";
    try {
      const state = await settings.get<{ paths: { brain: string | null } }>("/state");
      const url = state.paths.brain ? obsidianUrl(state.paths.brain, name) : null;
      if (!url) return agenda.say(failed);
      await home.post("/open", { url });
    } catch {
      agenda.say(failed);
    }
  };
  const createMeetingNote = async () => {
    if (!event) return;
    const name = fileName(event);
    const path = `meetings/${name}.md`;
    try {
      const existing = await brain.get<{ path: string | null }>("/resolve", { name });
      if (!existing.path) await brain.post("/note", { path, text: markdown(event, calendar?.title, new Date()) });
      if (isWritable(event)) agenda.edit(event, { notes: appendingLink(event.notes, name) }, event.recurring ? "thisOnly" : undefined);
      agenda.say(existing.path ? "A nota já existia." : "Nota criada em meetings.");
      localStorage.setItem(BRAIN_OPEN_KEY, JSON.stringify({ path: existing.path ?? path }));
      navigate("brain");
    } catch {
      agenda.say("Não consegui criar a nota; configure a pasta do cérebro em Ajustes.");
    }
  };

  const rec = form.rec;
  const lockedRec = readOnly || (event?.recurrence?.rule_count ?? 0) > 1;
  const zoneChoices = form.timeZone && !COMMON_ZONES.includes(form.timeZone) ? [form.timeZone, ...COMMON_ZONES] : COMMON_ZONES;
  const at = event?.start ?? draft?.start ?? new Date();

  return (
    <aside className={styles.detail} aria-label={event ? "Evento" : "Novo evento"}>
      <header className={styles.detailHead}>
        <span className={styles.caption}>{event ? "Evento" : "Novo evento"}</span>
        <button type="button" className={styles.icon} onClick={agenda.closeDetail} title="Fechar" aria-label="Fechar">
          <CloseIcon size={14} />
        </button>
      </header>
      <input
        className={`${styles.field} ${styles.titleField}`}
        aria-label="Título"
        placeholder="Título"
        value={form.title}
        disabled={readOnly}
        autoFocus={!event}
        onChange={(e) => set({ title: e.target.value })}
        onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && !e.ctrlKey && save()}
      />
      {readOnly && (
        <div className={styles.error} role="alert">
          Este calendário é somente leitura.
        </div>
      )}
      {event && invitee && (
        <div className={styles.rsvp}>
          <span className={styles.rsvpLabel}>Vai participar?</span>
          <div role="radiogroup" aria-label="Vai participar?" className={styles.segmented}>
            {CHOICES.map(({ choice, label }) => (
              <button key={choice} type="button" role="radio" aria-checked={current === choice} disabled={rsvpBusy || !event.can_respond} className={current === choice ? styles.segOn : ""} onClick={() => void respond(choice)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {event && invitee && !event.can_respond && <div className={styles.caption}>Não consigo responder a este convite pelo Wisp com esta conta; responda {CALENDAR_APPS[event.provider ?? "google"] ?? "no app do calendário"}.</div>}
      {rsvpError && (
        <div className={styles.error} role="alert">
          {rsvpError}
        </div>
      )}
      {event && (
        <div className={styles.meetingRow}>
          {event.meeting && (
            <button type="button" className={`${styles.pill} ${styles.accent}`} onClick={() => agenda.joinEvent(event)} title={event.meeting.provider}>
              Entrar
            </button>
          )}
          <button type="button" className={styles.pill} onClick={() => void agenda.recordAndTranscribe(event)}>
            Gravar e transcrever
          </button>
        </div>
      )}
      {event && agenda.recordingFolder(event) && (
        <button type="button" className={styles.caption} style={{ padding: 0, border: 0, background: "none", textAlign: "left", textDecoration: "underline", cursor: "pointer" }} title="Abrir a pasta da gravação" onClick={() => void agenda.openRecordingFolder(event)}>
          {`Gravação: ${agenda.recordingFolder(event)}`}
        </button>
      )}
      {event && <div className={styles.secondary}>{whenLabel(event)}</div>}

      <label className={styles.row}>
        <input type="checkbox" checked={form.allDay} disabled={readOnly} onChange={(e) => setForm((f) => setAllDay(f, e.target.checked))} /> Dia todo
      </label>
      <label className={styles.labelled}>
        <span className={styles.caption}>Início</span>
        <input className={styles.field} type={form.allDay ? "date" : "datetime-local"} aria-label="Início" value={form.start} disabled={readOnly} onChange={(e) => e.target.value && setForm((f) => setStart(f, e.target.value))} />
      </label>
      <label className={styles.labelled}>
        <span className={styles.caption}>Fim</span>
        <input className={styles.field} type={form.allDay ? "date" : "datetime-local"} aria-label="Fim" min={form.start} value={form.end} disabled={readOnly} onChange={(e) => e.target.value && set({ end: e.target.value })} />
      </label>
      {!form.allDay && (
        <label className={styles.labelled}>
          <span className={styles.caption}>Fuso horário</span>
          <select className={styles.field} aria-label="Fuso horário" value={form.timeZone} disabled={readOnly} onChange={(e) => set({ timeZone: e.target.value })}>
            <option value="">{`Fuso do PC (${offsetLabel(localZone(), at)})`}</option>
            {zoneChoices.map((z) => (
              <option key={z} value={z}>
                {zoneLabel(z, at)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className={styles.labelled}>
        <span className={styles.caption}>Calendário</span>
        <select className={styles.field} aria-label="Calendário" value={form.calendarId} disabled={readOnly} onChange={(e) => set({ calendarId: e.target.value })}>
          {writable.map((c) => (
            <option key={c.id} value={c.id}>
              {`${c.title} · ${c.account}`}
            </option>
          ))}
          {!writable.some((c) => c.id === form.calendarId) && <option value={form.calendarId}>{calendar?.title ?? "Calendário"}</option>}
        </select>
      </label>
      <label className={styles.labelled}>
        <span className={styles.caption}>Local</span>
        <input className={styles.field} aria-label="Local" placeholder="Adicionar local" value={form.location} disabled={readOnly} onChange={(e) => set({ location: e.target.value })} />
      </label>
      <label className={styles.labelled}>
        <span className={styles.caption}>Link</span>
        <input className={styles.field} aria-label="Link" placeholder="URL ou link da reunião" value={form.url} disabled={readOnly} onChange={(e) => set({ url: e.target.value })} />
      </label>
      <label className={styles.labelled}>
        <span className={styles.caption}>Alerta</span>
        <select className={styles.field} aria-label="Alerta" value={String(form.alarm)} disabled={readOnly} onChange={(e) => set({ alarm: e.target.value === "null" ? null : Number(e.target.value) })}>
          {ALARMS.map((a) => (
            <option key={a.label} value={String(a.value)}>
              {a.label}
            </option>
          ))}
          {!ALARMS.some((a) => a.value === form.alarm) && <option value={String(form.alarm)}>{`${Math.abs(form.alarm ?? 0) / 60} min antes`}</option>}
        </select>
      </label>
      <label className={styles.labelled}>
        <span className={styles.caption}>Repetir</span>
        <select
          className={styles.field}
          aria-label="Repetir"
          value={rec.frequency ?? ""}
          disabled={lockedRec}
          onChange={(e) => set({ rec: editRec(rec, { frequency: (e.target.value || null) as Frequency | null }) })}
        >
          {FREQUENCIES.map((f) => (
            <option key={f.label} value={f.value ?? ""}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      {rec.frequency && (
        <div className={styles.recRow}>
          <label className={styles.row}>
            A cada
            <input className={`${styles.field} ${styles.short}`} type="number" min={1} aria-label="Intervalo" value={rec.interval} disabled={lockedRec} onChange={(e) => set({ rec: editRec(rec, { interval: Math.max(1, Number(e.target.value) || 1) }) })} />
          </label>
          <select className={styles.field} aria-label="Fim da repetição" value={rec.endMode} disabled={lockedRec} onChange={(e) => set({ rec: editRec(rec, { endMode: e.target.value as Form["rec"]["endMode"] }) })}>
            <option value="never">Sem fim</option>
            <option value="count">Após N vezes</option>
            <option value="until">Até a data</option>
          </select>
          {rec.endMode === "count" && (
            <label className={styles.row}>
              Termina após
              <input className={`${styles.field} ${styles.short}`} type="number" min={1} aria-label="Número de vezes" value={rec.endCount} disabled={lockedRec} onChange={(e) => set({ rec: editRec(rec, { endCount: Math.max(1, Number(e.target.value) || 1) }) })} />
              vezes
            </label>
          )}
          {rec.endMode === "until" && (
            <label className={styles.labelled}>
              <span className={styles.caption}>Termina em</span>
              <input className={styles.field} type="date" aria-label="Termina em" value={rec.endUntil} disabled={lockedRec} onChange={(e) => e.target.value && set({ rec: editRec(rec, { endUntil: e.target.value }) })} />
            </label>
          )}
          {(event?.recurrence?.rule_count ?? 0) > 1 ? (
            <div className={styles.caption}>Regra personalizada mantida: este evento tem mais de uma regra de repetição e o Wisp não as altera.</div>
          ) : !rec.touched && rec.original?.detail ? (
            <div className={styles.caption}>Regra personalizada (dias da semana ou do mês) mantida como está.</div>
          ) : null}
        </div>
      )}
      {event && event.attendees.length > 0 && (
        <section>
          <div className={styles.caption}>Convidados</div>
          <ul className={styles.guests}>
            {event.attendees.map((a) => (
              <li key={a.email ?? a.name}>
                <span>
                  <span aria-hidden className={styles.statusIcon} data-status={a.status}>
                    {STATUS_ICON[a.status] ?? "·"}
                  </span>{" "}
                  {a.name}
                  {a.organizer ? " (organizador)" : ""}
                  {a.me ? " (você)" : ""}
                </span>
                <span className={styles.caption}>{STATUS_LABEL[a.status] ?? a.status}</span>
              </li>
            ))}
          </ul>
          <div className={styles.caption}>Os convidados não podem ser editados por aqui.</div>
        </section>
      )}
      <label className={styles.labelled}>
        <span className={styles.caption}>Notas</span>
        <textarea className={`${styles.field} ${styles.notesField}`} aria-label="Notas" rows={4} value={form.notes} disabled={readOnly} onChange={(e) => set({ notes: e.target.value })} />
      </label>
      {event && (
        <div className={styles.brainRow}>
          {names.map((name) => (
            <span key={name} className={styles.row}>
              <button type="button" className={styles.pill} title="Abrir a nota no cérebro" onClick={() => void openBrainNote(name)}>
                {name}
              </button>
              <button type="button" className={styles.pill} title="Abrir nota no Obsidian" aria-label={`Abrir nota no Obsidian: ${name}`} onClick={() => void openInObsidian(name)}>
                Obsidian
              </button>
            </span>
          ))}
          {names.length === 0 && (
            <button type="button" className={styles.pill} onClick={() => void createMeetingNote()}>
              Criar nota da reunião
            </button>
          )}
        </div>
      )}
      <footer className={styles.detailFoot}>
        <button type="button" className={`${styles.pill} ${styles.accent}`} disabled={readOnly || !dirty || !valid} onClick={save} title="Ctrl+Enter">
          {event ? "Salvar" : "Criar"}
        </button>
        {event && (
          <button type="button" className={`${styles.pill} ${styles.danger}`} disabled={readOnly} onClick={() => agenda.requestDelete(event)}>
            Apagar
          </button>
        )}
      </footer>
    </aside>
  );
}
