import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { failure, mountInShell, recordingFetch, type Seen } from "../home/testShell";
import { AgendaTab } from "./AgendaTab";
import { TOTAL_WEEKS, monthWindow, weekIndex } from "./calendar";
import type { ApiEvent, Quick, Status } from "./types";

const NOW = new Date(2026, 11, 3, 10, 0);
const status = (over: Partial<Status> = {}): Status => ({ storage: true, has_client: true, connected: true, email: "eu@exemplo.com", connecting: false, error: null, ...over });

const event = (over: Partial<ApiEvent> = {}): ApiEvent => ({
  id: "ev1",
  title: "Alinhamento",
  start: new Date(2026, 11, 3, 10, 0).toISOString(),
  end: new Date(2026, 11, 3, 11, 0).toISOString(),
  all_day: false,
  time_zone: null,
  location: "Sala 3",
  notes: "Pauta da semana",
  html_link: null,
  meeting: { provider: "Google Meet", url: "https://meet.google.com/abc-defg" },
  attendees: [
    { name: "Chefe", email: "chefe@exemplo.com", status: "accepted", organizer: true, me: false },
    { name: "eu@exemplo.com", email: "eu@exemplo.com", status: "needsAction", organizer: false, me: true },
  ],
  my_status: "needsAction",
  declined: false,
  can_respond: true,
  recurring: false,
  busy: true,
  cancelled: false,
  ...over,
});

const CALENDARS = [
  { id: "google|eu@exemplo.com|primary", title: "Pessoal", account: "eu@exemplo.com", provider: "google", color: "#4285f4", writable: true, primary: true, visible: true },
  { id: "google|eu@exemplo.com|feriados", title: "Feriados", account: "eu@exemplo.com", provider: "google", color: "#0b8043", writable: false, primary: false, visible: true },
];

type Setup = { now?: Date; status?: Status; events?: ApiEvent[]; extra?: (c: Seen) => unknown };

function mount(setup: Setup = {}) {
  const state = { status: setup.status ?? status(), events: setup.events ?? [event()] };
  const { impl, seen } = recordingFetch((c) => {
    const custom = setup.extra?.(c);
    if (custom !== undefined) return custom;
    const key = `${c.method} ${c.path}`;
    if (key === "GET /api/agenda/status") return state.status;
    if (key === "GET /api/agenda/events") return { items: state.events };
    if (key === "GET /api/agenda/calendars") return { items: CALENDARS };
    if (key === "GET /api/agenda/reminders") return { access: "granted", items: [] };
    if (key === "POST /api/agenda/events") return event({ id: "novo" });
    if (key === "POST /api/agenda/events/ev1/rsvp") return event({ my_status: "tentative" });
    if (c.method === "POST" || c.method === "PUT" || c.method === "DELETE" || c.method === "PATCH") return { ok: true };
    return undefined;
  });
  const view = mountInShell(<AgendaTab now={() => setup.now ?? NOW} />, { fetchImpl: impl });
  const fetched = () => seen.filter((c) => c.path === "/api/agenda/events" && c.method === "GET").map((c) => {
    const q = new URLSearchParams(c.query);
    return [new Date(q.get("start")!), new Date(q.get("end")!)] as const;
  });
  return { ...view, seen, state, fetched };
}

/** The last fetched range that spans a whole week (the grid), ignoring the "next meeting" lookups. */
const lastWeek = (ranges: readonly (readonly [Date, Date])[]) => ranges.filter(([s, e]) => e.getTime() - s.getTime() === 7 * 86_400_000).at(-1);

describe("Agenda: connecting Google", () => {
  it("asks for the OAuth client file first, with the steps, and keeps it in the sidecar", async () => {
    const { seen } = mount({ status: status({ has_client: false, connected: false, email: null }) });
    expect(await screen.findByText("Conecte sua conta do Google")).toBeInTheDocument();
    expect(screen.getByText(/Crie um cliente OAuth do tipo App para computador/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Salvar credenciais" }));
    expect(seen.some((c) => c.method === "PUT")).toBe(false);
    await userEvent.type(screen.getByLabelText("Conteúdo do credentials.json"), "{{}");
    await userEvent.click(screen.getByRole("button", { name: "Salvar credenciais" }));
    await waitFor(() => expect(seen).toContainEqual({ method: "PUT", path: "/api/agenda/client", query: "", body: { credentials: "{}" } }));
  });

  it("shows the sidecar's reason when the file is not a desktop client", async () => {
    mount({
      status: status({ has_client: false, connected: false }),
      extra: (c) => (c.method === "PUT" ? failure(400, "Esse é um cliente da web. Crie um cliente do tipo \"App para computador\" no Google Cloud.") : undefined),
    });
    await userEvent.type(await screen.findByLabelText("Conteúdo do credentials.json"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Salvar credenciais" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Esse é um cliente da web");
  });

  it("opens the browser login and waits for the sidecar to announce the result", async () => {
    const { seen, state, bus } = mount({ status: status({ connected: false, email: null }) });
    await userEvent.click(await screen.findByRole("button", { name: /^Conectar Google/ }));
    await waitFor(() => expect(seen).toContainEqual({ method: "POST", path: "/api/agenda/connect", query: "", body: {} }));
    state.status = status({ connected: false, connecting: true });
    act(() => bus.emit({ feature: "agenda", type: "auth", state: "connecting" }));
    expect(await screen.findByText("Termine o login no navegador; o Wisp espera até 5 minutos.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(seen.some((c) => c.path === "/api/agenda/cancel")).toBe(true));
    state.status = status();
    act(() => bus.emit({ feature: "agenda", type: "auth", state: "connected", message: null }));
    expect(await screen.findByRole("button", { name: /Alinhamento/ })).toBeInTheDocument();
  });

  it("shows why a login failed", async () => {
    mount({ status: status({ connected: false, error: "O login do Google expirou; clique em Conectar Google de novo." }) });
    expect(await screen.findByText("O login do Google expirou; clique em Conectar Google de novo.")).toBeInTheDocument();
  });

  it("says Google storage needs Windows when the sidecar cannot protect the token", async () => {
    mount({ status: status({ storage: false, has_client: false, connected: false }) });
    expect(await screen.findByText("Guardar o login do Google só funciona no Windows.")).toBeInTheDocument();
  });
});

describe("Agenda: views", () => {
  it("opens on the week of today and asks the sidecar for exactly those seven days", async () => {
    const { fetched } = mount();
    expect(await screen.findByRole("button", { name: /Alinhamento/ })).toBeInTheDocument();
    expect(screen.getByText("Dezembro de 2026")).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader")).toHaveLength(7);
    expect(fetched()[0]).toEqual([new Date(2026, 10, 29), new Date(2026, 11, 6)]);
  });

  it("switches to day and month views and moves with the arrows and Hoje", async () => {
    const { fetched } = mount();
    await screen.findByRole("button", { name: /Alinhamento/ });
    await userEvent.click(screen.getByRole("tab", { name: "Dia" }));
    expect(screen.getByText("Quinta-feira, 3 de dezembro")).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Próximo" }));
    expect(screen.getByText("Sexta-feira, 4 de dezembro")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Hoje" }));
    expect(screen.getByText("Quinta-feira, 3 de dezembro")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Mês" }));
    expect(await screen.findByText("Dezembro de 2026")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Próximo" }));
    expect(screen.getByText("Janeiro de 2027")).toBeInTheDocument();
    const window = monthWindow(new Date(2026, 11, 27));
    await waitFor(() => expect(fetched().at(-1)).toEqual([window.start, window.end]));
    expect(window.start.getTime()).toBeLessThanOrEqual(new Date(2026, 11, 27).getTime());
    expect(window.end.getTime()).toBeGreaterThan(new Date(2027, 1, 7).getTime());
  });

  it("shows all-day events above the grid and truncates a crowded month day with +N mais", async () => {
    const day = (n: number, id: string) => event({ id, title: `Evento ${n}`, start: new Date(2026, 11, 3, 8 + n, 0).toISOString(), end: new Date(2026, 11, 3, 8 + n, 30).toISOString() });
    mount({
      events: [event({ id: "all", title: "Retiro", all_day: true, start: "2026-12-03", end: "2026-12-03", meeting: null }), day(1, "a"), day(2, "b"), day(3, "c"), day(4, "d"), day(5, "e")],
    });
    expect(await screen.findByRole("button", { name: /Retiro/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Mês" }));
    expect(await screen.findByText("+3 mais")).toBeInTheDocument();
  });

  describe("month view scrolls continuously", () => {
    const ROW = 100; // jsdom has no layout: the view measures 500 px, so a row is 100 px
    const MONTH_SPAN = 22 * 7 * 86_400_000;
    const todayRow = weekIndex(NOW);
    const monthRanges = (ranges: readonly (readonly [Date, Date])[]) => ranges.filter(([s, e]) => e.getTime() - s.getTime() === MONTH_SPAN);

    async function openMonth() {
      const view = mount();
      await screen.findByRole("button", { name: /Alinhamento/ });
      await userEvent.click(screen.getByRole("tab", { name: "Mês" }));
      await screen.findByText("Dezembro de 2026");
      return { ...view, scroller: screen.getByTestId("month-scroll") };
    }
    const scrollRows = (scroller: HTMLElement, rows: number) => fireEvent.scroll(scroller, { target: { scrollTop: (todayRow + rows) * ROW } });
    const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 400)));

    it("paints only the weeks around the viewport", async () => {
      await openMonth();
      const painted = screen.getAllByTestId("month-day").length;
      expect(painted).toBeGreaterThan(0);
      expect(painted).toBeLessThan(15 * 7);
    });

    it("loads the next range once when the scroll settles, not on every scroll tick", async () => {
      const { scroller, fetched } = await openMonth();
      await waitFor(() => expect(monthRanges(fetched()).length).toBeGreaterThan(0));
      const before = monthRanges(fetched()).length;
      scrollRows(scroller, 3);
      scrollRows(scroller, 5);
      scrollRows(scroller, 7);
      await settle();
      const added = monthRanges(fetched()).slice(before);
      // Ticks inside one throttle window collapse: at most the first block change and the settled one, never one per tick.
      expect(added.length).toBeGreaterThanOrEqual(1);
      expect(added.length).toBeLessThanOrEqual(2);
      const wanted = monthWindow(new Date(2027, 0, 17));
      expect(added.at(-1)).toEqual([wanted.start, wanted.end]);
      fireEvent.scroll(scroller, { target: { scrollTop: (todayRow + 7) * ROW + 30 } }); // same row: no new range
      await settle();
      expect(monthRanges(fetched()).length).toBe(before + added.length);
    });

    it("a long fling asks for the block it reached before the scroll settles", async () => {
      const { scroller, fetched } = await openMonth();
      await waitFor(() => expect(monthRanges(fetched()).length).toBeGreaterThan(0));
      const before = monthRanges(fetched()).length;
      await act(() => new Promise<void>((done) => setTimeout(done, 250))); // past the throttle of the opening report
      scrollRows(scroller, 30);
      await act(() => new Promise<void>((done) => setTimeout(done, 60))); // under the 150 ms settle
      const wanted = monthWindow(new Date(2027, 5, 27));
      expect(monthRanges(fetched()).slice(before)).toContainEqual([wanted.start, wanted.end]);
    });

    it("opens on the month that fills the five rows, not the month of the day, and stays there", async () => {
      mount({ now: new Date(2026, 11, 22, 10, 0), events: [event({ start: new Date(2026, 11, 22, 10, 0).toISOString(), end: new Date(2026, 11, 22, 11, 0).toISOString() })] });
      await screen.findByRole("button", { name: /Alinhamento/ });
      await userEvent.click(screen.getByRole("tab", { name: "Mês" }));
      const list = screen.getByTestId("month-scroll");
      expect(await screen.findByText("Janeiro de 2027")).toBeInTheDocument();
      expect(list.scrollTop).toBe(weekIndex(new Date(2026, 11, 22)) * ROW);
      await settle();
      expect(screen.getByText("Janeiro de 2027")).toBeInTheDocument();
      expect(list.scrollTop).toBe(weekIndex(new Date(2026, 11, 22)) * ROW);
    });

    it("clamps dates outside the list to its first and last week", () => {
      expect(weekIndex(new Date(1990, 5, 1))).toBe(0);
      expect(weekIndex(new Date(2300, 5, 1))).toBe(TOTAL_WEEKS - 1);
    });

    it("the title follows the month most in view", async () => {
      const { scroller } = await openMonth();
      scrollRows(scroller, 6);
      expect(await screen.findByText("Janeiro de 2027")).toBeInTheDocument();
      scrollRows(scroller, 15);
      expect(await screen.findByText("Março de 2027")).toBeInTheDocument();
    });

    it("Hoje and the arrows bring the list back to the right month", async () => {
      const { scroller } = await openMonth();
      scrollRows(scroller, 15);
      await screen.findByText("Março de 2027");
      await userEvent.click(screen.getByRole("button", { name: "Hoje" }));
      expect(screen.getByText("Dezembro de 2026")).toBeInTheDocument();
      expect(scroller.scrollTop).toBe(todayRow * ROW);
      await userEvent.click(screen.getByRole("button", { name: "Próximo" }));
      expect(screen.getByText("Janeiro de 2027")).toBeInTheDocument();
      expect(scroller.scrollTop).toBe(weekIndex(new Date(2027, 0, 1)) * ROW);
      await userEvent.click(screen.getByRole("button", { name: "Anterior" }));
      expect(scroller.scrollTop).toBe(weekIndex(new Date(2026, 11, 1)) * ROW);
    });

    it("Hoje scrolls back even when the title month never changed", async () => {
      const { scroller } = await openMonth();
      scrollRows(scroller, 1);
      await settle();
      expect(scroller.scrollTop).toBe((todayRow + 1) * ROW);
      await userEvent.click(screen.getByRole("button", { name: "Hoje" }));
      expect(scroller.scrollTop).toBe(todayRow * ROW);
    });

    it("clicking a day number still opens that day", async () => {
      await openMonth();
      const cell = screen.getByRole("button", { name: /Alinhamento/ }).closest("[data-testid=month-day]") as HTMLElement;
      await userEvent.click(within(cell).getByRole("button", { name: "3" }));
      expect(await screen.findByText("Quinta-feira, 3 de dezembro")).toBeInTheDocument();
      expect(screen.getAllByRole("columnheader")).toHaveLength(1);
    });

    it("double-clicking a day's background still starts an all-day event", async () => {
      await openMonth();
      const cell = screen.getByRole("button", { name: /Alinhamento/ }).closest("[data-testid=month-day]") as HTMLElement;
      await userEvent.dblClick(cell);
      expect(await screen.findByRole("complementary", { name: "Novo evento" })).toBeInTheDocument();
    });
  });

  it("explains an empty failure with the sidecar's own words", async () => {
    mount({ extra: (c) => (c.path === "/api/agenda/events" ? failure(409, "Conecte o Google em Ajustes > Integrações para responder.") : undefined) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Conecte o Google em Ajustes > Integrações para responder.");
  });
});

describe("Agenda: event detail and RSVP", () => {
  async function open(setup: Setup = {}) {
    const view = mount(setup);
    await userEvent.click(await screen.findByRole("button", { name: /Alinhamento/ }));
    return { ...view, panel: await screen.findByRole("complementary", { name: "Evento" }) };
  }

  it("shows when, where, who and the notes", async () => {
    const { panel } = await open();
    expect(within(panel).getByLabelText("Título")).toHaveValue("Alinhamento");
    expect(within(panel).getByText("qui., 3 de dez. · 10:00–11:00")).toBeInTheDocument();
    expect(within(panel).getByLabelText("Local")).toHaveValue("Sala 3");
    expect(within(panel).getByLabelText("Notas")).toHaveValue("Pauta da semana");
    expect(within(panel).getByText("Convidados")).toBeInTheDocument();
    expect(within(panel).getByText(/Chefe \(organizador\)/)).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("complementary", { name: "Evento" })).not.toBeInTheDocument();
  });

  it("joins the meeting through the sidecar", async () => {
    const { panel, seen } = await open();
    await userEvent.click(within(panel).getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(seen).toContainEqual({ method: "POST", path: "/api/home/open", query: "", body: { url: "https://meet.google.com/abc-defg" } }));
  });

  it("answers an invitation with Sim, Talvez or Não and reloads", async () => {
    const { panel, seen, fetched } = await open();
    expect(within(panel).getByText("Vai participar?")).toBeInTheDocument();
    const before = fetched().length;
    await userEvent.click(within(panel).getByRole("radio", { name: "Talvez" }));
    await waitFor(() => expect(seen).toContainEqual({ method: "POST", path: "/api/agenda/events/ev1/rsvp", query: "", body: { choice: "tentative" } }));
    await waitFor(() => expect(fetched().length).toBeGreaterThan(before));
  });

  it("shows the Mac's sentence when Google refuses the answer", async () => {
    const { panel } = await open({ extra: (c) => (c.path.endsWith("/rsvp") ? failure(409, "Esta conta do Google não está entre os convidados do evento.") : undefined) });
    await userEvent.click(within(panel).getByRole("radio", { name: "Aceitar" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Esta conta do Google não está entre os convidados do evento.");
  });

  it("disables the RSVP, saying why, when the account cannot answer", async () => {
    const { panel } = await open({ events: [event({ can_respond: false, my_status: "accepted" })] });
    for (const name of ["Aceitar", "Talvez", "Recusar"]) expect(within(panel).getByRole("radio", { name })).toBeDisabled();
    expect(within(panel).getByText(/responda pelo Google Agenda/)).toBeInTheDocument();
  });

  it.each([
    ["microsoft", /responda pelo Outlook/],
    ["icloud", /responda pelo Calendário do iCloud/],
  ])("names the app of the event's own service (%s) when the account cannot answer", async (provider, text) => {
    const { panel } = await open({ events: [event({ can_respond: false, provider })] });
    expect(within(panel).getByText(text)).toBeInTheDocument();
  });

  it("asks before deleting and warns when guests will be told", async () => {
    const { panel, seen } = await open();
    await userEvent.click(within(panel).getByRole("button", { name: "Apagar" }));
    expect(screen.getByText("Apagar \"Alinhamento\"?")).toBeInTheDocument();
    expect(screen.getByText(/1 convidado receberá um cancelamento\. Isso não pode ser desfeito/)).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(seen.some((c) => c.method === "DELETE")).toBe(false);
    await userEvent.click(within(panel).getByRole("button", { name: "Apagar" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(seen).toContainEqual({ method: "DELETE", path: "/api/agenda/events/ev1", query: "?scope=thisOnly", body: undefined }));
  });
});

describe("Agenda: quick create", () => {
  const parsed: Quick = {
    title: "Almoço",
    start: new Date(2026, 11, 4, 13, 0).toISOString(),
    end: new Date(2026, 11, 4, 14, 0).toISOString(),
    all_day: false,
    location: "Centro",
    calendar_name: null,
    has_date: true,
    has_time: true,
  };

  it("previews what the sentence means and creates the event", async () => {
    const { seen } = mount({ extra: (c) => (c.path === "/api/agenda/parse" ? { event: parsed } : undefined) });
    await screen.findByRole("button", { name: /Alinhamento/ });
    await userEvent.click(screen.getByRole("button", { name: "Novo evento" }));
    const field = screen.getByPlaceholderText("almoço amanhã 13h por 1h · reunião sexta 10-11 no calendário Trabalho");
    await userEvent.type(field, "almoço amanhã 13h @ Centro");
    expect(await screen.findByText("Almoço · sex., 4 de dez. · 13:00–14:00 · Centro")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Criar" }));
    await waitFor(() =>
      expect(seen).toContainEqual({
        method: "POST",
        path: "/api/agenda/events",
        query: "",
        body: { title: "Almoço", start: parsed.start, end: parsed.end, all_day: false, location: "Centro", calendar_id: CALENDARS[0]!.id },
      }),
    );
    await waitFor(() => expect(screen.queryByPlaceholderText(/almoço amanhã/)).not.toBeInTheDocument());
  });

  it("creates an all-day event from a date alone, sending dates", async () => {
    const day: Quick = { ...parsed, title: "", start: "2026-12-20", end: "2026-12-20", all_day: true, location: null, has_time: false };
    const { seen } = mount({ extra: (c) => (c.path === "/api/agenda/parse" ? { event: day } : undefined) });
    await screen.findByRole("button", { name: /Alinhamento/ });
    await userEvent.click(screen.getByRole("button", { name: "Novo evento" }));
    await userEvent.type(screen.getByPlaceholderText(/almoço amanhã/), "20/12{enter}");
    await waitFor(() =>
      expect(seen).toContainEqual({ method: "POST", path: "/api/agenda/events", query: "", body: { title: "Sem título", start: "2026-12-20", end: "2026-12-20", all_day: true, calendar_id: CALENDARS[0]!.id } }),
    );
  });
});

describe("Agenda: side panel", () => {
  it("keeps the Mac's reminder block with its empty state and lets the user disconnect", async () => {
    const { seen } = mount();
    await screen.findByRole("button", { name: /Alinhamento/ });
    await userEvent.click(screen.getByRole("button", { name: "Calendários, lembretes e fusos" }));
    const side = screen.getByRole("complementary", { name: "Calendários, lembretes e fusos" });
    expect(await within(side).findByText("eu@exemplo.com")).toBeInTheDocument();
    expect(within(side).getByRole("checkbox", { name: /Feriados/ })).toBeInTheDocument();
    expect(within(side).getByText("Lembretes de hoje")).toBeInTheDocument();
    expect(within(side).getByText("Nada para hoje")).toBeInTheDocument();
    await userEvent.click(within(side).getByRole("button", { name: "Desconectar eu@exemplo.com" }));
    await waitFor(() => expect(seen.some((c) => c.path === "/api/agenda/signout")).toBe(true));
  });
});

describe("Agenda: reminders refused", () => {
  it("gives each connected service its own remedy, not the Google one for all", async () => {
    mount({
      status: status({
        accounts: [
          { id: "a@outlook.com", email: "a@outlook.com", provider: "microsoft", state: "ok", message: null },
          { id: "eu@icloud.com", email: "eu@icloud.com", provider: "icloud", state: "ok", message: null },
        ],
      }),
      extra: (c) => (c.method === "GET" && c.path === "/api/agenda/reminders" ? { access: "denied", items: [] } : undefined),
    });
    await screen.findByRole("button", { name: /Alinhamento/ });
    await userEvent.click(screen.getByRole("button", { name: "Calendários, lembretes e fusos" }));
    const side = screen.getByRole("complementary", { name: "Calendários, lembretes e fusos" });
    expect(await within(side).findByText(/Tasks\.ReadWrite/)).toBeInTheDocument();
    expect(within(side).getByText(/senha de app de novo/)).toBeInTheDocument();
    expect(within(side).queryByText(/Google Tasks/)).not.toBeInTheDocument();
  });
});

describe("Agenda: more than one Google account", () => {
  const two = status({
    accounts: [
      { id: "eu@exemplo.com", email: "eu@exemplo.com", provider: "google", state: "ok", message: null },
      { id: "outra@exemplo.com", email: "outra@exemplo.com", provider: "google", state: "ok", message: null },
    ],
  });

  it("offers to connect another Google account once one is connected, and starts the same login", async () => {
    const { seen } = mount({ status: two });
    await screen.findByRole("button", { name: /Alinhamento/ });
    await userEvent.click(screen.getByRole("button", { name: "Calendários, lembretes e fusos" }));
    const side = screen.getByRole("complementary", { name: "Calendários, lembretes e fusos" });
    await userEvent.click(within(side).getByRole("button", { name: "Conectar outra conta" }));
    await userEvent.click(await within(side).findByRole("button", { name: /^Conectar outra conta Google/ }));
    await waitFor(() => expect(seen).toContainEqual({ method: "POST", path: "/api/agenda/connect", query: "", body: {} }));
  });

  it("signs out one account by its email and provider, leaving the other listed", async () => {
    const { seen } = mount({ status: two });
    await screen.findByRole("button", { name: /Alinhamento/ });
    await userEvent.click(screen.getByRole("button", { name: "Calendários, lembretes e fusos" }));
    const side = screen.getByRole("complementary", { name: "Calendários, lembretes e fusos" });
    expect(within(side).getByRole("button", { name: "Desconectar outra@exemplo.com" })).toBeInTheDocument();
    await userEvent.click(within(side).getByRole("button", { name: "Desconectar eu@exemplo.com" }));
    await waitFor(() => expect(seen).toContainEqual({ method: "POST", path: "/api/agenda/signout", query: "", body: { account: "eu@exemplo.com", provider: "google" } }));
  });

  it("still calls the first connection plain Conectar Google", async () => {
    mount({ status: status({ connected: false, email: null }) });
    expect(await screen.findByRole("button", { name: /^Conectar Google/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /outra conta Google/ })).not.toBeInTheDocument();
  });
});

describe("Agenda: iCloud and Microsoft accounts", () => {
  const providers = (microsoftClient: boolean): Status["providers"] => [
    { kind: "google", storage: true, has_client: true, connected: false, email: null, connecting: false, error: null },
    { kind: "icloud", storage: true, connected: false, email: null, error: null },
    { kind: "microsoft", storage: true, has_client: microsoftClient, connected: false, email: null, connecting: false, error: null },
  ];

  it("sends the Apple ID and the app password to the sidecar, never keeping them in the page", async () => {
    const { seen } = mount({ status: status({ connected: false, email: null, providers: providers(false) }) });
    await screen.findByLabelText("Apple ID");
    await userEvent.type(screen.getByLabelText("Apple ID"), "eu@icloud.com");
    await userEvent.type(screen.getByLabelText("Senha de app do iCloud"), "abcd-efgh-ijkl-mnop");
    await userEvent.click(screen.getByRole("button", { name: "Conectar iCloud" }));
    await waitFor(() => expect(seen).toContainEqual({ method: "POST", path: "/api/agenda/icloud/connect", query: "", body: { apple_id: "eu@icloud.com", password: "abcd-efgh-ijkl-mnop" } }));
    expect(screen.getByLabelText("Senha de app do iCloud")).toHaveValue("");
  });

  it("saves the Azure app id, then starts the Microsoft browser login", async () => {
    const { seen } = mount({ status: status({ connected: false, email: null, providers: providers(false) }) });
    await userEvent.type(await screen.findByLabelText("ID do aplicativo do Azure"), "11111111-2222-3333-4444-555555555555");
    await userEvent.click(screen.getByRole("button", { name: "Salvar ID" }));
    await waitFor(() => expect(seen).toContainEqual({ method: "PUT", path: "/api/agenda/microsoft/client", query: "", body: { client_id: "11111111-2222-3333-4444-555555555555" } }));
  });

  it("connects Microsoft naming the provider", async () => {
    const connecting = mount({ status: status({ connected: false, email: null, providers: providers(true) }) });
    await userEvent.click(await screen.findByRole("button", { name: /^Conectar Microsoft 365/ }));
    await waitFor(() => expect(connecting.seen).toContainEqual({ method: "POST", path: "/api/agenda/connect", query: "", body: { provider: "microsoft" } }));
  });
});

describe("Agenda: recording folder link", () => {
  beforeEach(() => window.localStorage.setItem("wisp.agenda.mode", "week"));
  const FOLDER = "2026-12-03_10-00-00";

  it("sends the event's id when recording and links the new folder in the detail, which opens it", async () => {
    const { seen } = mount({ extra: (c) => (c.path === "/api/meetings/record/start" ? { phase: "recording", meeting: FOLDER } : undefined) });
    await userEvent.click(await screen.findByRole("button", { name: /Alinhamento/ }));
    const panel = await screen.findByRole("complementary", { name: "Evento" });
    expect(within(panel).queryByText(/^Gravação:/)).not.toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("button", { name: "Gravar e transcrever" }));
    const start = seen.find((c) => c.path === "/api/meetings/record/start")!;
    expect((start.body as { event: { id: string } }).event.id).toBe("ev1");
    const link = await within(panel).findByRole("button", { name: `Gravação: ${FOLDER}` });
    await userEvent.click(link);
    await waitFor(() => expect(seen).toContainEqual({ method: "POST", path: `/api/meetings/meetings/${FOLDER}/open-folder`, query: "", body: {} }));
  });

  it("asks the sidecar which recording belongs to the selected event, so any earlier recording shows", async () => {
    const { seen } = mount({
      events: [event(), event({ id: "ev2", title: "Outro", start: new Date(2026, 11, 4, 10, 0).toISOString(), end: new Date(2026, 11, 4, 11, 0).toISOString() })],
      extra: (c) => (c.path === "/api/meetings/meetings/by-event/ev1" ? { meeting: FOLDER } : c.path.startsWith("/api/meetings/meetings/by-event/") ? { meeting: null } : undefined),
    });
    await userEvent.click(await screen.findByRole("button", { name: /Alinhamento/ }));
    expect(await screen.findByRole("button", { name: `Gravação: ${FOLDER}` })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Outro/ }));
    await waitFor(() => expect(screen.getByLabelText("Título")).toHaveValue("Outro"));
    await waitFor(() => expect(seen.some((c) => c.path === "/api/meetings/meetings/by-event/ev2")).toBe(true));
    expect(screen.queryByText(/^Gravação:/)).not.toBeInTheDocument();
  });
});

describe("Agenda: quick create goes to the new event", () => {
  beforeEach(() => window.localStorage.setItem("wisp.agenda.mode", "week"));
  it("jumps to the created event's week and opens it", async () => {
    const parsed: Quick = { title: "Almoço", start: new Date(2026, 11, 23, 13, 0).toISOString(), end: new Date(2026, 11, 23, 14, 0).toISOString(), all_day: false, location: null, calendar_name: null, has_date: true, has_time: true };
    const made = event({ id: "novo", title: "Almoço", start: parsed.start, end: parsed.end });
    const { fetched } = mount({
      extra: (c) => (c.path === "/api/agenda/parse" ? { event: parsed } : c.method === "POST" && c.path === "/api/agenda/events" ? made : undefined),
    });
    await screen.findByRole("button", { name: /Alinhamento/ });
    await userEvent.click(screen.getByRole("button", { name: "Novo evento" }));
    await userEvent.type(screen.getByPlaceholderText(/almoço amanhã/), "almoço 23/12 13h{enter}");
    const panel = await screen.findByRole("complementary", { name: "Evento" });
    expect(within(panel).getByLabelText("Título")).toHaveValue("Almoço");
    await waitFor(() => expect(lastWeek(fetched())).toEqual([new Date(2026, 11, 20), new Date(2026, 11, 27)]));
    expect(screen.getByText("Criado: Almoço")).toBeInTheDocument();
  });
});

describe("Agenda: horizontal scroll through days", () => {
  beforeEach(() => window.localStorage.setItem("wisp.agenda.mode", "week"));
  it("moves the week one day per column of sideways scroll, and Shift+wheel does the same", async () => {
    const { fetched } = mount();
    await screen.findByRole("button", { name: /Alinhamento/ });
    const grid = () => screen.getAllByTestId("day-column")[0]!;
    fireEvent.wheel(grid(), { deltaX: 120 });
    await waitFor(() => expect(lastWeek(fetched())).toEqual([new Date(2026, 10, 30), new Date(2026, 11, 7)]));
    expect(screen.getAllByRole("columnheader")).toHaveLength(7);
    expect(screen.getAllByRole("columnheader")[0]).toHaveAccessibleName(/segunda-feira, 30 de novembro/);
    fireEvent.wheel(grid(), { deltaY: -240, shiftKey: true });
    await waitFor(() => expect(lastWeek(fetched())).toEqual([new Date(2026, 10, 28), new Date(2026, 11, 5)]));
    fireEvent.wheel(grid(), { deltaY: 300 });
    expect(screen.getAllByRole("columnheader")[0]).toHaveAccessibleName(/sábado, 28 de novembro/);
  });

  it("goes back to a whole week with Hoje and when switching to Semana", async () => {
    const { fetched } = mount();
    await screen.findByRole("button", { name: /Alinhamento/ });
    fireEvent.wheel(screen.getAllByTestId("day-column")[0]!, { deltaX: 360 });
    await waitFor(() => expect(lastWeek(fetched())).toEqual([new Date(2026, 11, 2), new Date(2026, 11, 9)]));
    await userEvent.click(screen.getByRole("button", { name: "Hoje" }));
    await waitFor(() => expect(lastWeek(fetched())).toEqual([new Date(2026, 10, 29), new Date(2026, 11, 6)]));
    fireEvent.wheel(screen.getAllByTestId("day-column")[0]!, { deltaX: 120 });
    await userEvent.click(screen.getByRole("tab", { name: "Dia" }));
    await userEvent.click(screen.getByRole("tab", { name: "Semana" }));
    await waitFor(() => expect(lastWeek(fetched())).toEqual([new Date(2026, 10, 29), new Date(2026, 11, 6)]));
  });
});

describe("Agenda: list mode scrolls both ways like the Mac", () => {
  beforeEach(() => window.localStorage.setItem("wisp.agenda.mode", "week"));
  it("has no 'Ver dias anteriores' button and loads earlier days on its own", async () => {
    const { fetched } = mount();
    await screen.findByRole("button", { name: /Alinhamento/ });
    await userEvent.click(screen.getByRole("tab", { name: "Agenda" }));
    expect(await screen.findByText("Quinta-feira, 3 de dezembro")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver dias anteriores" })).not.toBeInTheDocument();
    await waitFor(() => expect(fetched().some(([start]) => start.getTime() < new Date(2026, 11, 3).getTime())).toBe(true));
  });
});

describe("Agenda: changing mode from the week", () => {
  beforeEach(() => window.localStorage.setItem("wisp.agenda.mode", "week"));
  const toWeekOf20 = async () => {
    for (let i = 0; i < 3; i++) await userEvent.click(screen.getByRole("button", { name: "Próximo" }));
  };

  it("clicking a day header opens that exact day, also in a week without today", async () => {
    mount();
    await screen.findByRole("button", { name: /Alinhamento/ });
    await toWeekOf20();
    await userEvent.click(within(screen.getByRole("columnheader", { name: /sexta-feira, 25 de dezembro/ })).getByRole("button"));
    expect(await screen.findByText("Sexta-feira, 25 de dezembro")).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader")).toHaveLength(1);
  });

  it("the Dia tab from a week without today lands on the middle of that week", async () => {
    mount();
    await screen.findByRole("button", { name: /Alinhamento/ });
    await toWeekOf20();
    await userEvent.click(screen.getByRole("tab", { name: "Dia" }));
    expect(await screen.findByText("Quarta-feira, 23 de dezembro")).toBeInTheDocument();
  });
});

describe("Agenda: the recording lookup is remembered", () => {
  beforeEach(() => window.localStorage.setItem("wisp.agenda.mode", "week"));
  it("does not ask again for an event with no recording, but does after the meetings feature changes", async () => {
    const { seen, bus } = mount({ extra: (c) => (c.path.startsWith("/api/meetings/meetings/by-event/") ? { meeting: null } : undefined) });
    const asked = () => seen.filter((c) => c.path === "/api/meetings/meetings/by-event/ev1").length;
    await userEvent.click(await screen.findByRole("button", { name: /Alinhamento/ }));
    await waitFor(() => expect(asked()).toBe(1));
    await userEvent.click(screen.getByRole("button", { name: "Fechar" }));
    await userEvent.click(screen.getByRole("button", { name: /Alinhamento/ }));
    await screen.findByRole("complementary", { name: "Evento" });
    expect(asked()).toBe(1);
    act(() => bus.emit({ feature: "meetings", type: "state", state: {} }));
    await waitFor(() => expect(asked()).toBe(2));
  });
});
