import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { HomeTab } from "./HomeTab";
import { mountInShell, recordingFetch, type Seen } from "./testShell";

const EMPTY = "Abra o Spotify ou o Music para ver o que está tocando";
const TRACK = { player: "Spotify", title: "Garota de Ipanema", artist: "Tom Jobim", album: "", is_playing: true, position: 12, duration: 200, key: "k1" };
const at = (h: number, m: number) => new Date(2026, 11, 3, h, m).getTime() / 1000;

type Setup = {
  closed?: boolean;
  persona?: { name: string; avatar: string | null };
  profile?: unknown;
  now?: unknown;
  usage?: unknown;
  conversations?: unknown[];
  telegram?: unknown;
  readiness?: unknown;
  tasks?: unknown;
  order?: unknown;
  extra?: (c: Seen) => unknown;
};

function mount(setup: Setup = {}) {
  const send = vi.fn();
  const open = vi.fn();
  const navigate = vi.fn();
  const setDraft = vi.fn();
  const { impl, seen } = recordingFetch((c) => {
    const custom = setup.extra?.(c);
    if (custom !== undefined) return custom;
    switch (`${c.method} ${c.path}`) {
      case "GET /api/home/profile":
        return setup.profile ?? { user: "Maria da Silva", first_name: "Maria", persona: "Pip", language: "pt-BR" };
      case "GET /api/home/usage":
        return setup.usage ?? { limits: null, tokens: { today: 0, week: 0 } };
      case "GET /api/home/order":
        return { order: setup.order ?? ["music", "usage", "alerts", "conversation"] };
      case "PUT /api/home/order":
        return { order: (c.body as { order: string[] }).order };
      case "GET /api/tasks/list":
        return setup.tasks ?? { configured: false, groups: [], open_count: 0 };
      case "GET /api/music/now":
        return setup.now ?? { track: null, empty: EMPTY };
      case "GET /api/music/artwork":
        return { data_url: null };
      default:
        return c.method === "POST" ? { ok: true } : undefined;
    }
  });
  const newConversation = vi.fn();
  const openTopic = vi.fn();
  const recheck = vi.fn();
  const attachFiles = vi.fn();
  const session = {
    state: { currentId: null, closed: setup.closed ?? false, status: {}, conversations: setup.conversations ?? [], telegram: setup.telegram ?? null, readiness: setup.readiness ?? null, pending: [], attachNotice: null },
    send,
    open,
    openTopic,
    recheck,
    attachFiles,
    detach: vi.fn(),
    imageUrl: vi.fn(),
    stop: vi.fn(),
    newConversation,
    answer: vi.fn(),
  } as never;
  const view = mountInShell(<HomeTab />, { fetchImpl: impl, session, navigate, setDraft, draft: "", persona: setup.persona });
  return { ...view, seen, send, open, openTopic, recheck, attachFiles, navigate, setDraft, newConversation };
}

describe("Início", () => {
  it("greets the user by the first name from the wisp profile and names the persona from the shared hook", async () => {
    mount({ persona: { name: "Pip", avatar: null } });
    expect(await screen.findByRole("heading", { name: "Olá, Maria!" })).toBeInTheDocument();
    expect(screen.getByText("Escreva para o Pip")).toBeInTheDocument();
  });

  it("greets without a name when the profile cannot be read, never inventing one", async () => {
    mount({ extra: (c) => (c.path === "/api/home/profile" ? new Response("x", { status: 500 }) : undefined) });
    expect(await screen.findByRole("heading", { name: "Olá!" })).toBeInTheDocument();
    expect(screen.getByText("Escreva para o Wisp")).toBeInTheDocument();
  });

  it("sends what is typed to a conversation and opens the Conversa tab", async () => {
    const { send, navigate } = mount();
    await screen.findByRole("heading", { name: /Olá/ });
    const field = screen.getByPlaceholderText(/Pergunte ao/);
    await userEvent.type(field, "oi");
    await userEvent.keyboard("{Enter}");
    expect(send).toHaveBeenCalledWith("oi");
    expect(navigate).toHaveBeenCalledWith("conversa");
  });

  it("starts a new conversation first when the current one is closed", async () => {
    const closed = mount({ closed: true });
    await screen.findByRole("heading", { name: /Olá/ });
    await userEvent.type(screen.getByPlaceholderText(/Pergunte ao/), "oi");
    await userEvent.keyboard("{Enter}");
    expect(closed.newConversation).toHaveBeenCalledTimes(1);
    expect(closed.newConversation.mock.invocationCallOrder[0]).toBeLessThan(closed.send.mock.invocationCallOrder[0]!);
  });

  it("keeps the open conversation when it is not closed", async () => {
    const open = mount();
    await screen.findByRole("heading", { name: /Olá/ });
    await userEvent.type(screen.getByPlaceholderText(/Pergunte ao/), "oi");
    await userEvent.keyboard("{Enter}");
    expect(open.newConversation).not.toHaveBeenCalled();
  });
});

describe("Início: Música tile", () => {
  it("shows what is playing and its player", async () => {
    mount({ now: { track: TRACK, empty: EMPTY } });
    const tile = await screen.findByRole("region", { name: "Música" });
    expect(await within(tile).findByText("Garota de Ipanema")).toBeInTheDocument();
    expect(within(tile).getByText("Tom Jobim")).toBeInTheDocument();
    expect(within(tile).getByText("Spotify")).toBeInTheDocument();
    expect(within(tile).getByRole("button", { name: "Pausar" })).toBeInTheDocument();
  });

  it("says what to do when nothing plays", async () => {
    mount();
    const tile = await screen.findByRole("region", { name: "Música" });
    expect(await within(tile).findByText(EMPTY)).toBeInTheDocument();
  });
});

describe("Início: Uso do Claude tile", () => {
  it("shows both limits with their renewal and how old the reading is", async () => {
    const nowSeconds = Date.now() / 1000;
    mount({
      usage: {
        limits: {
          captured_at: nowSeconds - 300,
          rows: [
            { kind: "session", state: "used", percent: 80, resets_at: at(14, 30), severity: "warning" },
            { kind: "week", state: "renewed" },
          ],
        },
        tokens: { today: 1200, week: 30_000 },
      },
    });
    const tile = await screen.findByRole("region", { name: "Uso do Claude" });
    expect(await within(tile).findByText("Sessão 80%")).toBeInTheDocument();
    expect(within(tile).getByText("· renova 14:30")).toBeInTheDocument();
    expect(within(tile).getByText("Semana renovado")).toBeInTheDocument();
    expect(within(tile).getByText("atualizado há 5 min")).toBeInTheDocument();
    expect(within(tile).getByText("Hoje 1,2 mil tokens · 7 dias 30 mil tokens")).toBeInTheDocument();
    expect(within(tile).getByRole("progressbar", { name: "Sessão" })).toHaveAttribute("aria-valuenow", "80");
  });

  it("says to open Claude Code when there is no limit file", async () => {
    mount();
    const tile = await screen.findByRole("region", { name: "Uso do Claude" });
    expect(await within(tile).findByText("Abra o Claude Code para ler o limite")).toBeInTheDocument();
  });

  it("marks a week limit's renewal with the weekday", async () => {
    mount({ usage: { limits: { captured_at: Date.now() / 1000, rows: [{ kind: "week", state: "used", percent: 95, resets_at: at(9, 5), severity: "critical" }] }, tokens: null } });
    const tile = await screen.findByRole("region", { name: "Uso do Claude" });
    expect(await within(tile).findByText("· renova qui 09:05")).toBeInTheDocument();
  });
});

describe("Início: Conversas tile", () => {
  const now = new Date();
  const iso = (d: Date) => d.toISOString();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 18, 5);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 30);
  const summary = (id: string, title: string, updated: Date, preview: string | null = null) => ({ id, title, updated_at: Number.isNaN(updated.getTime()) ? "not a date" : iso(updated), engine: "claude", preview });

  it("lists the newest conversations with date and preview and opens one", async () => {
    const { open, navigate } = mount({ conversations: [summary("c2", "Ideias", yesterday), summary("c1", "Plano da semana", today, "Segunda: revisar")] });
    const tile = await screen.findByRole("region", { name: "Conversas" });
    expect(await within(tile).findByText("Plano da semana")).toBeInTheDocument();
    expect(within(tile).getByText("2")).toBeInTheDocument();
    expect(within(tile).getByText("hoje, 09:30")).toBeInTheDocument();
    expect(within(tile).getByText("ontem, 18:05")).toBeInTheDocument();
    expect(within(tile).getByText("Segunda: revisar")).toBeInTheDocument();
    const rows = within(tile).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("Plano da semana");
    await userEvent.click(rows[0]!);
    expect(open).toHaveBeenCalledWith("c1");
    expect(navigate).toHaveBeenCalledWith("conversa");
  });

  it("shows at most five rows but counts them all", async () => {
    mount({ conversations: Array.from({ length: 7 }, (_, n) => summary(`c${n}`, `Conversa ${n}`, new Date(now.getTime() - n * 60_000))) });
    const tile = await screen.findByRole("region", { name: "Conversas" });
    expect(within(tile).getAllByRole("button")).toHaveLength(5);
    expect(within(tile).getByText("7")).toBeInTheDocument();
  });

  it("joins Telegram topics that have no conversation here, marked and sorted by date, and opens them as topics", async () => {
    const topic = { thread: 7, name: "Casa", session_id: "s", cwd: "", turns: 3, last_used: today.getTime() / 1000 + 60, host: null, fixed: false, conversation: null, conversation_id: null };
    const { openTopic, open } = mount({
      conversations: [summary("c1", "Plano", today)],
      telegram: { enabled: true, status: { state: "up", detail: null }, topics: [topic], error: null },
    });
    const tile = await screen.findByRole("region", { name: "Conversas" });
    const rows = within(tile).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("Casa");
    expect(within(rows[0]!).getByTestId("telegram-marker").querySelector("svg")).not.toBeNull();
    expect(within(rows[1]!).queryByTestId("telegram-marker")).toBeNull();
    expect(within(tile).getByText("2")).toBeInTheDocument();
    await userEvent.click(rows[0]!);
    expect(openTopic).toHaveBeenCalledWith(topic);
    expect(open).not.toHaveBeenCalled();
  });

  it("sorts a conversation with an unreadable date last and shows no date for it", async () => {
    mount({ conversations: [summary("bad", "Sem data", new Date(NaN)), summary("ok", "Com data", today)] });
    const tile = await screen.findByRole("region", { name: "Conversas" });
    const rows = within(tile).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("Com data");
    expect(rows[1]).toHaveTextContent("Sem data");
    expect(within(rows[1]!).queryByText(/hoje|ontem|Invalid/)).toBeNull();
    expect(tile).not.toHaveTextContent("Invalid");
  });

  it("says there are none yet", async () => {
    mount();
    const tile = await screen.findByRole("region", { name: "Conversas" });
    expect(await within(tile).findByText("Nenhuma conversa ainda")).toBeInTheDocument();
  });
});

describe("Início: Notificações tile", () => {
  const item = (title: string, urgent: boolean, occurrence = 1) => ({ line: `- [ ] ${title}`, occurrence, index: 0, owner: null, front: null, title, detail: "", urgent, alert_id: null });

  it("is absent without a tasks file", async () => {
    mount();
    await screen.findByRole("region", { name: "Conversas" });
    await waitFor(() => expect(screen.getAllByRole("region")).toHaveLength(3));
    expect(screen.queryByRole("region", { name: "Notificações" })).not.toBeInTheDocument();
  });

  it("shows a skeleton while Tarefas has not answered, then drops out if there is no tasks file", async () => {
    let answer: (r: Response) => void = () => {};
    mount({ extra: (c) => (c.path === "/api/tasks/list" ? new Promise<Response>((resolve) => (answer = resolve)) : undefined) });
    const tile = await screen.findByRole("region", { name: "Notificações" });
    expect(tile.querySelector("[aria-busy]")).not.toBeNull();
    answer(new Response(JSON.stringify({ configured: false, groups: [], open_count: 0 }), { status: 200 }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Notificações" })).not.toBeInTheDocument());
  });

  it("lists only the urgent lines with a count", async () => {
    mount({ tasks: { configured: true, open_count: 3, groups: [{ title: null, items: [item("Subir o backup", true), item("Ler o livro", false), item("Pagar a luz", true, 2)] }] } });
    const tile = await screen.findByRole("region", { name: "Notificações" });
    expect(await within(tile).findByText("Subir o backup")).toBeInTheDocument();
    expect(within(tile).getByText("Pagar a luz")).toBeInTheDocument();
    expect(within(tile).queryByText("Ler o livro")).toBeNull();
    expect(within(tile).getByText("2")).toBeInTheDocument();
  });

  it("says there is no alert when nothing is urgent", async () => {
    mount({ tasks: { configured: true, open_count: 1, groups: [{ title: null, items: [item("Ler o livro", false)] }] } });
    const tile = await screen.findByRole("region", { name: "Notificações" });
    expect(await within(tile).findByText("Nenhum alerta")).toBeInTheDocument();
  });

  it("says so when the tasks file cannot be read", async () => {
    mount({ extra: (c) => (c.path === "/api/tasks/list" ? new Response(JSON.stringify({ error: "x" }), { status: 500 }) : undefined) });
    const tile = await screen.findByRole("region", { name: "Notificações" });
    expect(await within(tile).findByText("Não consegui ler o arquivo de tarefas")).toBeInTheDocument();
  });
});

describe("Início: composer", () => {
  it("takes the persona name and attaches files like Conversa", async () => {
    const { attachFiles } = mount({ persona: { name: "Pip", avatar: null } });
    expect(await screen.findByPlaceholderText("Pergunte ao Pip…")).toBeInTheDocument();
    const file = new File(["x"], "nota.txt", { type: "text/plain" });
    await userEvent.upload(screen.getByTestId("file-picker"), file);
    expect(attachFiles).toHaveBeenCalledWith([file]);
  });

  it("blocks the input and offers the way out when the engine cannot run", async () => {
    const { navigate, recheck } = mount({ readiness: { state: "claudeMissing", title: "Falta o Claude", detail: "Instale o Claude Code.", action: "settings", blocks: true } });
    expect(await screen.findByText("Instale o Claude Code.")).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Pergunte ao/)).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Abrir Ajustes > Modelo" }));
    expect(navigate).toHaveBeenCalledWith("settings");
    expect(recheck).not.toHaveBeenCalled();
  });

  it("offers Tentar de novo when the block has no settings action", async () => {
    const { recheck } = mount({ readiness: { state: "localChecking", title: "Verificando", detail: "Aguarde o modelo local.", action: null, blocks: true } });
    await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    expect(recheck).toHaveBeenCalledTimes(1);
  });
});

describe("Início: ordem dos cartões", () => {
  it("draws the tiles in the saved order", async () => {
    mount({ order: ["conversation", "usage", "music"] });
    await waitFor(() => expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Conversas", "Uso do Claude", "Música"]));
  });

  it("saves the new order when a tile is dragged onto another slot", async () => {
    const { seen } = mount();
    await screen.findByRole("region", { name: "Conversas" });
    const slots = Array.from(document.querySelectorAll<HTMLElement>("[data-tile]"));
    expect(slots.map((el) => el.dataset.tile)).toEqual(["music", "usage", "conversation"]);
    const boxes = [
      { left: 0, top: 0, width: 100, height: 100 },
      { left: 110, top: 0, width: 100, height: 100 },
      { left: 0, top: 110, width: 210, height: 100 },
    ];
    slots.forEach((el, i) => {
      const b = boxes[i]!;
      el.getBoundingClientRect = () => ({ ...b, x: b.left, y: b.top, right: b.left + b.width, bottom: b.top + b.height, toJSON: () => b });
    });
    const first = slots[0]!;
    fireEvent.pointerDown(first, { button: 0, clientX: 10, clientY: 10 });
    fireEvent(window, new MouseEvent("pointermove", { clientX: 12, clientY: 12 }));
    expect(document.querySelector("[data-lifted]")).toBeNull();
    fireEvent(window, new MouseEvent("pointermove", { clientX: 50, clientY: 150 }));
    expect(document.querySelector("[data-lifted]")).not.toBeNull();
    fireEvent(window, new MouseEvent("pointerup", { clientX: 50, clientY: 150 }));
    await waitFor(() => expect(seen.find((c) => c.method === "PUT" && c.path === "/api/home/order")?.body).toEqual({ order: ["usage", "conversation", "alerts", "music"] }));
  });
});
