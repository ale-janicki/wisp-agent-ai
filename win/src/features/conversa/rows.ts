import type { Block, Message } from "../../api/types";
import { collectTools, liveOnlyTools, type Note, type ToolEntry } from "../../state/chat";

export type Row =
  | { kind: "user"; key: string; message: Message }
  | { kind: "text"; key: string; text: string }
  | { kind: "note"; key: string; text: string }
  | { kind: "tools"; key: string; entries: ToolEntry[] };

const hasText = (m: Message) => m.blocks.some((b) => b.type === "text" && b.text !== "");

/**
 * The transcript as the Mac draws it: every run of tool calls, across the assistant turns and the
 * tool-result messages between them, becomes one row; any visible text ends the run. The app's own notes
 * sit between the messages where they arrived (`at` messages in), the rest at the end.
 */
export function buildRows(messages: Message[], live: Block[], notes: Note[] = []): Row[] {
  const tools = collectTools(messages, live);
  const rows: Row[] = [];
  const placed = new Set<string>();
  const waiting = notes.map((note, n) => ({ ...note, key: `note-${n}` }));
  const addNotes = (before: number) => {
    while (waiting.length > 0 && waiting[0]!.at <= before) {
      const note = waiting.shift()!;
      rows.push({ kind: "note", key: note.key, text: note.text });
    }
  };
  const addTool = (id: string) => {
    const entry = tools.get(id);
    if (!entry || placed.has(id)) return;
    placed.add(id);
    const last = rows[rows.length - 1];
    if (last?.kind === "tools") last.entries.push(entry);
    else rows.push({ kind: "tools", key: `tools-${id}`, entries: [entry] });
  };
  messages.forEach((message, i) => {
    addNotes(i);
    if (message.role === "system") {
      const text = message.blocks.map((b) => (b.type === "text" ? b.text : "")).join("");
      if (text.trim()) rows.push({ kind: "note", key: `sys${i}`, text });
      return;
    }
    if (message.role === "user") {
      if (hasText(message)) rows.push({ kind: "user", key: `m${i}`, message });
      return;
    }
    message.blocks.forEach((b, j) => {
      if (b.type === "text") {
        if (b.text.trim()) rows.push({ kind: "text", key: `m${i}-${j}`, text: b.text });
      } else if (b.type === "tool_use") addTool(b.id);
    });
  });
  for (const b of liveOnlyTools(messages, live)) addTool(b.id);
  addNotes(Infinity);
  return rows;
}
