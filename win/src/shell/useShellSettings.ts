import { useCallback, useEffect, useRef, useState } from "react";
import { createFeatureApi } from "../api/feature";
import type { SidecarInfo } from "../api/types";
import type { SettingsState } from "../features/settings/types";
import type { NoticeSettings } from "../notices";
import { avatarImage } from "./bridge";

const REFRESH_MS = 30_000;

export type ShellSettings = {
  /** False until Ajustes answered once. */
  loaded: boolean;
  /** The persona's name (the profile's), "Wisp" until known. */
  persona: string;
  /** The persona's picture as a data URL, or null for the drawn mascot. */
  avatar: string | null;
  /** The brain folder exists: the Brain tab is available. */
  brain: boolean;
  setupFinished: boolean;
  version: string;
};

const unknown: ShellSettings = { loaded: false, persona: "Wisp", avatar: null, brain: true, setupFinished: true, version: "" };

/** What the shell reads from Ajustes: the persona (name and picture), which tabs apply and the notice switches. */
export function useShellSettings(info: SidecarInfo | null, fetchImpl: typeof fetch | undefined, refreshKey: unknown) {
  const [settings, setSettings] = useState<ShellSettings>(unknown);
  const picture = useRef<{ path: string; url: string | null } | null>(null);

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
    const path = state.profile?.avatar ?? null;
    if (path && picture.current?.path !== path) {
      const url = await avatarImage(path).catch(() => null);
      picture.current = { path, url };
    }
    if (!path) picture.current = null;
    setSettings({
      loaded: true,
      persona: state.profile?.name || "Wisp",
      avatar: picture.current?.url ?? null,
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

  return { settings, noticeSettings };
}
