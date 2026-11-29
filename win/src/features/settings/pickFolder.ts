import { open } from "@tauri-apps/plugin-dialog";

/** The folder the user picked in the system dialog, or null when they cancelled or the dialog is not available (the text field stays as the fallback). */
export async function pickFolder(title: string): Promise<string | null> {
  try {
    const chosen = await open({ directory: true, multiple: false, title });
    return typeof chosen === "string" && chosen ? chosen : null;
  } catch {
    return null;
  }
}
