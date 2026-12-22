import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PillWindow } from "./PillWindow";

const bridge = vi.hoisted(() => ({
  focusWindow: vi.fn(async () => {}),
  recordingActive: vi.fn(async () => true),
  movePill: vi.fn(async () => {}),
  dropPill: vi.fn(async () => {}),
  change: null as null | ((active: boolean) => void),
  listenRecording: vi.fn(async (cb: (active: boolean) => void) => {
    bridge.change = cb;
    return () => {};
  }),
}));
vi.mock("./shell/bridge", () => bridge);

beforeEach(() => vi.clearAllMocks());

describe("the separate pill of window mode", () => {
  it("shows the recording dot, follows it off, and a click brings the window forward", async () => {
    render(<PillWindow />);
    expect(await screen.findByRole("img", { name: "Gravando" })).toBeInTheDocument();
    await act(async () => bridge.change!(false));
    expect(screen.queryByRole("img", { name: "Gravando" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Wisp" }));
    expect(bridge.focusWindow).toHaveBeenCalledTimes(1);
  });

  it("is not draggable: a press and move never moves the regular window", async () => {
    render(<PillWindow />);
    const pill = await screen.findByRole("button", { name: "Wisp" });
    fireEvent.pointerDown(pill, { button: 0, clientX: 10, screenX: 10, buttons: 1 });
    fireEvent.pointerMove(pill, { clientX: 80, screenX: 80, buttons: 1 });
    fireEvent.pointerUp(pill, { button: 0, screenX: 80 });
    await act(async () => {});
    expect(bridge.movePill).not.toHaveBeenCalled();
    expect(bridge.dropPill).not.toHaveBeenCalled();
  });
});
