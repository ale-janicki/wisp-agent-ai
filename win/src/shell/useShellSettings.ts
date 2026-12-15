import { useCallback, useEffect, useRef, useState } from "react";
import { createFeatureApi } from "../api/feature";
import type { SidecarInfo } from "../api/types";
import type { SettingsState } from "../features/settings/types";
import type { NoticeSettings } from "../notices";
import { applyTheme } from "../features/settings/theme";

const REFRESH_MS = 30_000;

export type ShellSettings = {
  /** False until Ajustes answered once. */
  loaded: boolean;
  /** The brain folder exists: the Brain tab is available. */
  brain: boolean;
  setupFinished: boolean;
  version: string;
};

const unknown: ShellSettings = { loaded: false, brain: true, setupFinished: true, version: "" };

/** What the shell reads from Ajustes: which tabs apply, the setup state and the notice switches (the persona has its own hook). */
export function useShellSettings(info: SidecarInfo | null, fetchImpl: typeof fetch | undefined, refreshKey: unknown) {
  const [settings, setSettings] = useState<ShellSettings>(unknown);
  const latestNotices = useRef<NoticeSettings | null>(null);

  const api = useCallback(() => (info ? createFeatureApi(info, "settings", fetchImpl) : null), [info, fetchImpl]);

  const fetchState = useCallback(async (): Promise<SettingsState | null> => {
    const client = api();
    if (!client) return null;
    try {
      return await client.get<SettingsState>("/state");
    } catch {
      return null;
    }
  }, [api]);

  const load = useCallback(async () => {
    const state = await fetchState();
    if (!state) return;
    latestNotices.current = state.notices ?? null;
    applyTheme(state.theme);
    setSettings({
      loaded: true,
      brain: Boolean(state.paths?.brain) && !state.paths?.brain_missing,
      setupFinished: state.setup_finished !== false,
      version: state.version ?? "",
    });
  }, [fetchState]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, refreshKey]);

  /** The notice switches, read fresh each time so a change in Ajustes counts at once. */
  const noticeSettings = useCallback(async (): Promise<NoticeSettings | null> => (await fetchState())?.notices ?? null, [fetchState]);

  /** The notice switches from the last periodic read, for work that runs on a timer and needs no fresher answer. */
  const lastNoticeSettings = useCallback((): NoticeSettings | null => latestNotices.current, []);

  return { settings, noticeSettings, lastNoticeSettings };
}
