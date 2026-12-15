import type { ApiEvent } from "./features/agenda/types";
import { fresh, isPending, keyOf, noticeFor, noticesFor, whenLine } from "./inviteNotices";

const NOW = new Date(2026, 11, 14, 10, 0).getTime();
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
const invite = (id: string, extra: Partial<ApiEvent> = {}): ApiEvent => ({
  id,
  title: `Evento ${id}`,
  start: at(5),
  end: at(6),
  all_day: false,
  time_zone: null,
  location: null,
  notes: null,
  html_link: null,
  meeting: null,
  attendees: [
    { name: "Ada", email: "ada@example.com", status: "accepted", organizer: true, me: false },
    { name: "Eu", email: "eu@example.com", status: "needsAction", organizer: false, me: true },
  ],
  my_status: "needsAction",
  declined: false,
  can_respond: true,
  recurring: false,
  busy: true,
  cancelled: false,
  ...extra,
});

describe("invite notices", () => {
  it("counts only invitations the user must still answer", () => {
    expect(isPending(invite("a"), NOW)).toBe(true);
    expect(isPending(invite("a", { my_status: "accepted" }), NOW)).toBe(false);
    expect(isPending(invite("a", { declined: true }), NOW)).toBe(false);
    expect(isPending(invite("a", { end: at(-1) }), NOW)).toBe(false);
    expect(isPending(invite("a", { start: at(24 * 15), end: at(24 * 15 + 1) }), NOW)).toBe(false);
    expect(isPending(invite("a", { attendees: [] }), NOW)).toBe(false);
  });

  it("says who invited, when and where", () => {
    const meet = noticeFor(invite("a", { meeting: { provider: "Meet", url: "https://x" } }), NOW);
    expect(meet).toMatchObject({ kind: "invite", title: "Evento a", target: { type: "event", id: "a" }, canRespond: true });
    expect(meet.preview).toBe("Convite de Ada\nhoje às 15:00 · Meet");
    expect(noticeFor(invite("b", { location: "Sala 2" }), NOW).preview).toContain("· Sala 2");
    expect(whenLine(invite("c", { start: at(24) }), NOW)).toBe("amanhã às 10:00");
    expect(whenLine(invite("d", { start: at(72), all_day: true }), NOW)).toMatch(/^\w+, 17\/12, dia todo$/);
  });

  it("folds more than three into one card", () => {
    const cards = noticesFor(["a", "b", "c", "d", "e"].map((id) => invite(id)), NOW);
    expect(cards.map((c) => c.sourceId)).toEqual([`invite:${keyOf(invite("a"))}`, `invite:${keyOf(invite("b"))}`, `invite:${keyOf(invite("c"))}`, "invites:more"]);
    expect(cards[3]!.title).toBe("Mais 2 convites");
  });

  it("learns on the first read and announces only what is new afterwards", () => {
    const first = fresh(null, [invite("a")], NOW);
    expect(first.news).toEqual([]);
    const second = fresh(first.ledger, [invite("a"), invite("b")], NOW + 1000);
    expect(second.news.map((e) => e.id)).toEqual(["b"]);
    expect(fresh(second.ledger, [invite("a"), invite("b")], NOW + 2000).news).toEqual([]);
    expect(Object.keys(fresh(second.ledger, [], NOW + 10 * 3_600_000).ledger)).toEqual([]);
  });
});
