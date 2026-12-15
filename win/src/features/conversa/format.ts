export function pretty(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "hoje, 14:32", "ontem, 14:32" or "3 de jan., 14:32": the date line of a conversation row. */
export function relativeDate(when: string | number | Date | null | undefined, now: Date = new Date()): string {
  if (when === null || when === undefined || when === "") return "";
  const date = typeof when === "number" ? new Date(when * 1000) : new Date(when);
  if (Number.isNaN(date.getTime())) return "";
  const time = date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay(date, now)) return `hoje, ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return `ontem, ${time}`;
  return `${date.toLocaleDateString("pt-BR", { day: "numeric", month: "short" })}, ${time}`;
}
