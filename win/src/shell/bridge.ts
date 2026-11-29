import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type ShellMode = "pill" | "panel" | "window";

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

export function readSidecar(): Promise<SidecarState> {
  return invoke<SidecarState>("sidecar_info");
}

export async function listenShell(handlers: {
  onSidecar: (s: SidecarState) => void;
  onToggle: () => void;
  onOpen: () => void;
  onClose: () => void;
  /** Ctrl+Alt+B while a meeting is recording. */
  onBookmark?: () => void;
}): Promise<() => void> {
  const offs = await Promise.all([
    listen<SidecarState>("sidecar://state", (e) => handlers.onSidecar(e.payload)),
    listen("shell://toggle", () => handlers.onToggle()),
    listen("shell://open", () => handlers.onOpen()),
    listen("shell://close", () => handlers.onClose()),
    listen("meetings://bookmark", () => handlers.onBookmark?.()),
  ]);
  return () => offs.forEach((off) => off());
}
