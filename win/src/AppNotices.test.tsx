import { act, render, screen } from "@testing-library/react";
import { App } from "./App";
import { FakeEventSource, fakeFetch } from "./test/fakes";

const bridge = vi.hoisted(() => ({
  setMode: vi.fn(async () => {}),
  quit: vi.fn(async () => {}),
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
});
afterEach(() => vi.useRealTimers());

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const reply = () =>
  act(async () => {
    FakeEventSource.last().emit({ conversation_id: "c1", type: "result", usage: {}, text: "pronto, terminei", is_error: false });
    await vi.advanceTimersByTimeAsync(0);
  });

describe("pill notices", () => {
  it("shows a reply in the pill for a few seconds when replies are enabled", async () => {
    render(<App deps={withNotices({})} />);
    await settle();
    await reply();
    expect(screen.getByRole("button", { name: "Wisp · pronto, terminei" })).toBeInTheDocument();
    await act(async () => void (await vi.advanceTimersByTimeAsync(6100)));
    expect(screen.getByRole("button", { name: "Wisp" })).toBeInTheDocument();
  });

  it("shows nothing when that kind is off", async () => {
    render(<App deps={withNotices({ reply: false })} />);
    await settle();
    await reply();
    expect(screen.getByRole("button", { name: "Wisp" })).toBeInTheDocument();
  });

  it("shows nothing while do-not-disturb is on", async () => {
    render(<App deps={withNotices({ doNotDisturb: true })} />);
    await settle();
    await reply();
    expect(screen.getByRole("button", { name: "Wisp" })).toBeInTheDocument();
  });
});
