import { getVersion } from "@tauri-apps/api/app";

const insideTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The installed app's version (what the release feed is compared with); `fallback` outside Tauri or when it cannot be read. */
export const appVersion = async (fallback: string): Promise<string> => (insideTauri() ? getVersion().catch(() => fallback) : fallback);
