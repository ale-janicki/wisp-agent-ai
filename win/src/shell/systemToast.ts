import type { Notice, NoticeKind } from "../notices";

/** The notices that matter with the panel closed and another program in front: the Mac's meeting (and agenda) system notifications. */
export const TOAST_KINDS: readonly NoticeKind[] = ["meeting", "invite", "reminder"];

const insideTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The same notice as a Windows toast. A no-op outside the app and for the kinds that stay in-app; never throws (the card is the primary alert). */
export async function showToast(notice: Notice): Promise<void> {
  if (!insideTauri() || !TOAST_KINDS.includes(notice.kind)) return;
  try {
    const { isPermissionGranted, requestPermission, sendNotification } = await import("@tauri-apps/plugin-notification");
    if (!(await isPermissionGranted()) && (await requestPermission()) !== "granted") return;
    sendNotification({ title: notice.title, body: notice.preview });
  } catch {
    // no toast: the in-app card still shows
  }
}
