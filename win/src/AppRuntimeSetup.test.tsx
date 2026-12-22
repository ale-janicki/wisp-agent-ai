import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import type { SidecarState } from "./shell/bridge";

type Handlers = { onSidecar: (s: SidecarState) => void };
const bridge = vi.hoisted(() => ({
  setMode: vi.fn(async () => {}),
  quit: vi.fn(async () => {}),
  retrySidecar: vi.fn(async () => true),
  toggleFullscreen: vi.fn(async () => {}),
  initialMode: vi.fn(async () => "pill" as const),
  openTarget: vi.fn(async () => {}),
  readSidecar: vi.fn(async (): Promise<SidecarState> => ({ status: "preparing", step: "instalando o Python e as dependências", fresh: true })),
  handlers: null as null | Handlers,
  listenShell: vi.fn(async (h: Handlers) => {
    bridge.handlers = h;
    return () => {};
  }),
}));
vi.mock("./shell/bridge", () => bridge);

beforeEach(() => vi.clearAllMocks());

describe("Preparando o Wisp inside the setup screen", () => {
  it("the first start opens the setup screen by itself and shows the step", async () => {
    render(<App />);
    expect(await screen.findByRole("status")).toHaveTextContent("Preparando o Wisp… instalando o Python e as dependências");
    expect(screen.getByRole("heading", { name: "Configurar o Wisp" })).toBeInTheDocument();
    expect(bridge.setMode).toHaveBeenCalledWith("panel", true);
  });

  it("a failure without internet is said in the screen with Tentar de novo, which restarts the preparation", async () => {
    render(<App />);
    await screen.findByRole("status");
    await act(async () => bridge.handlers!.onSidecar({ status: "failed", message: "Sem internet — conecte e tente de novo", fresh: true }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sem internet — conecte e tente de novo");
    await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(bridge.retrySidecar).toHaveBeenCalledTimes(1);
  });

  it("later starts that are only waiting stay a pill; clicking it shows the screen", async () => {
    bridge.readSidecar.mockResolvedValueOnce({ status: "preparing" });
    render(<App />);
    const pill = await screen.findByRole("button", { name: "Preparando o Wisp…" });
    expect(bridge.setMode).not.toHaveBeenCalledWith("panel", true);
    await userEvent.click(pill);
    expect(await screen.findByTestId("runtime-setup")).toBeInTheDocument();
  });
});
