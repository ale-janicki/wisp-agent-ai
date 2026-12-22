import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** "pill" is the resting strip; "active" widens it to show a line of text; "notice" drops a notice card under it. */
export type ShellMode = "pill" | "active" | "notice" | "panel" | "window";

export type SidecarState =
  /** `step` is what is being done now; `fresh` is true while the runtime is installed for the first time on this PC. */
  | { status: "preparing"; step?: string | null; fresh?: boolean }
  | { status: "ready"; port: number; token: string }
  | { status: "failed"; message: string; fresh?: boolean };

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

/** True in the separate pill window (the regular window is open and minimized, or a meeting records): that page draws only the pill. */
export const isPillWindow = (): boolean => inTauri() && getCurrentWindow().label === "pill";

/** A click on the separate pill: the regular window comes back from the taskbar and takes the keyboard. */
export async function focusWindow(): Promise<void> {
  if (inTauri()) await invoke("focus_window");
}

/** Whether a meeting is being recorded, as the app (Rust) knows it. */
export async function recordingActive(): Promise<boolean> {
  return inTauri() ? invoke<boolean>("recording_active") : false;
}

/** Follows the recording on and off. */
export function listenRecording(onChange: (active: boolean) => void): Promise<() => void> {
  return listen<boolean>("shell://recording", (e) => onChange(e.payload));
}

/** The failed pill's "Tentar de novo": the app prepares and starts its server again. */
export async function retrySidecar(): Promise<boolean> {
  return inTauri() ? invoke<boolean>("retry_sidecar") : false;
}

/** Installs the update the server verified, named by its opaque id (the app reads the file and digest from the server record), and starts the app again; the app exits, so this only returns on a failure. */
export async function applyUpdate(updateId: string): Promise<void> {
  if (!inTauri()) throw new Error("A atualização no app só funciona no Wisp instalado.");
  await invoke("apply_update", { updateId });
}

export async function quit(): Promise<void> {
  if (inTauri()) await invoke("quit_app");
}

/** Opens a web link in the default browser, or a local file with its default app (programs are only revealed). */
export async function openTarget(target: string): Promise<void> {
  if (inTauri()) await invoke("open_target", { target });
}

/** Opens the third-party notices (licence texts) that ship inside the installer; false outside the app, where there is no installer. */
export async function openNotices(): Promise<boolean> {
  if (!inTauri()) return false;
  await invoke("open_notices");
  return true;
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
