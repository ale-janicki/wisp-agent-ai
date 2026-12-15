import { logLine } from "./bridge";

/** Writes that must finish before the app exits (the Mac's QuitFlush). A tab registers its own while it has something pending. */
type Flush = () => void | Promise<void>;

const pending = new Map<string | symbol, Flush>();
export const QUIT_WAIT_MS = 3000;

/** Registers a flush; the same `key` registered twice (two views of one thing) runs once. Returns the way to take it back. */
export function onQuitFlush(flush: Flush, key: string | symbol = Symbol("flush")): () => void {
  pending.set(key, flush);
  return () => {
    if (pending.get(key) === flush) pending.delete(key);
  };
}

/** Moves focus out of the field being edited so its blur handlers save, then waits for every registered flush, at most `wait` ms. */
export async function flushForQuit(wait = QUIT_WAIT_MS): Promise<void> {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  const all = Promise.allSettled(
    [...pending.values()].map((flush) =>
      Promise.resolve()
        .then(flush)
        .catch((error: unknown) => {
          void logLine(`quit flush failed: ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
          throw error;
        }),
    ),
  );
  await Promise.race([all, new Promise((resolve) => setTimeout(resolve, wait))]);
}
