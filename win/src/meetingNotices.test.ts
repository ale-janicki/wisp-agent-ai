import type { ApiEvent } from "./features/agenda/types";
import { alertsFor, countdown, due, nextMeeting, noticeFor } from "./meetingNotices";

const NOW = Date.parse("2030-01-10T12:00:00Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

const event = (id: string, startIn: number, over: Partial<ApiEvent> = {}): ApiEvent => ({
  id,
  title: "Reunião com a Ada",
  start: at(startIn),
  end: at(startIn + 30),
  all_day: false,
  time_zone: null,
  location: null,
  notes: null,
  html_link: null,
  meeting: { provider: "Meet", url: "https://example.com/meet/abc" },
  attendees: [],
  my_status: null,
  declined: false,
  can_respond: false,
  recurring: false,
  busy: true,
  cancelled: false,
  ...over,
});

describe("meeting alerts", () => {
  it("ignores meetings past its own 48 h horizon even when the calendar read reaches 14 days", () => {
    const week = 7 * 24 * 60;
    expect(alertsFor([event("far", week), event("near", 60)], NOW).map((a) => a.key)).toEqual(["near", "near"]);
  });

  it("plans an early heads-up and a near-start alert for a meeting with a link", () => {
    const alerts = alertsFor([event("a", 30)], NOW);
    expect(alerts.map((a) => [a.id, (a.fireAt - NOW) / 60_000, a.early])).toEqual([
      ["a#early", 20, true],
      ["a#start", 29, false],
    ]);
  });

  it("skips meetings without a link, declined, cancelled and all-day ones", () => {
    const events = [event("a", 30, { meeting: null }), event("b", 30, { declined: true }), event("c", 30, { cancelled: true }), event("d", 30, { all_day: true })];
    expect(alertsFor(events, NOW)).toEqual([]);
  });

  it("posts the near-start alert once, with Entrar and the minutes left", () => {
    const alerts = alertsFor([event("a", 30)], NOW);
    const now = NOW + 29.5 * 60_000;
    const ready = due(alerts, new Set(), now);
    expect(ready.map((a) => a.id)).toEqual(["a#start"]);
    expect(noticeFor(ready[0]!, now)).toMatchObject({ sourceId: "meeting:a#start", kind: "meeting", title: "Reunião com a Ada", preview: "Começa em 1 min", joinUrl: "https://example.com/meet/abc" });
    expect(due(alerts, new Set(["a#start"]), now)).toEqual([]);
  });

  it("offers no Entrar on the early heads-up and drops it when it is long past", () => {
    const alerts = alertsFor([event("a", 30)], NOW);
    const early = due(alerts, new Set(), NOW + 20 * 60_000);
    expect(noticeFor(early[0]!, NOW + 20 * 60_000).joinUrl).toBeUndefined();
    expect(due(alerts, new Set(), NOW + 25 * 60_000)).toEqual([]);
  });

  it("stops once the meeting has started", () => {
    expect(due(alertsFor([event("a", 30)], NOW), new Set(), NOW + 31 * 60_000)).toEqual([]);
  });
});

describe("tray line", () => {
  it("counts down to the next timed meeting and carries its link", () => {
    const next = nextMeeting([event("b", 90), event("a", 45, { title: "Planejamento do trimestre com a Ana" })], NOW);
    expect(next).toEqual({ label: "Planejamento do trime… · em 45 min", url: "https://example.com/meet/abc" });
  });

  it("ignores declined, all-day, far-off and finished meetings", () => {
    const events = [event("a", 30, { declined: true }), event("b", 30, { all_day: true }), event("c", 13 * 60), event("d", -90)];
    expect(nextMeeting(events, NOW)).toBeNull();
  });

  it("says agora while it is on", () => {
    expect(countdown(NOW - 60_000, NOW + 60_000, NOW)).toBe("agora");
    expect(countdown(NOW + 90 * 60_000, NOW + 120 * 60_000, NOW)).toBe("em 1 h 30 min");
  });
});
