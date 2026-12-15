import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";

const bridge = vi.hoisted(() => ({
  setMode: vi.fn(async () => {}),
  quit: vi.fn(async () => {}),
  retrySidecar: vi.fn(async () => true),
  toggleFullscreen: vi.fn(async () => {}),
  initialMode: vi.fn(async () => "pill" as const),
  openTarget: vi.fn(async () => {}),
  readSidecar: vi.fn(async () => ({ status: "failed" as const, message: "Sem internet — conecte e tente de novo" })),
  listenShell: vi.fn(async () => () => {}),
}));
vi.mock("./shell/bridge", () => bridge);

describe("Preparando o Wisp: falha e Tentar de novo", () => {
  it("a failed first start names the cause and offers Tentar de novo instead of quitting", async () => {
    render(<App />);
    const pill = await screen.findByRole("button", { name: /Sem internet — conecte e tente de novo · Tentar de novo/ });
    await userEvent.click(pill);
    expect(bridge.retrySidecar).toHaveBeenCalledTimes(1);
    expect(bridge.quit).not.toHaveBeenCalled();
    await act(async () => {});
  });
});
