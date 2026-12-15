import { useCallback, useEffect, useState } from "react";
import { AutomationsPane } from "../features/settings/AutomationsPane";
import { GeneralPane } from "../features/settings/GeneralPane";
import { ModelPane } from "../features/settings/ModelPane";
import { SECTION_KEY } from "../features/settings/SettingsTab";
import type { SettingsState } from "../features/settings/types";
import { useFeatureApi } from "./context";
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

type Props = { tabId: string; title: string; onBack: () => void; onAll: () => void; onSetup: () => void };

/** The tab's own settings page. On Windows it shows the whole Ajustes section the Mac's blocks live in, not each block alone. */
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
        {state && section === "model" && <ModelPane state={state} reload={reload} />}
        {state && section === "general" && <GeneralPane state={state} reload={reload} openSetup={onSetup} />}
        {state && section === "integrations" && <AutomationsPane state={state} />}
      </div>
    </section>
  );
}
