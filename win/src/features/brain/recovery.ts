import { keepUnsaved, logLine } from "../../shell/bridge";
import type { BrainApi } from "./api";

export type Kept = "recovered" | "stashed" | "lost";

const say = (message: string) => {
  console.error(message);
  void logLine(message).catch(() => undefined);
};

/** Edits that no copy could hold (the sidecar and the local folder both refused): kept in memory so the screen can say so and try again. */
const stranded = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export const strandedPaths = (): string[] => [...stranded.keys()];
export const subscribeStranded = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * Keeps text the disk would not take: first brain-recuperado through the sidecar, then the app's local recovered folder, and only then
 * `lost` (logged, and held in memory). Never throws; the caller decides what to show.
 */
export async function keepCopy(api: BrainApi, path: string, text: string): Promise<Kept> {
  try {
    await api.recover(path, text);
    stranded.delete(path);
    return "recovered";
  } catch (e) {
    say(`brain: no recovery copy of ${path} through the sidecar (${e instanceof Error ? e.message : String(e)})`);
  }
  try {
    const file = await keepUnsaved(path.slice(path.lastIndexOf("/") + 1) || "nota", text);
    if (file) {
      stranded.delete(path);
      return "stashed";
    }
  } catch (e) {
    say(`brain: no local recovery copy of ${path} (${e instanceof Error ? e.message : String(e)})`);
  }
  say(`brain: EDIT OF ${path} NOT SAVED and no copy could be kept (${text.length} characters held in memory)`);
  stranded.set(path, text);
  changed();
  return "lost";
}

/** Tries again to keep every stranded edit; returns what is still stranded. */
export async function retryStranded(api: BrainApi): Promise<string[]> {
  for (const [path, text] of [...stranded]) await keepCopy(api, path, text);
  changed();
  return strandedPaths();
}
