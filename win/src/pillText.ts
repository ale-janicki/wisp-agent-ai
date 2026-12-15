/** How long the pill keeps a result or a failure on its band before folding back (the Mac's transientDuration). */
export const TRANSIENT_MS = 4000;
const BODY_LIMIT = 60;
const SUMMARY_LIMIT = 80;

export const AWAITING_APPROVAL = "esperando tua aprovação";
export const FAILED_TEXT = "erro — retomar";

/** "Ferramenta: resumo", where the summary is the first text field of the input in key order (the Mac's decoder). */
export function toolStep(name: string, input: unknown): string {
  const fields = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const first = Object.keys(fields)
    .sort()
    .map((key) => fields[key])
    .find((value): value is string => typeof value === "string");
  const summary = (first ?? "").slice(0, SUMMARY_LIMIT);
  return summary ? `${name}: ${summary}` : name;
}

/** What the band says when a turn ends: the reply's status line, else the first characters of the answer. */
export function resultText(status: string | null | undefined, text: string | undefined): string | null {
  if (status && status.trim()) return status;
  const body = (text ?? "").trim().slice(0, BODY_LIMIT);
  return body || null;
}

/** The pill band's text, most urgent first: a failure, what is running, a result that has not folded yet. */
export function bandText(state: { failed: string | null; step: string | null; thinking: boolean; transient: string | null; persona: string }): string | null {
  if (state.failed) return state.failed;
  if (state.thinking) return state.step ?? `${state.persona} pensando…`;
  return state.transient;
}
