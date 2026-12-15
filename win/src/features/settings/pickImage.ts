import { open } from "@tauri-apps/plugin-dialog";

/** The image picked in the system dialog (png, jpeg, gif or webp), or null when the user cancelled or no dialog is available (the path field stays as the fallback). */
export async function pickImage(title: string): Promise<string | null> {
  try {
    const chosen = await open({ multiple: false, title, filters: [{ name: "Imagens", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }] });
    return typeof chosen === "string" && chosen ? chosen : null;
  } catch {
    return null;
  }
}
