import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { FakeEventSource, fakeFetch } from "./test/fakes";

const bridge = vi.hoisted(() => ({
  setMode: vi.fn(async () => {}),
  quit: vi.fn(async () => {}),
  toggleFullscreen: vi.fn(async () => {}),
  avatarImage: vi.fn(async () => null),
  initialMode: vi.fn(async () => "pill" as const),
  openTarget: vi.fn(async () => {}),
  readSidecar: vi.fn(async () => ({ status: "ready" as const, port: 4242, token: "tok" })),
  listenShell: vi.fn(async () => () => {}),
}));
vi.mock("./shell/bridge", () => bridge);

const defaults = { reply: true, telegram: true, reminder: true, update: true, approval: true, meeting: true, invite: true, doNotDisturb: false };

const withNotices = (notices: object) => {
  const { impl } = fakeFetch({
    "GET /conversations": () => ({ items: [] }),
    "GET /api/settings/state": () => ({ notices: { ...defaults, ...notices }, setup_finished: true }),
  });
  return { fetchImpl: impl, createSource: (u: string) => new FakeEventSource(u) as unknown as EventSource };
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  FakeEventSource.reset();
  bridge.setMode.mockClear();
  bridge.openTarget.mockClear();
  localStorage.setItem("wisp.tab", "home");
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const reply = () =>
  act(async () => {
    FakeEventSource.last().emit({ conversation_id: "c1", type: "result", usage: {}, text: "pronto, terminei", is_error: false });
    await vi.advanceTimersByTimeAsync(0);
  });
const card = () => screen.queryByRole("group", { name: /^Aviso:/ });

describe("pill notices", () => {
  it("drops a card under the pill for six seconds when replies are enabled", async () => {
    render(<App deps={withNotices({})} />);
    await settle();
    await reply();
    expect(within(card()!).getByText("pronto, terminei")).toBeInTheDocument();
    expect(bridge.setMode).toHaveBeenLastCalledWith("notice", false);
    await act(async () => void (await vi.advanceTimersByTimeAsync(6100)));
    expect(card()).toBeNull();
    expect(bridge.setMode).toHaveBeenLastCalledWith("pill", false);
  });

  it("the card waits while the pointer rests on it and can be dismissed", async () => {
    render(<App deps={withNotices({})} />);
    await settle();
    await reply();
    await userEvent.hover(card()!);
    await act(async () => void (await vi.advanceTimersByTimeAsync(9000)));
    expect(card()).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Dispensar" }));
    expect(card()).toBeNull();
  });

  it("clicking the card opens its conversation in the panel", async () => {
    render(<App deps={withNotices({})} />);
    await settle();
    await reply();
    await userEvent.click(within(card()!).getByText("pronto, terminei"));
    expect(localStorage.getItem("wisp.tab")).toBe("conversa");
    expect(bridge.setMode).toHaveBeenLastCalledWith("panel", true);
  });

  it("resting on the pill does not open the panel while a card is on screen", async () => {
    render(<App deps={withNotices({})} />);
    await settle();
    await reply();
    await userEvent.hover(screen.getByRole("button", { name: "Wisp" }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
    expect(bridge.setMode).not.toHaveBeenCalledWith("panel", false);
  });

  it("shows nothing when that kind is off", async () => {
    render(<App deps={withNotices({ reply: false })} />);
    await settle();
    await reply();
    expect(card()).toBeNull();
  });

  it("shows nothing while do-not-disturb is on", async () => {
    render(<App deps={withNotices({ doNotDisturb: true })} />);
    await settle();
    await reply();
    expect(card()).toBeNull();
  });

  it("floats over the open panel", async () => {
    localStorage.setItem("wisp.tab", "agenda");
    render(<App deps={withNotices({})} />);
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "Wisp" }));
    await reply();
    expect(card()).not.toBeNull();
  });
});

describe("meeting notices", () => {
  it("offers Entrar for a meeting about to start and opens its link", async () => {
    const start = new Date(Date.now() + 60_000).toISOString();
    const { impl } = fakeFetch({
      "GET /conversations": () => ({ items: [] }),
      "GET /api/settings/state": () => ({ notices: defaults, setup_finished: true }),
      "GET /api/agenda/status": () => ({ connected: true }),
      "GET /api/agenda/events": () => ({
        items: [{ id: "e1", title: "Alinhamento com a Ada", start, end: new Date(Date.now() + 1_860_000).toISOString(), all_day: false, declined: false, cancelled: false, attendees: [], meeting: { provider: "Meet", url: "https://example.com/meet/x" } }],
      }),
    });
    render(<App deps={{ fetchImpl: impl, createSource: (u: string) => new FakeEventSource(u) as unknown as EventSource }} />);
    await settle();
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    expect(within(card()!).getByText("Alinhamento com a Ada")).toBeInTheDocument();
    expect(within(card()!).getByText("Começa em 1 min")).toBeInTheDocument();
    await act(async () => screen.getByRole("button", { name: "Entrar" }).click());
    expect(bridge.openTarget).toHaveBeenCalledWith("https://example.com/meet/x");
    expect(card()).toBeNull();
  });
});
