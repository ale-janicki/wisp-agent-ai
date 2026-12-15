import { createContext, useContext } from "react";

/** One sentence at the foot of Ajustes (a save that failed, a settings file that was set aside): the Mac's `settings.notice`. */
export const SettingsNoticeContext = createContext<(text: string | null) => void>(() => {});
export const useSettingsNotice = () => useContext(SettingsNoticeContext);

export const saveFailed = (error: unknown): string => {
  const why = error instanceof Error && error.message ? `: ${error.message}` : "";
  return `Não consegui salvar os ajustes${why}`;
};
