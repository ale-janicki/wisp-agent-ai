import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { FakeEventSource, fakeFetch } from "../test/fakes";
import { WispSession } from "../WispSession";
import { state as meetingsState } from "../features/meetings/meetingsKit";
import { PanelShell } from "./PanelShell";

const info = { port: 4242, token: "tok" };
const status = { label: "Pronto", tone: "ok" as const };
const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

const routes = (extra: Record<string, (body: unknown) => unknown> = {}) =>
  fakeFetch({
    "GET /conversations": () => ({ items: [{ id: "c1", title: "A", updated_at: "", engine: "claude" }, { id: "c2", title: "B", updated_at: "", engine: "claude" }] }),
    "GET /api/tasks/list": () => ({ configured: true, groups: [], open_count: 3 }),
    "GET /api/agenda/status": () => ({ connected: true }),
    "GET /api/agenda/events": () => ({
      items: [
        { id: "1", title: "ja foi", start: later(-3), end: later(-2), declined: false, cancelled: false },
        { id: "2", title: "vem", start: later(1), end: later(2), declined: false, cancelled: false },
      ],
    }),
    "GET /api/meetings/state": () => ({ phase: "recording", paused: false }),
    ...extra,
  });

type Extra = { brainAvailable?: boolean; statusLine?: string | null; persona?: { name: string; avatar: string | null }; request?: { id: string; seq: number } };

function Shell({ fetchImpl, ...extra }: { fetchImpl: typeof fetch } & Extra) {
  const [draft, setDraft] = useState("");
  const deps = { fetchImpl, createSource: (u: string) => new FakeEventSource(u) as unknown as EventSource };
  return (
    <WispSession info={info} deps={deps} onSummary={() => {}}>
      {(session, bus) => (
        <PanelShell value={{ info, bus, fetchImpl, session, draft, setDraft, focusComposer: false }} windowed={false} onToggleWindow={() => {}} status={status} {...extra} />
      )}
    </WispSession>
  );
}

beforeEach(() => {
  FakeEventSource.reset();
  localStorage.clear();
});

const sidebar = () => screen.getByRole("navigation", { name: "Abas" });

describe("sidebar sources", () => {
  it("shows counters for conversations, open tasks and events left today, and a dot while recording", async () => {
    render(<Shell fetchImpl={routes().impl} />);
    act(() => FakeEventSource.last().open());
    const conversa = () => within(sidebar()).getByRole("button", { name: "Conversa" });
    await waitFor(() => expect(within(within(sidebar()).getByRole("button", { name: "Tarefas" })).getByText("3")).toBeInTheDocument());
    await waitFor(() => expect(within(within(sidebar()).getByRole("button", { name: "Agenda" })).getByText("1")).toBeInTheDocument());
    await waitFor(() => expect(within(conversa()).getByText("2")).toBeInTheDocument());
    await waitFor(() => expect(within(within(sidebar()).getByRole("button", { name: "Reuniões" })).getByRole("img", { name: "Gravando" })).toBeInTheDocument());
  });

  it("counts the Telegram topics with no conversation here only while Telegram is on", async () => {
    const topic = (thread: number, conversation_id: string | null) => ({ thread, name: `T${thread}`, session_id: `s${thread}`, cwd: "", turns: 1, last_used: null, host: null, fixed: false, conversation: null, conversation_id });
    const view = (enabled: boolean) => () => ({ enabled, status: { state: "up", detail: null }, topics: enabled ? [topic(1, "c1"), topic(2, null), topic(3, null)] : null, error: null });
    const conversa = () => within(sidebar()).getByRole("button", { name: "Conversa" });

    const on = render(<Shell fetchImpl={routes({ "GET /telegram": view(true) }).impl} />);
    act(() => FakeEventSource.last().open());
    // c1 is shown through its topic, c2 is local, and two topics have no conversation: 1 + 1 + 2.
    await waitFor(() => expect(within(conversa()).getByText("4")).toBeInTheDocument());
    on.unmount();

    FakeEventSource.reset();
    render(<Shell fetchImpl={routes({ "GET /telegram": view(false) }).impl} />);
    act(() => FakeEventSource.last().open());
    await waitFor(() => expect(within(conversa()).getByText("2")).toBeInTheDocument());
  });

  it("hides Tarefas without a tasks file and Brain without a brain folder, and falls back to Início", async () => {
    localStorage.setItem("wisp.tab", "tasks");
    const { impl } = routes({ "GET /api/tasks/list": () => ({ configured: false }) });
    render(<Shell fetchImpl={impl} brainAvailable={false} />);
    await waitFor(() => expect(within(sidebar()).queryByRole("button", { name: "Tarefas" })).toBeNull());
    expect(within(sidebar()).queryByRole("button", { name: "Brain" })).toBeNull();
    expect(screen.getByRole("main", { name: "Início" })).toBeInTheDocument();
  });

  it("names the persona and shows the agent's status line", () => {
    render(<Shell fetchImpl={routes().impl} persona={{ name: "Luna", avatar: null }} statusLine="Feito em 3 s" />);
    expect(within(sidebar()).getByText("Luna")).toBeInTheDocument();
    expect(within(sidebar()).getByText("Feito em 3 s")).toBeInTheDocument();
  });

  it("switches tab when asked to, falling back to Início for a tab that is not offered", async () => {
    const { impl } = routes({ "GET /api/tasks/list": () => ({ configured: false }) });
    const view = render(<Shell fetchImpl={impl} request={{ id: "agenda", seq: 1 }} />);
    expect(await screen.findByRole("main", { name: "Agenda" })).toBeInTheDocument();
    view.rerender(<Shell fetchImpl={impl} request={{ id: "tasks", seq: 2 }} />);
    await waitFor(() => expect(screen.getByRole("main", { name: "Início" })).toBeInTheDocument());
  });
});

describe("invalid profile", () => {
  const invalid = { state: "profileInvalid", title: "Perfil inválido", detail: "O perfil não é um JSON válido: Expecting value", action: null, blocks: true };
  const ready = { state: "ready", title: "", detail: "", action: null, blocks: false };

  it("the whole panel becomes the error screen with Recarregar perfil, and the panel comes back once the profile reads", async () => {
    let answer: object = invalid;
    const { impl, calls } = routes({ "GET /readiness": () => answer });
    render(<Shell fetchImpl={impl} />);
    act(() => FakeEventSource.last().open());
    const screenRegion = await screen.findByRole("region", { name: "Configuração do chat" });
    expect(within(screenRegion).getByText("O perfil não é um JSON válido: Expecting value")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Abas" })).toBeNull();
    answer = ready;
    await userEvent.click(within(screenRegion).getByRole("button", { name: "Recarregar perfil" }));
    await waitFor(() => expect(screen.getByRole("navigation", { name: "Abas" })).toBeInTheDocument());
    expect(calls.filter((c) => c.path === "/readiness")).toHaveLength(2);
  });
});

describe("tab settings", () => {
  it("a gear opens the tab's settings page and Voltar returns", async () => {
    const { impl } = routes({
      "GET /api/settings/state": () => ({ version: "1", platform: "win32", engine: "claude", permission: { choice: null, source: "standard", claude_mode: null, profile_is_link: false }, paths: { wisp_dir: "", has_wisp_dir: false, brain: null, brain_default: "", brain_missing: false, brain_learn: false }, profile: { name: "Wisp", user: "", avatar: null }, notices: {}, blocks: { routines: false, hooks: false, commands: false }, setup_finished: true }),
    });
    localStorage.setItem("wisp.tab", "agenda");
    render(<Shell fetchImpl={impl} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ajustes de Agenda" }));
    expect(screen.getByRole("region", { name: "Ajustes de Agenda" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Todos os ajustes" }));
    expect(screen.getByRole("main", { name: "Ajustes" })).toBeInTheDocument();
    expect(localStorage.getItem("wisp.settings.section")).toBe("general");
  });

  it("Conversa draws its gear in its own header and opens the engine, permission and Telegram blocks, not the whole Ajustes", async () => {
    const settings = {
      version: "1", platform: "win32", engine: "claude", permission: { choice: "default", source: "standard", claude_mode: null, profile_is_link: false },
      paths: { wisp_dir: "", has_wisp_dir: false, brain: null, brain_default: "", brain_missing: false, brain_learn: false },
      profile: { name: "Wisp", user: "", avatar: null }, notices: {}, blocks: { routines: false, hooks: false, commands: false }, setup_finished: true,
    };
    const { impl } = routes({
      "GET /api/settings/state": () => settings,
      "GET /api/settings/telegram": () => ({ configured: false }),
      "GET /telegram": () => ({ enabled: false, status: { state: "off", detail: null }, topics: null, error: null }),
    });
    localStorage.setItem("wisp.tab", "conversa");
    render(<Shell fetchImpl={impl} />);
    const gear = await screen.findByRole("button", { name: "Ajustes de Conversa" });
    expect(screen.getAllByRole("button", { name: "Ajustes de Conversa" })).toHaveLength(1);
    expect(within(screen.getByRole("navigation", { name: "Conversas" }).parentElement!).getByRole("button", { name: "Ajustes de Conversa" })).toBe(gear);
    await userEvent.click(gear);
    const page = screen.getByRole("region", { name: "Ajustes de Conversa" });
    expect(await within(page).findByText("Motor")).toBeInTheDocument();
    expect(within(page).getByText("Permissões do Claude")).toBeInTheDocument();
    expect(within(page).getByText("Telegram")).toBeInTheDocument();
    expect(within(page).getByText(/Telegram desligado/)).toBeInTheDocument();
    expect(within(page).getByRole("button", { name: "Conectar Telegram" })).toBeInTheDocument();
    // Blocks of other panes of Ajustes are not there.
    expect(within(page).queryByText("Nome do seu Wisp")).toBeNull();
    await userEvent.click(within(page).getByRole("button", { name: "Voltar" }));
    expect(screen.queryByRole("region", { name: "Ajustes de Conversa" })).toBeNull();
  });

  it("shows the bot's state in the Conversa Telegram block while Telegram is on", async () => {
    const { impl } = routes({
      "GET /api/settings/state": () => ({ version: "1", platform: "win32", engine: "claude", permission: { choice: "default", source: "standard", claude_mode: null, profile_is_link: false }, paths: { brain: null, brain_missing: false }, profile: { name: "Wisp", user: "", avatar: null }, notices: {}, setup_finished: true }),
      "GET /api/settings/telegram": () => ({ configured: true }),
      "GET /telegram": () => ({ enabled: true, status: { state: "down", detail: "sem rede" }, topics: [], error: null }),
    });
    localStorage.setItem("wisp.tab", "conversa");
    render(<Shell fetchImpl={impl} />);
    act(() => FakeEventSource.last().open());
    await userEvent.click(await screen.findByRole("button", { name: "Ajustes de Conversa" }));
    const page = screen.getByRole("region", { name: "Ajustes de Conversa" });
    expect(await within(page).findByText("Bot fora: sem rede")).toBeInTheDocument();
    expect(await within(page).findByRole("button", { name: "Desconectar" })).toBeInTheDocument();
  });

  it.each([
    ["brain", "Brain"],
    ["agenda", "Agenda"],
    ["mymac", "Meu PC"],
    ["music", "Música"],
    ["meetings", "Reuniões"],
  ])("%s has its gear in the shell, exactly one, and it opens that tab's page", async (id, label) => {
    const { impl } = routes({
      "GET /api/settings/state": () => ({ version: "1", platform: "win32", engine: "claude", permission: { choice: null, source: "standard", claude_mode: null, profile_is_link: false }, paths: { wisp_dir: "", has_wisp_dir: false, brain: null, brain_default: "", brain_missing: false, brain_learn: false }, profile: { name: "Wisp", user: "", avatar: null }, notices: {}, blocks: { routines: false, hooks: false, commands: false }, setup_finished: true }),
      "GET /api/meetings/state": () => meetingsState(),
    });
    localStorage.setItem("wisp.tab", id);
    render(<Shell fetchImpl={impl} />);
    const gear = await screen.findByRole("button", { name: `Ajustes de ${label}` });
    expect(screen.getAllByRole("button", { name: `Ajustes de ${label}` })).toHaveLength(1);
    await userEvent.click(gear);
    expect(screen.getByRole("region", { name: `Ajustes de ${label}` })).toBeInTheDocument();
  });

  it("tabs without settings have no gear", async () => {
    localStorage.setItem("wisp.tab", "clipboard");
    render(<Shell fetchImpl={routes().impl} />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
    expect(screen.queryByRole("button", { name: /^Ajustes de/ })).toBeNull();
  });
});
