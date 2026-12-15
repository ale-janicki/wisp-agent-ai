/**
 * Tauri runs each `invoke` as its own task, so two writes sent back to back may reach the shell in either order and
 * a fast typist sees letters swapped. One chain per terminal makes each write wait for the one before it.
 */
export type OrderedWriter = (id: string, data: string) => Promise<void>;

export function orderedWriter(send: (id: string, data: string) => Promise<void>, onError: (id: string, error: unknown) => void): OrderedWriter {
  const tails = new Map<string, Promise<void>>();
  return (id, data) => {
    const previous = tails.get(id) ?? Promise.resolve();
    const next = previous.then(() => send(id, data)).catch((error: unknown) => onError(id, error));
    tails.set(id, next);
    void next.then(() => {
      if (tails.get(id) === next) tails.delete(id);
    });
    return next;
  };
}
