/** Undo for what the Agenda wrote: create, change and delete, 30 deep (the Mac's CalendarEditor). It only talks to the sidecar's event routes. */
import type { CalEvent } from "./calendar";
import { isEmpty, previousBody, recreateBody } from "./form";
import type { ApiEvent, Scope } from "./types";

type Fields = Record<string, unknown>;

export type UndoWriter = {
  create: (body: Fields) => Promise<ApiEvent>;
  update: (id: string, body: Fields, scope: Scope) => Promise<ApiEvent>;
  remove: (id: string, scope: Scope) => Promise<void>;
  /** The first occurrence's series, whose start and end are what "all" edits move; null when it cannot be read. */
  master: (event: CalEvent) => Promise<CalEvent | null>;
};

type Inverse =
  | { kind: "deleteCreated"; id: string }
  | { kind: "restore"; id: string; body: Fields; scope: Scope; caveat: string | null }
  | { kind: "recreate"; body: Fields; originalId: string; caveat: string | null };

type Entry = { label: string; inverse: Inverse };

export const GONE = "Esse evento não existe mais, então não há o que desfazer.";
/** Said once, the first time a write on a whole series (or "this and the following") is not put on the undo stack. */
export const NO_SERIES_UNDO = "Não dá para desfazer em séries.";
const LIMIT = 30;

const notFound = (error: unknown): boolean => typeof error === "object" && error !== null && (error as { status?: number }).status === 404;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export class UndoStack {
  private stack: Entry[] = [];
  private noticePending = false;
  private noticeGiven = false;

  constructor(private readonly writer: UndoWriter) {}

  get canUndo(): boolean {
    return this.stack.length > 0;
  }

  /** The one-time "no undo for series" message, or null when there is nothing to say now. */
  takeNotice(): string | null {
    if (!this.noticePending || this.noticeGiven) return null;
    this.noticePending = false;
    this.noticeGiven = true;
    return NO_SERIES_UNDO;
  }

  private push(label: string, inverse: Inverse) {
    this.stack.push({ label, inverse });
    if (this.stack.length > LIMIT) this.stack.splice(0, this.stack.length - LIMIT);
  }

  async create(body: Fields): Promise<ApiEvent> {
    const made = await this.writer.create(body);
    this.push(`criar "${made.title}"`, { kind: "deleteCreated", id: made.id });
    return made;
  }

  async update(event: CalEvent, body: Fields, scope: Scope): Promise<ApiEvent> {
    if (isEmpty(body)) throw new Error("Nada mudou.");
    const series = event.recurring ? scope : "thisOnly";
    let back = previousBody(event, body);
    if (series === "all" && event.recurring && ("start" in body || "end" in body || "all_day" in body)) {
      const master = await this.writer.master(event).catch(() => null);
      if (master) back = { ...back, ...previousBody(master, body) };
    }
    const result = await this.writer.update(event.id, body, series);
    if (series === "thisAndFuture") {
      this.noticePending = true;
      return result;
    }
    const target = series === "all" && event.recurring ? (event.recurring_event_id ?? result.id) : result.id;
    this.push(`alterar "${event.title}"`, {
      kind: "restore",
      id: target,
      body: back,
      scope: series === "all" ? "all" : "thisOnly",
      caveat: null,
    });
    return result;
  }

  async remove(event: CalEvent, scope: Scope): Promise<void> {
    const series = event.recurring ? scope : "thisOnly";
    if (series !== "thisOnly") {
      await this.writer.remove(event.id, series);
      this.noticePending = true;
      return;
    }
    const caveats: string[] = [];
    const body = recreateBody(event);
    if (event.recurring) {
      delete body.recurrence;
      caveats.push("uma ocorrência não volta para a série, então ela volta como evento avulso");
      if (event.recurrence?.detail) caveats.push("os dias da semana ou do mês da regra não são restaurados");
    }
    if (event.attendees.some((a) => !a.me)) caveats.push("os convidados não são restaurados e os cancelamentos já enviados não são desfeitos");
    await this.writer.remove(event.id, series);
    this.push(`apagar "${event.title}"`, { kind: "recreate", body, originalId: event.id, caveat: caveats.length ? caveats.join("; ") : null });
  }

  /** Undoes the last write. Returns what to tell the user, or null when there was nothing to undo. */
  async undo(): Promise<string | null> {
    const entry = this.stack.pop();
    if (!entry) return null;
    const inverse = entry.inverse;
    try {
      if (inverse.kind === "deleteCreated") await this.writer.remove(inverse.id, "all");
      else if (inverse.kind === "restore") await this.writer.update(inverse.id, inverse.body, inverse.scope);
      else this.remap(inverse.originalId, (await this.writer.create(inverse.body)).id);
    } catch (error) {
      if (notFound(error)) throw new Error(GONE);
      this.stack.push(entry);
      throw error;
    }
    const caveat = inverse.kind === "deleteCreated" ? null : inverse.caveat;
    return `Desfeito: ${entry.label}${caveat ? `. ${capital(caveat)}.` : ""}`;
  }

  private remap(from: string, to: string) {
    if (from === to) return;
    this.stack = this.stack.map((entry) => {
      const i = entry.inverse;
      if (i.kind === "deleteCreated" && i.id === from) return { ...entry, inverse: { ...i, id: to } };
      if (i.kind === "restore" && i.id === from) return { ...entry, inverse: { ...i, id: to } };
      if (i.kind === "recreate" && i.originalId === from) return { ...entry, inverse: { ...i, originalId: to } };
      return entry;
    });
  }
}
