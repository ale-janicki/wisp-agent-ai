import { describe, expect, it } from "vitest";
import { fakeFetch } from "../../test/fakes";
import type { ApiEvent } from "../agenda/types";
import { eventAt, eventBody, eventsToday, LOOKAHEAD_MS, pickEvent } from "./eventLink";

const info = { port: 1, token: "t" };
const NOW = Date.parse("2026-12-15T14:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

const event = (over: Partial<ApiEvent> = {}): ApiEvent => ({
  id: "e1",
  title: "Alinhamento",
  start: iso(NOW - 60_000),
  end: iso(NOW + 30 * 60_000),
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

const person = (name: string, over: Partial<ApiEvent["attendees"][number]> = {}) => ({
  name,
  email: `${name.toLowerCase()}@x.com`,
  status: "accepted",
  organizer: false,
  me: false,
  ...over,
});

describe("pickEvent (the recording's event, chosen like the Mac does)", () => {
  it("takes the event that overlaps the next five minutes the most", () => {
    const long = event({ id: "a", start: iso(NOW - 3_600_000), end: iso(NOW + 3_600_000) });
    const soon = event({ id: "b", start: iso(NOW + 4 * 60_000), end: iso(NOW + 34 * 60_000) });
    expect(pickEvent([soon, long], NOW)?.id).toBe("a");
  });

  it("ignores all-day, declined, cancelled, finished and too-late events", () => {
    const skipped = [
      event({ id: "day", all_day: true }),
      event({ id: "no", declined: true }),
      event({ id: "gone", cancelled: true }),
      event({ id: "over", start: iso(NOW - 7_200_000), end: iso(NOW - 3_600_000) }),
      event({ id: "late", start: iso(NOW + LOOKAHEAD_MS + 60_000), end: iso(NOW + 3_600_000) }),
      event({ id: "empty", start: iso(NOW), end: iso(NOW) }),
    ];
    expect(pickEvent(skipped, NOW)).toBeNull();
    expect(pickEvent([...skipped, event({ id: "ok" })], NOW)?.id).toBe("ok");
  });

  it("breaks a tie by having guests, then the shorter event, then the id", () => {
    const alone = event({ id: "alone" });
    const guests = event({ id: "guests", attendees: [person("Ana")] });
    expect(pickEvent([alone, guests], NOW)?.id).toBe("guests");
    const shorter = event({ id: "z-short", end: iso(NOW + 20 * 60_000) });
    const longer = event({ id: "a-long", end: iso(NOW + 50 * 60_000) });
    expect(pickEvent([longer, shorter], NOW)?.id).toBe("z-short");
    const same = [event({ id: "b" }), event({ id: "a" })];
    expect(pickEvent(same, NOW)?.id).toBe("a");
  });

  it("is null for no events", () => {
    expect(pickEvent([], NOW)).toBeNull();
  });
});

describe("eventBody", () => {
  it("sends the organizer and the guests except me, with the join link", () => {
    const body = eventBody(
      event({
        notes: "pauta",
        meeting: { provider: "meet", url: "https://meet.google.com/abc" },
        attendees: [person("Chefe", { organizer: true }), person("Eu", { me: true }), person("Ana")],
      }),
    );
    expect(body).toEqual({
      id: "e1",
      title: "Alinhamento",
      start: iso(NOW - 60_000),
      notes: "pauta",
      url: "https://meet.google.com/abc",
      organizer: { name: "Chefe", email: "chefe@x.com" },
      attendees: [
        { name: "Chefe", email: "chefe@x.com" },
        { name: "Ana", email: "ana@x.com" },
      ],
    });
  });

  it("names an untitled event", () => {
    expect(eventBody(event({ title: "" })).title).toBe("Sem título");
  });
});

describe("eventAt (what Gravar looks up without waiting on the agenda)", () => {
  it("asks the agenda for a day either side and returns the matching event", async () => {
    const { impl, calls } = fakeFetch({ "GET /api/agenda/events": () => ({ items: [event({ id: "x", title: "Kickoff" })] }) });
    const got = await eventAt(info, impl, NOW);
    expect(got?.title).toBe("Kickoff");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe("/api/agenda/events");
  });

  it("is null when the agenda is not connected or nothing matches", async () => {
    const down = fakeFetch({});
    expect(await eventAt(info, down.impl, NOW)).toBeNull();
    const empty = fakeFetch({ "GET /api/agenda/events": () => ({ items: [] }) });
    expect(await eventAt(info, empty.impl, NOW)).toBeNull();
  });
});

describe("eventsToday (the Preparar picker)", () => {
  it("lists today's timed events earliest first with their clock time", async () => {
    const at10 = new Date(2026, 11, 15, 10, 0).toISOString();
    const at09 = new Date(2026, 11, 15, 9, 30).toISOString();
    const end = new Date(2026, 11, 15, 11, 0).toISOString();
    const { impl } = fakeFetch({
      "GET /api/agenda/events": () => ({
        items: [
          event({ id: "b", title: "Depois", start: at10, end }),
          event({ id: "a", title: "Antes", start: at09, end }),
          event({ id: "d", title: "Dia todo", all_day: true, start: at09, end }),
          event({ id: "c", title: "Cancelado", cancelled: true, start: at09, end }),
        ],
      }),
    });
    const today = await eventsToday(info, impl, new Date(2026, 11, 15, 8, 0).getTime());
    expect(today.map((e) => [e.id, e.time, e.title])).toEqual([
      ["a", "09:30", "Antes"],
      ["b", "10:00", "Depois"],
    ]);
    expect(today[0]?.body.title).toBe("Antes");
  });

  it("is empty when the agenda does not answer", async () => {
    expect(await eventsToday(info, fakeFetch({}).impl, NOW)).toEqual([]);
  });
});
