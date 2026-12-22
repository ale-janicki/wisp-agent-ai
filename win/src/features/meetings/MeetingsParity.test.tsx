import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { createFeatureBus } from "../../api/featureEvents";
import { copilot, detail, models, mount, row, settingsPayload, state } from "./meetingsKit";

describe("Reuniões: the list, the recorder bar and the cards", () => {
  it("counts the meetings, shows the stage percentage and the failure line under a row", async () => {
    mount({
      "GET /api/meetings/state": () => state({ processing: { m0: { kind: "process", stage: "transcribing", fraction: 0.4 } } }),
      "GET /api/meetings/meetings": () => ({
        items: [
          row(),
          row({ id: "m0", title: "Antiga", badge: { label: "transcrevendo", tone: "working" } }),
          row({ id: "m2", title: "Quebrada", badge: { label: "falhou", tone: "failed" }, detail: "não consegui transcrever: sem modelo" }),
        ],
      }),
    });
    const list = await screen.findAllByRole("listitem");
    expect(screen.getByLabelText("3 reuniões")).toHaveTextContent("3");
    expect(within(list[1]!).getByText("transcrevendo 40%")).toBeInTheDocument();
    expect(within(list[2]!).getByText("não consegui transcrever: sem modelo")).toBeInTheDocument();
  });

  it("has no count while the library is empty", async () => {
    mount({});
    await screen.findByText("Nenhuma reunião ainda.");
    expect(screen.queryByLabelText(/^\d+ reuniões$/)).not.toBeInTheDocument();
  });

  it("shows 'Pausado' and drops the level meter while paused", async () => {
    mount({ "GET /api/meetings/state": () => state({ phase: "recording", meeting: "m9", paused: true }) });
    expect(await screen.findByText("Pausado")).toBeInTheDocument();
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Tempo de gravação")).toBeInTheDocument();
  });

  it("offers 'Gravando agora' while recording; a meeting picked from the list shows over the live view and the line brings it back", async () => {
    const user = userEvent.setup();
    mount({
      "GET /api/meetings/state": () => state({ phase: "recording", meeting: "m9" }),
      "GET /api/meetings/meetings": () => ({ items: [row()] }),
      "GET /api/meetings/meetings/m1": () => detail(),
    });
    const live = await screen.findByRole("button", { name: "Gravando agora" });
    expect(screen.getByRole("log", { name: "Transcrição ao vivo" })).toBeInTheDocument();
    await user.click(await screen.findByRole("listitem"));
    expect(await screen.findByRole("heading", { name: "Plano de lançamento", level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole("log", { name: "Transcrição ao vivo" })).not.toBeInTheDocument();
    await user.click(live);
    expect(await screen.findByRole("log", { name: "Transcrição ao vivo" })).toBeInTheDocument();
  });

  it("has no 'Gravando agora' line when idle", async () => {
    mount({});
    await screen.findByRole("button", { name: "Gravar" });
    expect(screen.queryByRole("button", { name: "Gravando agora" })).not.toBeInTheDocument();
  });

  it("the back arrow leaves the meeting for the empty screen", async () => {
    const user = userEvent.setup();
    mount({ "GET /api/meetings/meetings": () => ({ items: [row()] }), "GET /api/meetings/meetings/m1": () => detail() });
    await user.click(await screen.findByRole("listitem"));
    await screen.findByRole("heading", { name: "Plano de lançamento", level: 2 });
    await user.click(screen.getByRole("button", { name: "Voltar às reuniões" }));
    expect(screen.queryByRole("heading", { name: "Plano de lançamento", level: 2 })).not.toBeInTheDocument();
    expect(screen.getByText(/Escolha uma reunião na lista/)).toBeInTheDocument();
  });

  it("opens the meeting that was just recorded when the recording ends", async () => {
    const user = userEvent.setup();
    let phase: "idle" | "recording" = "idle";
    mount({
      "GET /api/meetings/state": () => state({ phase, meeting: phase === "idle" ? null : "m1" }),
      "POST /api/meetings/record/start": () => {
        phase = "recording";
        return state({ phase: "recording", meeting: "m1" });
      },
      "POST /api/meetings/record/stop": () => {
        phase = "idle";
        return state();
      },
      "GET /api/meetings/meetings/m1": () => detail(),
    });
    await user.click(await screen.findByRole("button", { name: "Gravar" }));
    await user.click(await screen.findByRole("button", { name: /Parar/ }));
    expect(await screen.findByRole("heading", { name: "Plano de lançamento", level: 2 })).toBeInTheDocument();
  });

  it("shows a blocked microphone as a card whose button opens the Windows privacy page", async () => {
    const user = userEvent.setup();
    const { calls } = mount({
      "GET /api/meetings/state": () =>
        state({
          cards: [
            {
              id: "mic",
              title: "O Wisp não pode usar o microfone",
              message: "Libere o acesso ao microfone em Configurações.",
              button: "Abrir Configurações do Windows",
              action: "microphone",
              neutral: false,
            },
          ],
        }),
      "POST /api/meetings/permissions/microphone/open": () => ({ ok: true }),
    });
    const card = await screen.findByRole("region", { name: "O Wisp não pode usar o microfone" });
    expect(within(card).getByText("Libere o acesso ao microfone em Configurações.")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Abrir Configurações do Windows" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/meetings/permissions/microphone/open")).toBe(true));
  });

  it("the idle screen has the language picker, which writes the language setting", async () => {
    const user = userEvent.setup();
    const { calls } = mount({ "PUT /api/meetings/settings": () => settingsPayload() });
    await user.selectOptions(await screen.findByLabelText("Idioma da reunião"), "en");
    await waitFor(() => expect(calls.find((c) => c.method === "PUT" && c.path === "/api/meetings/settings")?.body).toEqual({ language: "en" }));
  });

  it("a download in progress shows how many MB of the total", async () => {
    mount({
      "GET /api/meetings/models": () => {
        const m = models(false);
        m.items[0] = { ...m.items[0]!, downloading: true, progress: 0.5 };
        return m;
      },
    });
    const card = await screen.findByRole("region", { name: "Modelos de transcrição" });
    expect(within(card).getByText("231 MB de 461 MB")).toBeInTheDocument();
  });
});

describe("Reuniões: linking a recording to the agenda", () => {
  const now = Date.now();
  const agendaEvent = (over: Record<string, unknown> = {}) => ({
    id: "ev1",
    title: "Alinhamento do time",
    start: new Date(now - 60_000).toISOString(),
    end: new Date(now + 30 * 60_000).toISOString(),
    all_day: false,
    time_zone: null,
    location: null,
    notes: "pauta",
    html_link: null,
    meeting: { provider: "meet", url: "https://meet.google.com/abc" },
    attendees: [
      { name: "Chefe", email: "chefe@x.com", status: "accepted", organizer: true, me: false },
      { name: "Eu", email: "eu@x.com", status: "accepted", organizer: false, me: true },
    ],
    my_status: null,
    declined: false,
    can_respond: false,
    recurring: false,
    busy: true,
    cancelled: false,
    ...over,
  });

  it("Gravar sends the agenda event that is on right now, so the meeting takes its title and people", async () => {
    const user = userEvent.setup();
    const { calls } = mount({
      "GET /api/agenda/events": () => ({ items: [agendaEvent()] }),
      "POST /api/meetings/record/start": () => state({ phase: "recording", meeting: "m9" }),
    });
    await user.click(await screen.findByRole("button", { name: "Gravar" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/meetings/record/start")).toBe(true));
    const body = calls.find((c) => c.path === "/api/meetings/record/start")?.body as { event: Record<string, unknown> };
    expect(body.event).toMatchObject({
      title: "Alinhamento do time",
      notes: "pauta",
      url: "https://meet.google.com/abc",
      organizer: { name: "Chefe", email: "chefe@x.com" },
      attendees: [{ name: "Chefe", email: "chefe@x.com" }],
    });
  });

  it("Gravar starts with no event when the agenda has nothing on or is not connected", async () => {
    const user = userEvent.setup();
    const { calls } = mount({ "POST /api/meetings/record/start": () => state({ phase: "recording", meeting: "m9" }) });
    await user.click(await screen.findByRole("button", { name: "Gravar" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/meetings/record/start")).toBe(true));
    expect(calls.find((c) => c.path === "/api/meetings/record/start")?.body).toEqual({});
  });
});

describe("Reuniões: preparing a meeting", () => {
  const todayAt = (hour: number, minute: number) => new Date(new Date().setHours(hour, minute, 0, 0)).toISOString();
  const agenda = () => ({
    items: [
      {
        id: "ev1",
        title: "Kickoff",
        start: todayAt(9, 30),
        end: todayAt(10, 30),
        all_day: false,
        time_zone: null,
        location: null,
        notes: "pauta do dia",
        html_link: null,
        meeting: null,
        attendees: [{ name: "Ana", email: "ana@x.com", status: "accepted", organizer: false, me: false }],
        my_status: null,
        declined: false,
        can_respond: false,
        recurring: false,
        busy: true,
        cancelled: false,
      },
    ],
  });

  it("picks an event of today and prepares for it", async () => {
    const user = userEvent.setup();
    const { calls } = mount({
      "GET /api/agenda/events": agenda,
      "POST /api/meetings/copilot/prep": () => ({ checklist: [{ id: "p0", text: "Revisar proposta", done: false }] }),
    });
    const picker = await screen.findByLabelText("Evento da agenda");
    await waitFor(() => expect(within(picker).getByRole("option", { name: "09:30 Kickoff" })).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Preparar" })).toBeDisabled();
    await user.selectOptions(picker, "ev1");
    await user.click(screen.getByRole("button", { name: "Preparar" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/meetings/copilot/prep")).toBe(true));
    const sent = calls.find((c) => c.path === "/api/meetings/copilot/prep")?.body as { title: string; event: { title: string; notes: string; attendees: unknown[] } };
    expect(sent.title).toBe("");
    expect(sent.event).toMatchObject({ title: "Kickoff", notes: "pauta do dia", attendees: [{ name: "Ana", email: "ana@x.com" }] });
  });

  it("says there is no event today and can look again", async () => {
    const user = userEvent.setup();
    let asked = 0;
    mount({
      "GET /api/agenda/events": () => {
        asked += 1;
        return { items: [] };
      },
    });
    expect(await screen.findByText("Nenhum evento na agenda hoje")).toBeInTheDocument();
    await waitFor(() => expect(asked).toBe(1));
    await user.click(screen.getByRole("button", { name: "Atualizar eventos" }));
    await waitFor(() => expect(asked).toBe(2));
  });

  it("can be folded away", async () => {
    const user = userEvent.setup();
    mount({});
    const card = await screen.findByRole("region", { name: "Preparar a reunião" });
    expect(within(card).getByLabelText("Assunto")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { expanded: true }));
    expect(within(card).queryByLabelText("Assunto")).not.toBeInTheDocument();
  });

  it("shows 'Preparando…' with Cancelar while the engine runs, and Cancelar stops it", async () => {
    const user = userEvent.setup();
    let release: (value: unknown) => void = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const fake = mount(
      {
        "POST /api/meetings/copilot/prep/cancel": () => {
          release({ checklist: [], cancelled: true });
          return { ok: true };
        },
      },
      createFeatureBus(),
      () => {},
      (impl) =>
        (async (input: RequestInfo | URL, init?: RequestInit) => {
          if (new URL(String(input)).pathname === "/api/meetings/copilot/prep") return new Response(JSON.stringify(await gate), { status: 200 });
          return impl(input, init);
        }) as typeof fetch,
    );
    await user.type(await screen.findByLabelText("Assunto"), "Kickoff");
    await user.click(screen.getByRole("button", { name: "Preparar" }));
    expect(await screen.findByText("Preparando…")).toBeInTheDocument();
    await user.click(within(screen.getByRole("region", { name: "Preparar a reunião" })).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByText("Preparando…")).not.toBeInTheDocument());
    expect(fake.calls.some((c) => c.path === "/api/meetings/copilot/prep/cancel")).toBe(true);
    expect(screen.queryByText(/Não consegui preparar/)).not.toBeInTheDocument();
  });

  it("says when the engine suggested nothing, and when it failed", async () => {
    const user = userEvent.setup();
    let answer: () => unknown = () => ({ checklist: [] });
    mount({ "POST /api/meetings/copilot/prep": () => answer() });
    await user.type(await screen.findByLabelText("Assunto"), "Kickoff");
    await user.click(screen.getByRole("button", { name: "Preparar" }));
    expect(await screen.findByText("O motor não sugeriu nada para esse evento.")).toBeInTheDocument();
    answer = () => {
      throw new Error("boom");
    };
    await user.click(screen.getByRole("button", { name: "Preparar" }));
    expect(await screen.findByText(/Não consegui preparar:/)).toBeInTheDocument();
    expect(screen.queryByText("O motor não sugeriu nada para esse evento.")).not.toBeInTheDocument();
  });

  it("the prepared checklist can be ticked before recording", async () => {
    const user = userEvent.setup();
    const { calls } = mount({
      "GET /api/meetings/state": () => state({ copilot: copilot({ prep: [{ id: "p0", text: "Revisar proposta", done: false }] }) }),
      "PUT /api/meetings/copilot/checklist/p0": () => ({ checklist: [] }),
    });
    await user.click(await screen.findByLabelText("Revisar proposta"));
    await waitFor(() => expect(calls.find((c) => c.path.endsWith("/checklist/p0"))?.body).toEqual({ done: true }));
    expect(screen.getByText("Checklist (aparece durante a gravação e vai para a nota)")).toBeInTheDocument();
  });
});

describe("Reuniões: the copilot", () => {
  const metrics = {
    duration_s: 60,
    silence_s: 5,
    you: { words: 40, speaking_s: 30, wpm: 80, questions: 1, longest_monologue_s: 72 },
    others: { words: 10, speaking_s: 10, wpm: 60, questions: 0, longest_monologue_s: 5 },
  };

  it("shows the longest monologue of each side and the talk-share bar", async () => {
    mount({ "GET /api/meetings/state": () => state({ phase: "recording", meeting: "m9", copilot: copilot({ metrics }) }) });
    expect(await screen.findByText("Maior monólogo")).toBeInTheDocument();
    expect(screen.getByText("Você 1:12 · Outros 0:05")).toBeInTheDocument();
    expect(document.querySelector('[role="presentation"]')).not.toBeNull();
  });

  it("says what the suggestions are doing, and why they gave nothing", async () => {
    const live = (status: string | null) => state({ phase: "recording", meeting: "m9", copilot: copilot({ assist: true, assist_status: status }) });
    let current = live("Pensando…");
    const { bus } = mount({ "GET /api/meetings/state": () => current });
    expect(await screen.findByText("Pensando…")).toBeInTheDocument();
    current = live("Sem sugestões agora: a IA local não está pronta");
    act(() => bus.emit({ feature: "meetings", type: "state", state: current }));
    expect(await screen.findByText("Sem sugestões agora: a IA local não está pronta")).toBeInTheDocument();
  });

  it("brain results expand to their excerpt and open the note in the Brain tab", async () => {
    const user = userEvent.setup();
    const navigate = vi.fn();
    localStorage.removeItem("wisp.brain.open");
    mount(
      {
        "GET /api/meetings/state": () =>
          state({
            phase: "recording",
            meeting: "m9",
            copilot: copilot({ lookup: true, hits: [{ path: "clientes/acme.md", title: "Acme", snippet: "Contrato renovado em março" }] }),
          }),
      },
      createFeatureBus(),
      navigate,
    );
    const toggle = await screen.findByRole("button", { name: /Acme/, expanded: false });
    expect(screen.queryByText("Contrato renovado em março")).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByText("Contrato renovado em março")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Abrir Acme" }));
    expect(JSON.parse(localStorage.getItem("wisp.brain.open") ?? "{}")).toEqual({ path: "clientes/acme.md" });
    expect(navigate).toHaveBeenCalledWith("brain");
  });

  it("says nothing was found yet when the brain lookup is on and empty", async () => {
    mount({ "GET /api/meetings/state": () => state({ phase: "recording", meeting: "m9", copilot: copilot({ lookup: true }) }) });
    expect(await screen.findByText("Nada achado ainda.")).toBeInTheDocument();
  });
});

describe("Reuniões: library notices, the brain note and the settings", () => {
  const clipboard = () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void written.push(text) }, configurable: true });
    return written;
  };

  it("shows the library notices in the app's words, info and error apart", async () => {
    const { bus } = mount({});
    await screen.findByRole("button", { name: "Gravar" });
    act(() => bus.emit({ feature: "meetings", type: "notice", tone: "info", message: "Salvo no brain: meetings/plano.md" }));
    expect(await screen.findByText("Salvo no brain: meetings/plano.md")).toBeInTheDocument();
    act(() => bus.emit({ feature: "meetings", type: "notice", message: "Não consegui gerar a nota: sem IA" }));
    expect(await screen.findByText("Não consegui gerar a nota: sem IA")).toBeInTheDocument();
    act(() => bus.emit({ feature: "meetings", type: "webhook_result", ok: true, title: "Plano", host: "hooks.example.org" }));
    expect(await screen.findByText('Enviei "Plano" para hooks.example.org.')).toBeInTheDocument();
  });

  it("copying says what was copied", async () => {
    const user = userEvent.setup();
    const written = clipboard();
    mount({ "GET /api/meetings/meetings": () => ({ items: [row()] }), "GET /api/meetings/meetings/m1": () => detail() });
    await user.click(await screen.findByRole("listitem"));
    await user.click(await screen.findByRole("button", { name: "Mais ações" }));
    await user.click(screen.getByRole("menuitem", { name: "Copiar" }));
    expect(await screen.findByText("Nota copiada.")).toBeInTheDocument();
    expect(written[0]).toContain("Combinamos a data.");
    await user.click(screen.getByRole("tab", { name: "Transcrição" }));
    await user.click(screen.getByRole("button", { name: "Mais ações" }));
    await user.click(screen.getByRole("menuitem", { name: "Copiar" }));
    expect(await screen.findByText("Transcrição copiada.")).toBeInTheDocument();
    expect(written[1]).toContain("[0:01] Você: olá a todos");
  });

  it("'Abrir no brain' opens the note in the Brain tab", async () => {
    const user = userEvent.setup();
    const navigate = vi.fn();
    localStorage.removeItem("wisp.brain.open");
    const { calls } = mount(
      {
        "GET /api/meetings/meetings": () => ({ items: [row()] }),
        "GET /api/meetings/meetings/m1": () => detail({ brain: { label: "Abrir no brain", opens_note: true } }),
        "POST /api/meetings/meetings/m1/open-brain-note": () => ({ path: "meetings/plano.md" }),
      },
      createFeatureBus(),
      navigate,
    );
    await user.click(await screen.findByRole("listitem"));
    await user.click(await screen.findByRole("button", { name: "Abrir no brain" }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/open-brain-note"))).toBe(true));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("brain"));
    expect(JSON.parse(localStorage.getItem("wisp.brain.open") ?? "{}")).toEqual({ path: "meetings/plano.md" });
  });

  it("a note that lives outside the brain opens in Explorer and leaves the tab alone", async () => {
    const user = userEvent.setup();
    const navigate = vi.fn();
    const { calls } = mount(
      {
        "GET /api/meetings/meetings": () => ({ items: [row()] }),
        "GET /api/meetings/meetings/m1": () => detail({ brain: { label: "Abrir no brain", opens_note: true } }),
        "POST /api/meetings/meetings/m1/open-brain-note": () => ({ path: null }),
      },
      createFeatureBus(),
      navigate,
    );
    await user.click(await screen.findByRole("listitem"));
    await user.click(await screen.findByRole("button", { name: "Abrir no brain" }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/open-brain-note"))).toBe(true));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("the settings page has the echo-cancel choice and writes it", async () => {
    const user = userEvent.setup();
    const { calls } = mount({ "PUT /api/meetings/settings": () => settingsPayload() });
    await user.click(await screen.findByRole("button", { name: "Ajustes das reuniões" }));
    const picker = await screen.findByLabelText("Cancelar eco do alto-falante");
    expect(within(picker).getAllByRole("option").map((o) => o.textContent)).toEqual(["Automático", "Sempre", "Nunca"]);
    await user.selectOptions(picker, "never");
    await waitFor(() => expect(calls.find((c) => c.method === "PUT" && c.path === "/api/meetings/settings")?.body).toEqual({ echoCancel: "never" }));
  });

  it("the saved webhook address can be removed and the key copied", async () => {
    const user = userEvent.setup();
    const written = clipboard();
    const hooked = { ...settingsPayload(), webhook: { url_set: true, masked_url: "https://hooks.example.org/•••", secret_set: true, enabled: true, signs: true } };
    const { calls } = mount({
      "GET /api/meetings/settings": () => hooked,
      "PUT /api/meetings/webhook": () => hooked.webhook,
      "GET /api/meetings/webhook/secret": () => ({ secret: "abc123" }),
    });
    await user.click(await screen.findByRole("button", { name: "Ajustes das reuniões" }));
    await user.click(await screen.findByRole("button", { name: "Copiar a chave" }));
    expect(await screen.findByText("Chave copiada.")).toBeInTheDocument();
    expect(written).toEqual(["abc123"]);
    // The key is never put on screen, and there is no button that would.
    expect(screen.queryByText("abc123")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mostrar a chave" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remover endereço" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT" && c.path === "/api/meetings/webhook")?.body).toEqual({ url: "" }));
  });

  it("the webhook card names the meeting and where it goes", async () => {
    const offer = { id: "m1", title: "Plano de lançamento", host: "hooks.example.org", masked_url: "https://hooks.example.org/•••", preview: "Resumo", size: "312 B", signed: true, body: "{}", formatted: "{}" };
    mount({ "GET /api/meetings/state": () => state({ webhook_offers: { m1: offer } }) });
    const card = await screen.findByRole("region", { name: "Enviar para o webhook" });
    expect(within(card).getByRole("heading", { name: 'Enviar "Plano de lançamento" para hooks.example.org?' })).toBeInTheDocument();
    expect(within(card).getByText(/Não vai: a transcrição, os marcadores, a checklist nem o texto das métricas/)).toBeInTheDocument();
    expect(within(card).getByText(/Assinado com HMAC-SHA256/)).toBeInTheDocument();
    expect(within(card).getByText(/título, data, duração, resumo, pontos principais, ações e as métricas em números/)).toBeInTheDocument();
  });

  it("gentle notices stack as chips, each dismissed on its own", async () => {
    const user = userEvent.setup();
    const live = state({
      phase: "recording",
      meeting: "m9",
      copilot: copilot({
        nudges: true,
        nudge: { kind: "noQuestion", text: "Nenhuma pergunta há 11 min" },
        nudge_list: [{ id: "n1", kind: "monologue", text: "Monólogo de 3 min" }, { id: "n2", kind: "noQuestion", text: "Nenhuma pergunta há 11 min" }],
      }),
    });
    const { calls } = mount({ "GET /api/meetings/state": () => live, "POST /api/meetings/copilot/nudge/dismiss": () => copilot() });
    expect(await screen.findByText("Monólogo de 3 min")).toBeInTheDocument();
    expect(screen.getByText("Nenhuma pergunta há 11 min")).toBeInTheDocument();
    const dismiss = screen.getAllByRole("button", { name: "Dispensar aviso" });
    expect(dismiss).toHaveLength(2);
    await user.click(dismiss[0]!);
    await waitFor(() => expect(calls.find((c) => c.path.endsWith("/nudge/dismiss"))?.body).toEqual({ id: "n1" }));
  });
});
