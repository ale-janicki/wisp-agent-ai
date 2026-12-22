import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { failure, mountInShell, recordingFetch, type Seen } from "../home/testShell";
import { AgendaTab } from "./AgendaTab";
import type { Status } from "./types";

const NOW = new Date(2026, 11, 3, 10, 0);
const status = (over: Partial<Status> = {}): Status => ({ storage: true, has_client: true, connected: true, email: "eu@exemplo.com", connecting: false, error: null, ...over });
const WEEK = 7 * 86_400_000;

function hidden(value: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
}

function mount(opts: { status?: Status; extra?: (c: Seen) => unknown } = {}) {
  const { impl, seen } = recordingFetch((c) => {
    const custom = opts.extra?.(c);
    if (custom !== undefined) return custom;
    const key = `${c.method} ${c.path}`;
    if (key === "GET /api/agenda/status") return opts.status ?? status();
    if (key === "GET /api/agenda/events") return { items: [] };
    if (key === "GET /api/agenda/calendars") return { items: [] };
    if (key === "GET /api/agenda/reminders") return { access: "granted", items: [] };
    return undefined;
  });
  const view = mountInShell(<AgendaTab now={() => NOW} />, { fetchImpl: impl });
  const span = (c: Seen) => {
    const q = new URLSearchParams(c.query);
    return new Date(q.get("end")!).getTime() - new Date(q.get("start")!).getTime();
  };
  const events = () => seen.filter((c) => c.path === "/api/agenda/events" && c.method === "GET");
  const weekReads = () => events().filter((c) => span(c) === WEEK).length;
  const upcomingReads = () => events().filter((c) => span(c) !== WEEK).length;
  const calendarReads = () => seen.filter((c) => c.path === "/api/agenda/calendars").length;
  return { view, seen, weekReads, upcomingReads, calendarReads };
}

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

describe("Agenda: live refresh of the visible range", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    hidden(false);
  });
  afterEach(() => {
    vi.useRealTimers();
    hidden(false);
  });

  it("reloads the visible range every two minutes, keeping the loading state off", async () => {
    const { weekReads } = mount();
    await settle();
    await vi.waitFor(() => expect(weekReads()).toBeGreaterThanOrEqual(1));
    const first = weekReads();
    await act(async () => void (await vi.advanceTimersByTimeAsync(119_000)));
    expect(weekReads()).toBe(first);
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_000)));
    await vi.waitFor(() => expect(weekReads()).toBe(first + 1));
    expect(screen.queryByText(/Carregando/i)).toBeNull();
  });

  it("reloads when the window regains focus, and only once when focus and visibility arrive together", async () => {
    const { weekReads } = mount();
    await vi.waitFor(() => expect(weekReads()).toBeGreaterThanOrEqual(1));
    const first = weekReads();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await vi.waitFor(() => expect(weekReads()).toBe(first + 1));
    await settle();
    expect(weekReads()).toBe(first + 1);
  });

  it("does not start a reload while another read is still in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { impl, seen } = recordingFetch((c) => {
      const key = `${c.method} ${c.path}`;
      if (key === "GET /api/agenda/status") return status();
      if (key === "GET /api/agenda/events") return gate.then(() => ({ items: [] }));
      if (key === "GET /api/agenda/calendars") return { items: [] };
      if (key === "GET /api/agenda/reminders") return { access: "granted", items: [] };
      return undefined;
    });
    mountInShell(<AgendaTab now={() => NOW} />, { fetchImpl: impl });
    const reads = () =>
      seen.filter((c) => c.path === "/api/agenda/events" && new Date(new URLSearchParams(c.query).get("end")!).getTime() - new Date(new URLSearchParams(c.query).get("start")!).getTime() === WEEK).length;
    await vi.waitFor(() => expect(reads()).toBe(1));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(130_000);
    });
    expect(reads()).toBe(1);
    release();
    await settle();
  });

  it("also reloads the calendars and the upcoming meetings on a refresh", async () => {
    const { weekReads, upcomingReads, calendarReads } = mount();
    await vi.waitFor(() => expect(weekReads()).toBeGreaterThanOrEqual(1));
    await settle();
    const [up, cal] = [upcomingReads(), calendarReads()];
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(upcomingReads()).toBeGreaterThan(up));
    await vi.waitFor(() => expect(calendarReads()).toBeGreaterThan(cal));
  });

  it("discards a stale response that arrives after navigating", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    const { weekReads } = mount({
      extra: (c) => {
        if (c.path !== "/api/agenda/events") return undefined;
        const q = new URLSearchParams(c.query);
        if (new Date(q.get("end")!).getTime() - new Date(q.get("start")!).getTime() !== WEEK) return undefined;
        const item = (title: string) => ({ id: title, title, start: new Date(2026, 11, 3, 10).toISOString(), end: new Date(2026, 11, 3, 11).toISOString(), all_day: false, time_zone: null, location: null, notes: null, html_link: null, meeting: null, attendees: [], my_status: null, declined: false, can_respond: false, recurring: false, busy: true, cancelled: false });
        if (first) {
          first = false;
          return gate.then(() => ({ items: [item("Antigo")] }));
        }
        return { items: [item("Novo")] };
      },
    });
    await vi.waitFor(() => expect(weekReads()).toBe(1));
    await userEvent.click(screen.getByRole("button", { name: "Próximo" }));
    await vi.waitFor(() => expect(weekReads()).toBe(2));
    release();
    await settle();
    expect(screen.queryByText("Antigo")).toBeNull();
  });

  it("skips a refresh while a write is pending", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ev = { id: "ev1", title: "Alinhamento", start: new Date(2026, 11, 3, 10).toISOString(), end: new Date(2026, 11, 3, 11).toISOString(), all_day: false, time_zone: null, location: null, notes: null, html_link: null, meeting: null, attendees: [{ name: "Chefe", email: "chefe@exemplo.com", status: "accepted", organizer: true, me: false }, { name: "eu@exemplo.com", email: "eu@exemplo.com", status: "needsAction", organizer: false, me: true }], my_status: "needsAction", declined: false, can_respond: true, recurring: false, busy: true, cancelled: false };
    const { weekReads } = mount({
      extra: (c) => {
        if (c.method === "GET" && c.path === "/api/agenda/events" && new URLSearchParams(c.query).get("end")) {
          const q = new URLSearchParams(c.query);
          if (new Date(q.get("end")!).getTime() - new Date(q.get("start")!).getTime() === WEEK) return { items: [ev] };
        }
        if (c.path.endsWith("/rsvp")) return gate.then(() => ev);
        return undefined;
      },
    });
    await userEvent.click(await screen.findByRole("button", { name: /Alinhamento/ }));
    const panel = await screen.findByRole("complementary", { name: "Evento" });
    await userEvent.click(within(panel).getByRole("radio", { name: "Talvez" }));
    await settle();
    const before = weekReads();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(130_000);
    });
    expect(weekReads()).toBe(before);
    release();
    await vi.waitFor(() => expect(weekReads()).toBeGreaterThan(before));
  });

  it("shows no error banner when a background reload fails", async () => {
    let calls = 0;
    const { weekReads } = mount({
      extra: (c) => {
        if (c.method !== "GET" || c.path !== "/api/agenda/events") return undefined;
        const q = new URLSearchParams(c.query);
        if (new Date(q.get("end")!).getTime() - new Date(q.get("start")!).getTime() !== WEEK) return undefined;
        return ++calls > 1 ? failure(500, "Falhou feio") : undefined;
      },
    });
    await vi.waitFor(() => expect(weekReads()).toBe(1));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(weekReads()).toBe(2));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("removes the interval and the listeners on unmount", async () => {
    const { view, weekReads } = mount();
    await vi.waitFor(() => expect(weekReads()).toBeGreaterThanOrEqual(1));
    await settle();
    view.unmount();
    const after = weekReads();
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(weekReads()).toBe(after);
  });

  it("pauses while the app is hidden and catches up when it is shown again", async () => {
    const { weekReads } = mount();
    await vi.waitFor(() => expect(weekReads()).toBeGreaterThanOrEqual(1));
    const first = weekReads();
    hidden(true);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(600_000);
    });
    expect(weekReads()).toBe(first);
    hidden(false);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await vi.waitFor(() => expect(weekReads()).toBe(first + 1));
  });
});

describe("Agenda: Google setup steps", () => {
  it("includes the test-user step between the API and the OAuth client", async () => {
    mount({ status: status({ has_client: false, connected: false, email: null }) });
    const steps = (await screen.findAllByRole("listitem")).map((li) => li.textContent ?? "");
    const test = steps.findIndex((t) => /Tela de consentimento OAuth, escolha Externo e adicione o seu e-mail como usuário de teste/.test(t));
    expect(test).toBe(1);
    expect(steps[0]).toMatch(/Google Calendar API/);
    expect(steps[2]).toMatch(/Crie um cliente OAuth/);
  });
});
