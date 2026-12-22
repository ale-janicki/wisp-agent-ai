/** The brain note of a meeting and the wikilinks of an event (the Mac's MeetingNote and BrainLinks). */
import type { CalEvent } from "./calendar";
import { wallClock, localZone } from "./zones";

export const FOLDER = "meetings";
const two = (n: number) => String(n).padStart(2, "0");

export function slug(title: string): string {
  const folded = title.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const out = folded.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return out ? out.slice(0, 60).replace(/-+$/, "") : "reuniao";
}

const stamp = (date: Date, zone: string): string => {
  const w = wallClock(date, zone);
  return `${w.year}-${two(w.month)}-${two(w.day)} ${two(w.hour)}:${two(w.minute)}`;
};

export function fileName(event: CalEvent, zone = event.time_zone || localZone()): string {
  const w = wallClock(event.start, zone);
  return `${w.year}-${two(w.month)}-${two(w.day)}-${two(w.hour)}h${two(w.minute)}m-${slug(event.title)}`;
}

export function markdown(event: CalEvent, calendarTitle: string | undefined, now: Date, zone = event.time_zone || localZone()): string {
  const names = event.attendees.filter((a) => !a.me).map((a) => a.name);
  const when = stamp(event.start, zone);
  const lines = [
    "---", `date: ${when}`, "tags:", "  - meeting", `context: ${event.title}`, `attendees: ${names.length ? `[${names.join(", ")}]` : "[]"}`, "status: active",
    `created: ${stamp(now, zone)}`, `aliases: [${when} — ${event.title}]`, "---", "", `# Meeting — ${when} — ${event.title}`, "", "## TL;DR", "", "", "## Context",
  ];
  if (calendarTitle) lines.push(`- Calendar: ${calendarTitle}`);
  if (event.location) lines.push(`- Location: ${event.location}`);
  if (event.meeting) lines.push(`- Link: ${event.meeting.url}`);
  lines.push("", "## Attendees", ...(names.length ? names.map((n) => `- ${n}`) : ["- "]), "", "## Notes", "", "");
  return lines.join("\n");
}

export const appendingLink = (notes: string | null | undefined, name: string): string => {
  const link = `[[${name}]]`;
  if (!notes) return link;
  return notes.includes(link) ? notes : `${notes}\n\n${link}`;
};

/** The Obsidian link of a note (the Mac's MemorySearch.obsidianURL): the vault is the brain folder's name, the file is the note's name. */
export function obsidianUrl(root: string, name: string): string | null {
  const vault = root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  if (!vault || !name) return null;
  return `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(name)}`;
}

/** The note names `[[name]]`, `[[name|alias]]` and `[[name#heading]]` point to, in order, without repeats. */
export function wikilinks(text: string | null | undefined): string[] {
  const found: string[] = [];
  for (const m of (text ?? "").matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const name = m[1]!.split("|")[0]!.split("#")[0]!.trim();
    if (name && !found.includes(name)) found.push(name);
  }
  return found;
}
