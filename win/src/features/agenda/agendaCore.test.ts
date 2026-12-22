import { createRange, dayDelta, move, resizeEnd, resizeStart, snap } from "./gridMath";
import { availabilityText, freeSlots, merged, splitByDay } from "./availability";
import { slug, appendingLink, wikilinks, obsidianUrl } from "./meetingNote";
import { UndoStack, GONE, NO_SERIES_UNDO, type UndoWriter } from "./undo";
import { wallString, zonedTime, searchZones } from "./zones";
import { agendaKey, parseEvent } from "./calendar";
import type { ApiEvent } from "./types";

const api = (over: Partial<ApiEvent> = {}): ApiEvent => ({
  id: "g|a|c|e1",
  title: "Alinhamento",
  start: new Date(2026, 11, 3, 10, 0).toISOString(),
  end: new Date(2026, 11, 3, 11, 0).toISOString(),
  all_day: false,
  time_zone: null,
  location: null,
  notes: null,
  html_link: null,
  meeting: null,
  attendees: [],
  my_status: null,
  declined: false,
  can_respond: false,
  recurring: false,
  busy: true,
  cancelled: false,
  ...over,
});

describe("grid math", () => {
  it("snaps to 15 minutes", () => {
    expect(snap(7)).toBe(0);
    expect(snap(8)).toBe(15);
    expect(snap(62)).toBe(60);
  });

  it("makes a one-hour event from a click and a range from a drag", () => {
    expect(createRange(100, 101, 48)).toEqual({ start: 120, end: 180 });
    expect(createRange(96, 144, 48)).toEqual({ start: 120, end: 180 });
  });

  it("moves in time and days keeping the duration, and resizes with a 15 minute floor", () => {
    const span = { start: new Date(2026, 11, 3, 10, 0), end: new Date(2026, 11, 3, 11, 0) };
    const moved = move(span, 30, 1);
    expect(moved.start).toEqual(new Date(2026, 11, 4, 10, 30));
    expect(moved.end).toEqual(new Date(2026, 11, 4, 11, 30));
    expect(resizeEnd(span, -90).end).toEqual(new Date(2026, 11, 3, 10, 15));
    expect(resizeStart(span, 30).start).toEqual(new Date(2026, 11, 3, 10, 30));
    expect(dayDelta(150, 100)).toBe(2);
  });
});

describe("availability", () => {
  it("merges overlapping busy time", () => {
    expect(merged([{ start: 5, end: 10 }, { start: 8, end: 12 }, { start: 20, end: 30 }])).toEqual([{ start: 5, end: 12 }, { start: 20, end: 30 }]);
  });

  it("finds the free gaps inside working hours around a meeting", () => {
    const day = new Date(2026, 11, 3);
    const busy = [{ start: new Date(2026, 11, 3, 10, 0).getTime(), end: new Date(2026, 11, 3, 11, 0).getTime() }];
    const slots = freeSlots(day, 1, busy, { days: [4], startMinute: 9 * 60, endMinute: 12 * 60 }, new Date(2026, 11, 3, 0, 0).getTime());
    expect(slots.map((s) => [new Date(s.start).getHours(), new Date(s.end).getHours()])).toEqual([[9, 10], [11, 12]]);
  });

  it("writes the slots as text in both languages", () => {
    const slots = splitByDay([{ start: new Date(2026, 11, 3, 9, 0).getTime(), end: new Date(2026, 11, 3, 10, 0).getTime() }]);
    const pt = availabilityText(slots, "pt", new Date(2026, 11, 1), "America/Sao_Paulo");
    const en = availabilityText(slots, "en", new Date(2026, 11, 1), "America/Sao_Paulo");
    expect(pt).not.toEqual(en);
    expect(pt.length).toBeGreaterThan(0);
  });
});

describe("time zones", () => {
  it("round-trips a wall clock time in another zone", () => {
    const at = zonedTime("2026-12-03T10:00", "America/New_York");
    expect(at.toISOString()).toBe("2026-12-03T15:00:00.000Z");
    expect(wallString(at, "America/New_York")).toBe("2026-12-03T10:00");
  });

  it("finds a zone by city", () => {
    expect(searchZones("tokyo")).toContain("Asia/Tokyo");
  });
});

describe("meeting note", () => {
  it("slugs a title without accents and links it once", () => {
    expect(slug("Reunião de Planejamento!")).toBe("reuniao-de-planejamento");
    expect(slug("???")).toBe("reuniao");
    expect(appendingLink("a", "n")).toBe("a\n\n[[n]]");
    expect(appendingLink("[[n]]", "n")).toBe("[[n]]");
  });

  it("lists the wikilinks of the notes field", () => {
    expect(wikilinks("ver [[Plano|o plano]] e [[Plano]] e [[Outro#parte]]")).toEqual(["Plano", "Outro"]);
  });
});

describe("keys", () => {
  it("A opens the schedule list and / opens search", () => {
    expect(agendaKey("a")).toEqual({ type: "mode", mode: "schedule" });
    expect(agendaKey("/")).toEqual({ type: "search" });
  });
});

describe("undo", () => {
  function writer() {
    const calls: string[] = [];
    const w: UndoWriter = {
      create: async (body) => (calls.push(`create ${body.title}`), api({ id: "new", title: String(body.title) })),
      update: async (id, body, scope) => (calls.push(`update ${id} ${JSON.stringify(body)} ${scope}`), api({ id })),
      remove: async (id, scope) => void calls.push(`remove ${id} ${scope}`),
      master: async () => null,
    };
    return { w, calls };
  }

  it("deletes what it created", async () => {
    const { w, calls } = writer();
    const stack = new UndoStack(w);
    await stack.create({ title: "X" });
    expect(stack.canUndo).toBe(true);
    await stack.undo();
    expect(calls).toEqual(["create X", "remove new all"]);
    expect(stack.canUndo).toBe(false);
  });

  it("puts back the old title after an edit", async () => {
    const { w, calls } = writer();
    const stack = new UndoStack(w);
    const event = parseEvent(api());
    await stack.update(event, { title: "Novo" }, "thisOnly");
    await stack.undo();
    expect(calls[1]).toContain('"title":"Alinhamento"');
  });

  it("recreates a deleted event and refuses an empty change", async () => {
    const { w, calls } = writer();
    const stack = new UndoStack(w);
    const event = parseEvent(api());
    await stack.remove(event, "thisOnly");
    await stack.undo();
    expect(calls).toEqual(["remove g|a|c|e1 thisOnly", "create Alinhamento"]);
    await expect(stack.update(event, {}, "thisOnly")).rejects.toThrow("Nada mudou.");
  });

  it("keeps no undo entry for deleting all or this-and-following of a series, and says so once", async () => {
    const { w, calls } = writer();
    const stack = new UndoStack(w);
    const event = parseEvent(api({ recurring: true, recurring_event_id: "g|a|c|m1" }));
    await stack.remove(event, "all");
    expect(stack.canUndo).toBe(false);
    expect(stack.takeNotice()).toBe(NO_SERIES_UNDO);
    await stack.remove(event, "thisAndFuture");
    expect(stack.canUndo).toBe(false);
    expect(stack.takeNotice()).toBeNull();
    expect(calls).toEqual(["remove g|a|c|e1 all", "remove g|a|c|e1 thisAndFuture"]);
    expect(await stack.undo()).toBeNull();
  });

  it("keeps no undo entry for a this-and-following edit but keeps it for this-only and non-recurring", async () => {
    const { w, calls } = writer();
    const stack = new UndoStack(w);
    const series = parseEvent(api({ recurring: true, recurring_event_id: "g|a|c|m1" }));
    await stack.update(series, { title: "Novo" }, "thisAndFuture");
    expect(stack.canUndo).toBe(false);
    expect(stack.takeNotice()).toBe(NO_SERIES_UNDO);
    await stack.update(series, { title: "Novo" }, "thisOnly");
    expect(stack.canUndo).toBe(true);
    await stack.remove(series, "thisOnly");
    await stack.update(parseEvent(api()), { title: "Outro" }, "thisOnly");
    await stack.remove(parseEvent(api()), "thisOnly");
    expect(calls.length).toBe(5);
    await stack.undo();
    await stack.undo();
    await stack.undo();
    await stack.undo();
    expect(stack.canUndo).toBe(false);
  });

  it("says so when the event is already gone", async () => {
    const { w } = writer();
    w.update = async () => {
      if (calls > 0) throw Object.assign(new Error("x"), { status: 404 });
      calls += 1;
      return api();
    };
    let calls = 0;
    const stack = new UndoStack(w);
    await stack.update(parseEvent(api()), { title: "N" }, "thisOnly");
    await expect(stack.undo()).rejects.toThrow(GONE);
  });
});

describe("obsidianUrl", () => {
  it("names the vault by the brain folder and encodes the note", () => {
    expect(obsidianUrl("C:\\Users\\Pessoa\\Meu Cérebro\\", "2026-12-22 reunião")).toBe("obsidian://open?vault=Meu%20C%C3%A9rebro&file=2026-12-22%20reuni%C3%A3o");
    expect(obsidianUrl("", "x")).toBeNull();
  });
});
