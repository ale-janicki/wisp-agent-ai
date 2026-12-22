import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { FakeEventSource, fakeFetch } from "./test/fakes";

type Handlers = { onClose: () => void; onToggle: () => void; onAgenda?: () => void };
const bridge = vi.hoisted(() => ({
  setMode: vi.fn(async () => {}),
  quit: vi.fn(async () => {}),
  toggleFullscreen: vi.fn(async () => {}),
  initialMode: vi.fn(async () => "pill" as const),
  openTarget: vi.fn(async () => {}),
  readSidecar: vi.fn(async () => ({ status: "ready" as const, port: 4242, token: "tok" })),
  handlers: null as null | Handlers,
  listenShell: vi.fn(async (h: Handlers) => {
    bridge.handlers = h;
    return () => {};
  }),
}));
vi.mock("./shell/bridge", () => bridge);

const { impl } = fakeFetch({ "GET /conversations": () => ({ items: [] }) });
const deps = { fetchImpl: impl, createSource: (u: string) => new FakeEventSource(u) as unknown as EventSource };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  FakeEventSource.reset();
  bridge.setMode.mockClear();
  bridge.toggleFullscreen.mockClear();
  localStorage.setItem("wisp.tab", "conversa");
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

describe("shell behaviour", () => {
  it("opens on hover after the dwell and closes as soon as the pointer leaves", async () => {
    render(<App deps={deps} />);
    await settle();
    const pill = screen.getByRole("button", { name: "Wisp" });
    await userEvent.hover(pill);
    await act(async () => void (await vi.advanceTimersByTimeAsync(350)));
    expect(bridge.setMode).toHaveBeenLastCalledWith("panel", false);

    const panel = screen.getByTestId("panel");
    await userEvent.hover(panel);
    await userEvent.unhover(panel);
    expect(bridge.setMode).toHaveBeenLastCalledWith("pill", false);
  });

  it("keeps a panel opened by click when the pointer leaves, and Esc closes it", async () => {
    render(<App deps={deps} />);
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "Wisp" }));
    expect(bridge.setMode).toHaveBeenLastCalledWith("panel", true);
    const box = screen.getByPlaceholderText("Pergunte ao Wisp…");
    await userEvent.type(box, "rascunho");
    const panel = screen.getByTestId("panel");
    await userEvent.unhover(panel);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(bridge.setMode).toHaveBeenLastCalledWith("panel", true);

    await userEvent.keyboard("{Escape}");
    expect(bridge.setMode).toHaveBeenLastCalledWith("pill", false);
  });

  it("a search box with text clears on Esc instead of closing the panel", async () => {
    render(<App deps={deps} />);
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "Wisp" }));
    const search = document.createElement("input");
    search.type = "search";
    search.value = "abc";
    document.body.append(search);
    search.focus();
    await userEvent.keyboard("{Escape}");
    expect(bridge.setMode).toHaveBeenLastCalledWith("panel", true);
    search.remove();
  });

  it("opens as a window, stays open on Esc and on mouse leave, and goes back to the pill when the window is closed", async () => {
    localStorage.setItem("wisp.tab", "home");
    render(<App deps={deps} />);
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "Wisp" }));
    await userEvent.click(screen.getByRole("button", { name: "Abrir em janela" }));
    expect(bridge.setMode).toHaveBeenLastCalledWith("window", true);
    expect(screen.getByTestId("panel")).toHaveAttribute("data-windowed", "true");

    await userEvent.keyboard("{Escape}");
    await userEvent.unhover(screen.getByTestId("panel"));
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(bridge.setMode).toHaveBeenLastCalledWith("window", true);

    await userEvent.click(screen.getByRole("button", { name: "Voltar ao painel" }));
    expect(bridge.setMode).toHaveBeenLastCalledWith("panel", true);
    await userEvent.click(screen.getByRole("button", { name: "Abrir em janela" }));
    await act(async () => bridge.handlers!.onClose());
    expect(bridge.setMode).toHaveBeenLastCalledWith("pill", false);
  });

  it("Ctrl+Shift+W opens the window, F11 toggles full screen, Ctrl+W closes it", async () => {
    render(<App deps={deps} />);
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "Wisp" }));
    await userEvent.keyboard("{Control>}{Shift>}w{/Shift}{/Control}");
    expect(bridge.setMode).toHaveBeenLastCalledWith("window", true);
    await userEvent.keyboard("{F11}");
    expect(bridge.toggleFullscreen).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Control>}w{/Control}");
    expect(bridge.setMode).toHaveBeenLastCalledWith("pill", false);
  });

  it("the global shortcut brings an open window forward instead of leaving it", async () => {
    render(<App deps={deps} />);
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "Wisp" }));
    await userEvent.keyboard("{Control>}{Shift>}w{/Shift}{/Control}");
    bridge.setMode.mockClear();
    await act(async () => bridge.handlers!.onToggle());
    expect(bridge.setMode).toHaveBeenCalledWith("window", true);
    expect(screen.getByTestId("panel")).toHaveAttribute("data-windowed", "true");
  });

  it("comes back as a window without telling Rust to turn into the pill", async () => {
    localStorage.setItem("wisp.tab", "home");
    bridge.initialMode.mockResolvedValueOnce("window" as never);
    render(<App deps={deps} />);
    await settle();
    expect(screen.getByTestId("panel")).toHaveAttribute("data-windowed", "true");
    // Rust already applied the saved window; any setMode here would shrink and undecorate it.
    expect(bridge.setMode).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Voltar ao painel" }));
    expect(bridge.setMode).toHaveBeenCalledTimes(1);
    expect(bridge.setMode).toHaveBeenLastCalledWith("panel", true);
  });

  it("asks Rust for the pill only after it has learned which mode the app started in", async () => {
    bridge.initialMode.mockClear();
    render(<App deps={deps} />);
    await settle();
    expect(bridge.initialMode).toHaveBeenCalledTimes(1);
    const first = bridge.setMode.mock.invocationCallOrder[0] ?? Infinity;
    expect(bridge.initialMode.mock.invocationCallOrder[0]!).toBeLessThan(first);
    expect(bridge.setMode).toHaveBeenCalledWith("pill", false);
  });
});

describe("first run", () => {
  const settingsState = (finished: boolean) => ({
    version: "0.2.5", platform: "win32", engine: "claude",
    permission: { choice: null, source: "standard", claude_mode: null, profile_is_link: false },
    paths: { wisp_dir: "", has_wisp_dir: false, brain: null, brain_default: "", brain_missing: false, brain_learn: false },
    profile: { name: "Wisp", user: "", avatar: null },
    notices: { doNotDisturb: false, reply: true, telegram: true, reminder: true, update: true, approval: true, meeting: true, invite: true },
    blocks: { routines: false, hooks: false, commands: false },
    setup_finished: finished,
  });
  const withSettings = (finished: boolean) => ({
    ...deps,
    fetchImpl: fakeFetch({ "GET /conversations": () => ({ items: [] }), "GET /api/settings/state": () => settingsState(finished) }).impl,
  });

  it("opens the panel on Ajustes by itself while setup is not finished", async () => {
    localStorage.setItem("wisp.tab", "home");
    render(<App deps={withSettings(false)} />);
    await settle();
    await settle();
    expect(bridge.setMode).toHaveBeenCalledWith("panel", true);
    expect(await screen.findByRole("main", { name: "Ajustes" })).toBeInTheDocument();
  });

  it("stays a pill when setup is finished", async () => {
    render(<App deps={withSettings(true)} />);
    await settle();
    await settle();
    expect(bridge.setMode).not.toHaveBeenCalledWith("panel", true);
    expect(screen.queryByTestId("panel")).toBeNull();
  });
});
