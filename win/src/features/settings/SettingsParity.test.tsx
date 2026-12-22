import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AutomationsPane, integrationsSummary, type MusicStatus } from "./AutomationsPane";
import { OrderGroup } from "./AppearancePane";
import { GeneralPane } from "./GeneralPane";
import { ModelPane } from "./ModelPane";
import { LOGIN_DEFAULTED_KEY, enableOpenAtLoginOnce, type LoginItemApi } from "./loginItem";
import { TERMINAL_HOOKS_KEY } from "./terminalHooks";
import { baseState, check, renderWith } from "./testkit";
import { preferences } from "../terminal/store";
import type { LoginStatus } from "./types";

const music = (over: Partial<MusicStatus> = {}): MusicStatus => ({ has_client_id: true, client_id: "abc123", signed_in: false, signing_in: false, media: true, ...over });
const agendaNone = { connected: false, providers: [{ kind: "google", connected: false, has_client: false }] };
const general = (routes: Parameters<typeof renderWith>[0], reveal = vi.fn(async () => {})) =>
  renderWith(
    { "GET /api/settings/lessons": () => ({ lessons: [], pending: [] }), ...routes },
    <GeneralPane state={baseState()} reload={async () => {}} openSetup={() => {}} reveal={reveal} loginItem={{ available: false, status: async () => ({ state: "disabled", error: null }), set: async () => ({ state: "enabled", error: null }) }} />,
  );

beforeEach(() => localStorage.clear());

describe("Aparência: Ordem", () => {
  it("Restaurar ordem of the Início cards puts the default order back with order null, like the Mac", async () => {
    let saved: unknown = ["conversation", "usage", "alerts", "music"];
    const view = renderWith(
      { "GET /api/home/order": () => ({ order: saved }), "PUT /api/home/order": () => ((saved = ["music", "usage", "alerts", "conversation"]), { order: saved }) },
      <OrderGroup />,
    );
    const buttons = screen.getAllByRole("button", { name: "Restaurar ordem" });
    await waitFor(() => expect(buttons[0]).toBeEnabled());
    await userEvent.click(buttons[0]!);
    expect(await screen.findByText("Cartões do Início na ordem de fábrica.")).toBeInTheDocument();
    expect(view.calls.find((c) => c.method === "PUT" && c.path === "/api/home/order")?.body).toEqual({ order: null });
    expect(buttons[0]).toBeDisabled();
  });

  it("Restaurar ordem of the Conversa topics clears telegramOrder", async () => {
    const view = renderWith({ "GET /api/home/order": () => ({ order: null }), "PUT /telegram/order": () => ({ order: [] }) }, <OrderGroup />);
    await userEvent.click(screen.getAllByRole("button", { name: "Restaurar ordem" })[1]!);
    expect(await screen.findByText("Tópicos da Conversa na ordem de fábrica.")).toBeInTheDocument();
    expect(view.calls.find((c) => c.method === "PUT" && c.path === "/telegram/order")?.body).toEqual({ order: [] });
  });

  it("says so when the sidecar refuses", async () => {
    renderWith({ "GET /api/home/order": () => ({ order: ["usage", "music", "alerts", "conversation"] }) }, <OrderGroup />);
    const first = screen.getAllByRole("button", { name: "Restaurar ordem" })[0]!;
    await waitFor(() => expect(first).toBeEnabled());
    await userEvent.click(first);
    expect(await screen.findByText("Não consegui restaurar a ordem.")).toBeInTheDocument();
  });
});

describe("Geral: Copiados, shell e pasta", () => {
  it("Guardar copiados shows the capture flag and turns it off through the clipboard feature", async () => {
    const view = general({ "GET /api/clipboard/items": () => ({ items: [], capture: true }), "PUT /api/clipboard/capture": (body) => ({ capture: (body as { enabled: boolean }).enabled }) });
    const toggle = screen.getByRole("switch", { name: "Guardar copiados" });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    expect(view.calls.find((c) => c.method === "PUT" && c.path === "/api/clipboard/capture")?.body).toEqual({ enabled: false });
  });

  it("Guardar copiados reports a failed change instead of pretending", async () => {
    general({ "GET /api/clipboard/items": () => ({ items: [], capture: true }) });
    const toggle = screen.getByRole("switch", { name: "Guardar copiados" });
    await waitFor(() => expect(toggle).toBeEnabled());
    await userEvent.click(toggle);
    expect(await screen.findByText("Não consegui mudar o que o Wisp guarda dos copiados.")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("Integração do shell (blocos) is on by default and writes the key the terminal reads", async () => {
    general({});
    const toggle = screen.getByRole("switch", { name: "Integração do shell (blocos)" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(preferences.hooks()).toBe(true);
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(localStorage.getItem(TERMINAL_HOOKS_KEY)).toBe("false");
    expect(preferences.hooks()).toBe(false);
  });

  it("Programas em tela cheia saves the list the terminal reads, once per edit, without repeats", async () => {
    localStorage.removeItem("wisp.terminal.interactiveCommands");
    general({});
    const input = screen.getByLabelText("Programas em tela cheia");
    expect(input).toHaveValue("");
    await userEvent.type(input, "meuapp, outro  meuapp");
    await userEvent.tab();
    expect(input).toHaveValue("meuapp, outro");
    expect(JSON.parse(localStorage.getItem("wisp.terminal.interactiveCommands")!)).toEqual(["meuapp", "outro"]);
    expect(preferences.interactiveCommands!()).toEqual(["meuapp", "outro"]);
    await userEvent.clear(input);
    await userEvent.type(input, "so{Enter}");
    expect(preferences.interactiveCommands!()).toEqual(["so"]);
    localStorage.removeItem("wisp.terminal.interactiveCommands");
  });

  it("Mostrar no Explorer reveals the Wisp folder the sidecar resolved (no ~ in what is sent)", async () => {
    const reveal = vi.fn(async () => {});
    general({ "GET /api/settings/folder": () => ({ path: "C:\\Users\\x\\Wisp" }) }, reveal);
    await userEvent.click(screen.getAllByRole("button", { name: "Mostrar no Explorer" })[0]!);
    await waitFor(() => expect(reveal).toHaveBeenCalledWith("C:\\Users\\x\\Wisp"));
  });

  it("Mostrar no Explorer says when it could not", async () => {
    general({});
    await userEvent.click(screen.getAllByRole("button", { name: "Mostrar no Explorer" })[0]!);
    expect(await screen.findByText("Não consegui abrir a pasta do Wisp.")).toBeInTheDocument();
  });
});

describe("Automações: Integrações", () => {
  const open = async () => userEvent.click(await screen.findByRole("button", { name: /^Integrações/ }));

  it("summary counts what is connected, like the Mac's N · M conectadas", () => {
    expect(integrationsSummary(null, null)).toBe("3");
    expect(integrationsSummary(music({ media: false }), agendaNone)).toBe("3");
    expect(integrationsSummary(music({ signed_in: true }), { providers: [{ kind: "google", connected: true }] })).toBe("3 · 3 conectadas");
    expect(integrationsSummary(music({ media: false, signed_in: true }), agendaNone)).toBe("3 · 1 conectada");
  });

  it("Spotify shows its state, saves a corrected Client ID and signs out", async () => {
    let status = music({ signed_in: true });
    const view = renderWith(
      {
        "GET /api/music/status": () => status,
        "PUT /api/music/client": (body) => ((status = { ...status, client_id: (body as { client_id: string }).client_id }), status),
        "POST /api/music/signout": () => ((status = { ...status, signed_in: false }), status),
        "GET /api/agenda/status": () => agendaNone,
      },
      <AutomationsPane state={baseState({ blocks: { routines: false, hooks: false, commands: false } })} />,
    );
    expect(await screen.findByRole("button", { name: /^Integrações.*3 · 2 conectadas/ })).toBeInTheDocument();
    await open();
    expect(await screen.findByText("Conectado. A sessão fica guardada só neste PC, protegida pelo Windows.")).toBeInTheDocument();
    const field = screen.getByLabelText("Spotify Client ID");
    await userEvent.clear(field);
    await userEvent.type(field, "novo-id");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(view.calls.find((c) => c.method === "PUT" && c.path === "/api/music/client")?.body).toEqual({ client_id: "novo-id" }));
    await userEvent.click(screen.getByRole("button", { name: "Sair" }));
    await waitFor(() => expect(view.calls.some((c) => c.method === "POST" && c.path === "/api/music/signout")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Sair" })).not.toBeInTheDocument());
  });

  it("without a Client ID it says how to get one and Salvar waits for text", async () => {
    renderWith(
      { "GET /api/music/status": () => music({ has_client_id: false, client_id: "" }), "GET /api/agenda/status": () => agendaNone },
      <AutomationsPane state={baseState()} />,
    );
    await open();
    expect(await screen.findByText(/cadastre o endereço http:\/\/127\.0\.0\.1:43821\/callback/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salvar" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Sair" })).not.toBeInTheDocument();
    expect(screen.getAllByText("Não configurado").length).toBeGreaterThan(0);
  });

  it("a failed sign-out is said, not swallowed", async () => {
    renderWith({ "GET /api/music/status": () => music({ signed_in: true }), "GET /api/agenda/status": () => agendaNone }, <AutomationsPane state={baseState()} />);
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "Sair" }));
    expect(await screen.findByText("Não consegui sair do Spotify.")).toBeInTheDocument();
  });
});

describe("Modelo: instalar o Codex", () => {
  it("offers the command with Copiar comando, and the login hint names the engine", async () => {
    const write = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    renderWith(
      { "GET /api/settings/doctor": () => ({ checks: [check("claude", true), check("claude_login", true), check("codex", false), check("codex_login", false)] }) },
      <ModelPane state={baseState({ engine: "codex" })} reload={async () => {}} />,
    );
    expect(await screen.findByText("npm install -g @openai/codex")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Copiar comando" }));
    expect(write).toHaveBeenCalledWith("npm install -g @openai/codex");
  });

  it("an installed Codex without login says Codex, not Claude, in the terminal hint", async () => {
    renderWith(
      { "GET /api/settings/doctor": () => ({ checks: [check("claude", true), check("claude_login", true), check("codex", true), check("codex_login", false)] }) },
      <ModelPane state={baseState({ engine: "codex" })} reload={async () => {}} />,
    );
    expect(await screen.findByText("Uma janela de terminal abre e pede o login do Codex.")).toBeInTheDocument();
  });
});

describe("Setup concluído: abrir ao ligar", () => {
  const api = (state: LoginStatus["state"]): LoginItemApi & { set: ReturnType<typeof vi.fn> } => ({
    available: true,
    status: async () => ({ state, error: null }),
    set: vi.fn(async () => ({ state: "enabled", error: null }) as LoginStatus),
  });

  it("turns it on once, the first time", async () => {
    const item = api("disabled");
    await enableOpenAtLoginOnce(item);
    expect(item.set).toHaveBeenCalledWith(true);
    expect(localStorage.getItem(LOGIN_DEFAULTED_KEY)).toBe("yes");
    await enableOpenAtLoginOnce(item);
    expect(item.set).toHaveBeenCalledTimes(1);
  });

  it("never undoes what the user turned off in the Task Manager, and does nothing outside the app", async () => {
    const off = api("turned_off_by_user");
    await enableOpenAtLoginOnce(off);
    expect(off.set).not.toHaveBeenCalled();
    const outside = { ...api("disabled"), available: false };
    await enableOpenAtLoginOnce(outside);
    expect(outside.set).not.toHaveBeenCalled();
  });
});
