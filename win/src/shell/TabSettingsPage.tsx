import { useCallback, useEffect, useState } from "react";
import { AutomationsPane } from "../features/settings/AutomationsPane";
import { GeneralPane, TelegramGroup } from "../features/settings/GeneralPane";
import { ModelPane } from "../features/settings/ModelPane";
import { SECTION_KEY } from "../features/settings/SettingsTab";
import type { SettingsState } from "../features/settings/types";
import { Detail } from "../features/settings/ui";
import { useFeatureApi, useShell } from "./context";
import { ChevronLeftIcon } from "./icons";
import styles from "./TabSettingsPage.module.css";

/** Which Ajustes section a tab's gear leads to (the Mac's TabSettings.fullSection); tabs without one have no gear. */
const SECTION_OF: Record<string, "model" | "general" | "integrations"> = {
  conversa: "model",
  brain: "general",
  agenda: "general",
  meetings: "general",
  mymac: "general",
  music: "integrations",
};

export const hasTabSettings = (tabId: string): boolean => tabId in SECTION_OF;

/** Tabs that draw their own gear in their header (Conversa), so the shell does not float one over the content. */
export const hasHeaderGear = (tabId: string): boolean => tabId === "conversa";

/** The Telegram block of the Conversa settings: the bot's state as the sidebar sees it, then connect / check / disconnect. */
function ConversaTelegram() {
  const { session } = useShell();
  const view = session.state.telegram;
  const text = !view?.enabled
    ? "Telegram desligado: conecte o bot abaixo para ver os tópicos e continuar conversas no celular."
    : view.status.state === "up"
      ? "Bot no ar."
      : view.status.state === "down"
        ? `Bot fora: ${view.status.detail ?? "sem resposta"}`
        : "Verificando o bot…";
  return (
    <>
      <Detail text={text} />
      <TelegramGroup onChanged={() => void session.refreshTelegram(true)} />
    </>
  );
}

type Props = { tabId: string; title: string; onBack: () => void; onAll: () => void; onSetup: () => void };

/** The tab's own settings page. Conversa shows its own blocks (engine, permission, Telegram); the other tabs show the whole Ajustes section theirs live in. */
export function TabSettingsPage({ tabId, title, onBack, onAll, onSetup }: Props) {
  const api = useFeatureApi("settings");
  const [state, setState] = useState<SettingsState | null>(null);
  const [failed, setFailed] = useState(false);
  const section = SECTION_OF[tabId];

  const reload = useCallback(async () => {
    try {
      setState(await api.get<SettingsState>("/state"));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [api]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const all = () => {
    try {
      localStorage.setItem(SECTION_KEY, section ?? "general");
    } catch {}
    onAll();
  };

  return (
    <section className={styles.page} aria-label={`Ajustes de ${title}`}>
      <header className={styles.head}>
        <button type="button" className={styles.pill} onClick={onBack}>
          <ChevronLeftIcon size={14} />
          Voltar
        </button>
        <h2 className={styles.title}>{`Ajustes de ${title}`}</h2>
        <button type="button" className={styles.pill} onClick={all}>
          Todos os ajustes
        </button>
      </header>
      <div className={styles.body}>
        {!state && <p className={styles.note}>{failed ? "Não consegui ler os ajustes." : "Lendo os ajustes…"}</p>}
        {state && section === "model" && (
          <>
            <ModelPane state={state} reload={reload} />
            <ConversaTelegram />
          </>
        )}
        {state && section === "general" && <GeneralPane state={state} reload={reload} openSetup={onSetup} />}
        {state && section === "integrations" && <AutomationsPane state={state} />}
      </div>
    </section>
  );
}
