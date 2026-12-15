/** A request to open the Agenda on one event (a clicked notice). It waits here until the Agenda tab is mounted to take it. */
let pending: string | null = null;
const listeners = new Set<(id: string) => void>();

export function requestReveal(id: string): void {
  pending = id;
  for (const listener of listeners) listener(id);
}

/** The waiting request, once. */
export function takeReveal(): string | null {
  const id = pending;
  pending = null;
  return id;
}

export function onReveal(listener: (id: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
