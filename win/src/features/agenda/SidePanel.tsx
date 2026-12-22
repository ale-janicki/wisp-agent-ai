import { useEffect, useState, type CSSProperties } from "react";
import { CheckIcon, CloseIcon, LockIcon } from "../../shell/icons";
import { useRichApi } from "../home/richApi";
import { startOfDay } from "./calendar";
import { ConnectAccounts } from "./ConnectAccounts";
import { connectingProvider, reminderRemedies } from "./providers";
import type { Agenda } from "./useAgenda";
import type { Account, CalendarInfo, Reminder, Status } from "./types";
import { searchZones, zoneLabel } from "./zones";
import styles from "./AgendaTab.module.css";

type Props = { agenda: Agenda; status: Status; now: Date; reloadStatus: () => Promise<unknown> };

const clock = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", hour12: false });

function dueText(r: Reminder, now: Date): { text: string; overdue: boolean } {
  const due = new Date(r.due);
  const day = new Date(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
  const today = startOfDay(now);
  const overdue = day < today;
  const timed = due.getUTCHours() !== 0 || due.getUTCMinutes() !== 0;
  return { text: timed ? clock.format(due) : overdue ? "atrasado" : "hoje", overdue };
}

export function SidePanel({ agenda, status, now, reloadStatus }: Props) {
  const api = useRichApi("agenda");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const { loadReminders } = agenda;
  useEffect(() => void loadReminders(), [loadReminders]);

  const byAccount = new Map<string, CalendarInfo[]>();
  for (const c of agenda.calendars) byAccount.set(`${c.provider}|${c.account}`, [...(byAccount.get(`${c.provider}|${c.account}`) ?? []), c]);
  const accounts: Account[] = status.accounts ?? (status.email ? [{ id: status.email, email: status.email, provider: "google", state: "ok", message: null }] : []);
  const zones = agenda.prefs.secondary_zones;
  const setZones = (next: string[]) => agenda.savePrefs({ secondary_zones: next });
  const signOut = (account: Account) => void api.post("/signout", { account: account.email, provider: account.provider }).then(() => Promise.all([reloadStatus(), agenda.loadCalendars()]));
  // Google and Microsoft sign in again through the browser; iCloud needs its app password typed again.
  const reconnect = (account: Account) => (account.provider === "icloud" ? setAdding(true) : void api.post("/connect", { provider: account.provider }).then(reloadStatus));

  return (
    <aside className={styles.side} aria-label="Calendários, lembretes e fusos">
      <section className={styles.sideSection}>
        <div className={styles.caption}>Calendários</div>
        {accounts.map((account) => {
          const list = byAccount.get(`${account.provider}|${account.email}`) ?? [];
          const allOn = list.length > 0 && list.every((c) => c.visible);
          return (
            <div key={account.id} className={styles.accountBox}>
              <div className={styles.account}>
                <label className={styles.accountName} title={account.email}>
                  <input type="checkbox" checked={allOn} aria-label={`Mostrar tudo de ${account.email}`} onChange={() => agenda.setCalendarVisible(list.map((c) => c.id), !allOn)} /> {account.email}
                </label>
                <button type="button" className={styles.icon} aria-label={`Desconectar ${account.email}`} title="Desconectar" onClick={() => signOut(account)}>
                  <CloseIcon size={10} />
                </button>
              </div>
              {account.state === "reconnect" && (
                <div className={styles.caption} role="status">
                  {account.message}{" "}
                  <button type="button" className={styles.linkButton} onClick={() => reconnect(account)}>
                    Reconectar
                  </button>
                </div>
              )}
              {list.map((c) => (
                <button key={c.id} type="button" role="checkbox" aria-checked={c.visible} className={`${styles.calendarRow} ${c.visible ? "" : styles.calendarOff}`} style={{ "--cal": c.color } as CSSProperties} onClick={() => agenda.setCalendarVisible([c.id], !c.visible)}>
                  <span className={`${styles.swatch} ${c.visible ? styles.swatchOn : ""}`} aria-hidden>
                    {c.visible && <CheckIcon size={9} />}
                  </span>
                  <span className={styles.calendarName}>{c.title}</span>
                  {!c.writable && <LockIcon size={10} />}
                </button>
              ))}
            </div>
          );
        })}
        {status.connecting ? (
          <div className={styles.caption} role="status">
            Termine o login no navegador.{" "}
            <button type="button" className={styles.linkButton} onClick={() => void api.post("/cancel", { provider: connectingProvider(status) }).then(reloadStatus)}>
              Cancelar
            </button>
          </div>
        ) : (
          <button type="button" className={styles.pill} aria-expanded={adding} onClick={() => setAdding((open) => !open)}>
            {adding ? "Fechar" : "Conectar outra conta"}
          </button>
        )}
        {adding && <ConnectAccounts status={status} reload={reloadStatus} />}
      </section>
      <section className={styles.sideSection}>
        <div className={styles.caption}>Lembretes de hoje</div>
        {agenda.reminders.access === "granted" ? (
          <>
            {agenda.reminders.items.length === 0 && <div className={styles.caption}>{agenda.remindersBusy ? "Carregando…" : "Nada para hoje"}</div>}
            {agenda.reminders.items.map((r) => {
              const due = dueText(r, now);
              return (
                <div key={r.id} className={styles.reminder}>
                  <button type="button" className={`${styles.check} ${due.overdue ? styles.overdue : ""}`} aria-label={`Concluir ${r.title}`} title="Concluir" onClick={() => void agenda.completeReminder(r)} />
                  <div>
                    <div>{r.title}</div>
                    <div className={`${styles.caption} ${due.overdue ? styles.overdue : ""}`}>{due.text}</div>
                  </div>
                </div>
              );
            })}
          </>
        ) : (
          <div className={styles.caption}>
            {agenda.reminders.access === "denied" ? (
              <>
                Sem acesso aos lembretes.
                {reminderRemedies(accounts).map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </>
            ) : (
              "Não consegui ler os lembretes agora."
            )}
          </div>
        )}
      </section>
      <section className={styles.sideSection}>
        <div className={styles.caption}>Fusos horários extras</div>
        {zones.map((z) => (
          <div key={z} className={styles.account}>
            <span className={styles.accountName}>{zoneLabel(z, now)}</span>
            <button type="button" className={styles.icon} aria-label={`Remover ${z}`} onClick={() => setZones(zones.filter((x) => x !== z))}>
              <CloseIcon size={10} />
            </button>
          </div>
        ))}
        <input className={styles.field} placeholder="Adicionar fuso" aria-label="Adicionar fuso" value={query} onChange={(e) => setQuery(e.target.value)} />
        {query &&
          searchZones(query, 5).map((z) => (
            <button
              key={z}
              type="button"
              className={styles.linkRow}
              onClick={() => {
                if (!zones.includes(z)) setZones([...zones, z]);
                setQuery("");
              }}
            >
              {zoneLabel(z, now)}
            </button>
          ))}
      </section>
    </aside>
  );
}
