import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** "pill" is the resting strip; "active" widens it to show a line of text; "notice" drops a notice card under it. */
export type ShellMode = "pill" | "active" | "notice" | "panel" | "window";

export type SidecarState =
  | { status: "preparing" }
  | { status: "ready"; port: number; token: string }
  | { status: "failed"; message: string };

export const inTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function setMode(mode: ShellMode, focus = false): Promise<void> {
  if (inTauri()) await invoke("set_mode", { mode, focus });
}

export async function movePill(grab: number): Promise<void> {
  if (inTauri()) await invoke("shell_move_pill", { grab });
}

export async function dropPill(): Promise<void> {
  if (inTauri()) await invoke("shell_drop_pill");
}

/** "window" when the app was left open as a window and came back as one, otherwise "pill". */
export async function initialMode(): Promise<ShellMode> {
  return inTauri() ? invoke<ShellMode>("shell_initial_mode") : "pill";
}

/** Full screen for the window and back (F11); the pill and the panel never go full screen. */
export async function toggleFullscreen(): Promise<void> {
  if (inTauri()) await invoke("toggle_fullscreen");
}

/** The persona picture as a data URL, or null when the file is missing, too big or not a picture. */
export async function avatarImage(path: string): Promise<string | null> {
  return inTauri() ? invoke<string | null>("avatar_image", { path }) : null;
}

export async function quit(): Promise<void> {
  if (inTauri()) await invoke("quit_app");
}

/** Opens a web link in the default browser, or a local file with its default app (programs are only revealed). */
export async function openTarget(target: string): Promise<void> {
  if (inTauri()) await invoke("open_target", { target });
}

/** Shows a local file selected in Explorer. */
export async function revealPath(path: string): Promise<void> {
  if (inTauri()) await invoke("reveal_path", { path });
}

/** Leaves a line in the app log. */
export async function logLine(message: string): Promise<void> {
  if (inTauri()) await invoke("log_line", { message });
}

/** Writes an edit nothing else could take into the local recovered folder; returns the file, or null outside the app. */
export async function keepUnsaved(name: string, text: string): Promise<string | null> {
  return inTauri() ? invoke<string>("keep_unsaved", { name, text }) : null;
}

export function readSidecar(): Promise<SidecarState> {
  return invoke<SidecarState>("sidecar_info");
}

export async function listenShell(handlers: {
  onSidecar: (s: SidecarState) => void;
  onToggle: () => void;
  onOpen: () => void;
  onClose: () => void;
  /** The tray offered to open the next meeting in the Agenda. */
  onAgenda?: () => void;
  /** Quit was asked (tray Sair): flush what is pending, then call quit(). */
  onQuit?: () => void;
  /** Ctrl+Alt+B while a meeting is recording. */
  onBookmark?: () => void;
}): Promise<() => void> {
  const offs = await Promise.all([
    listen<SidecarState>("sidecar://state", (e) => handlers.onSidecar(e.payload)),
    listen("shell://toggle", () => handlers.onToggle()),
    listen("shell://open", () => handlers.onOpen()),
    listen("shell://close", () => handlers.onClose()),
    listen("shell://agenda", () => handlers.onAgenda?.()),
    listen("shell://quit", () => handlers.onQuit?.()),
    listen("meetings://bookmark", () => handlers.onBookmark?.()),
  ]);
  return () => offs.forEach((off) => off());
}
