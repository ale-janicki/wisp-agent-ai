/** Time zones for the event form, the extra columns and the sidebar (the Mac's TimeZoneKit). */

export const COMMON_ZONES = [
  "America/Sao_Paulo", "America/Argentina/Buenos_Aires", "America/Santiago", "America/Bogota", "America/Lima",
  "America/Mexico_City", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles",
  "America/Toronto", "America/Vancouver", "Atlantic/Reykjavik", "Europe/Lisbon", "Europe/London", "Europe/Madrid",
  "Europe/Paris", "Europe/Berlin", "Europe/Rome", "Europe/Amsterdam", "Europe/Zurich", "Europe/Stockholm",
  "Europe/Athens", "Europe/Istanbul", "Europe/Moscow", "Africa/Cairo", "Africa/Johannesburg", "Africa/Lagos",
  "Asia/Dubai", "Asia/Kolkata", "Asia/Bangkok", "Asia/Singapore", "Asia/Hong_Kong", "Asia/Shanghai",
  "Asia/Tokyo", "Asia/Seoul", "Australia/Sydney", "Pacific/Auckland", "UTC",
];

export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export const isZone = (id: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: id });
    return true;
  } catch {
    return false;
  }
};

export type Wall = { year: number; month: number; day: number; hour: number; minute: number };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formatters.set(zone, f);
  }
  return f;
}

/** The wall clock of an instant in a zone. */
export function wallClock(date: Date, zone: string): Wall {
  const parts: Record<string, number> = {};
  for (const p of formatter(zone).formatToParts(date)) if (p.type !== "literal") parts[p.type] = Number(p.value);
  return { year: parts.year!, month: parts.month!, day: parts.day!, hour: parts.hour! % 24, minute: parts.minute! };
}

/** Minutes the zone is ahead of UTC at that instant. */
export function offsetMinutes(zone: string, at: Date): number {
  const w = wallClock(at, zone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  return Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

export function offsetLabel(zone: string, at: Date): string {
  const minutes = offsetMinutes(zone, at);
  if (minutes === 0) return "GMT";
  const sign = minutes < 0 ? "-" : "+";
  const hours = Math.floor(Math.abs(minutes) / 60);
  const rest = Math.abs(minutes) % 60;
  return rest === 0 ? `GMT${sign}${hours}` : `GMT${sign}${hours}:${String(rest).padStart(2, "0")}`;
}

export const city = (zone: string): string => (zone.split("/").at(-1) ?? zone).replaceAll("_", " ");
export const zoneLabel = (zone: string, at: Date): string => `${city(zone)} (${offsetLabel(zone, at)})`;

const two = (n: number) => String(n).padStart(2, "0");
export const clockIn = (date: Date, zone: string): string => {
  const w = wallClock(date, zone);
  return `${two(w.hour)}:${two(w.minute)}`;
};

/** How many calendar days the secondary zone is ahead of (or behind) the primary one at that instant. */
export function dayShift(date: Date, primary: string, secondary: string): number {
  const a = wallClock(date, primary);
  const b = wallClock(date, secondary);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000);
}

/** The gutter label of a secondary zone: "14:00", or "02:00 +1" when it is already another day there. */
export function columnLabel(date: Date, primary: string, secondary: string): string {
  const shift = dayShift(date, primary, secondary);
  const base = clockIn(date, secondary);
  return shift === 0 ? base : `${base} ${shift > 0 ? "+" : "-"}${Math.abs(shift)}`;
}

/** The instant whose wall clock in `zone` reads `wall` ("YYYY-MM-DDTHH:mm" or with seconds). */
export function zonedTime(wall: string, zone: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(wall);
  if (!m) return new Date(Number.NaN);
  const asUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  let guess = asUtc - offsetMinutes(zone, new Date(asUtc)) * 60_000;
  guess = asUtc - offsetMinutes(zone, new Date(guess)) * 60_000;
  return new Date(guess);
}

/** "YYYY-MM-DDTHH:mm" of an instant in a zone, the value of a datetime-local input. */
export function wallString(date: Date, zone: string): string {
  const w = wallClock(date, zone);
  return `${w.year}-${two(w.month)}-${two(w.day)}T${two(w.hour)}:${two(w.minute)}`;
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

let known: string[] | null = null;
function knownZones(): string[] {
  if (known) return known;
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  known = [...COMMON_ZONES, ...all.filter((z) => !COMMON_ZONES.includes(z))];
  return known;
}

export function searchZones(query: string, limit = 12): string[] {
  const needle = fold(query).replaceAll(" ", "_");
  if (!needle) return COMMON_ZONES.slice(0, limit);
  return knownZones().filter((z) => fold(z).includes(needle)).slice(0, limit);
}
