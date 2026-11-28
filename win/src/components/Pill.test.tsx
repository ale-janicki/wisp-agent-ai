import { fireEvent, render, screen } from "@testing-library/react";
import { Pill } from "./Pill";

const bridge = vi.hoisted(() => ({
  movePill: vi.fn(async () => {}),
  dropPill: vi.fn(async () => {}),
}));
vi.mock("../shell/bridge", () => bridge);

const setup = () => {
  const onClick = vi.fn();
  const onDragStart = vi.fn();
  const view = render(<Pill label="Wisp" tone="idle" onMouseEnter={() => {}} onMouseLeave={() => {}} onDragStart={onDragStart} onClick={onClick} />);
  return { pill: screen.getByRole("button", { name: "Wisp" }), onClick, onDragStart, view };
};

const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp", el: Element, screenX: number, clientX = 40) =>
  fireEvent[type](el, { button: 0, buttons: type === "pointerUp" ? 0 : 1, screenX, clientX, pointerId: 1 });

let frames: FrameRequestCallback[] = [];
const paint = () => {
  const due = frames;
  frames = [];
  due.forEach((cb) => cb(0));
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.splice(id - 1, 1);
  });
  Object.values(bridge).forEach((fn) => fn.mockClear());
});
afterEach(() => vi.unstubAllGlobals());

describe("pill drag versus click", () => {
  it("a press with a small move is still a click and moves nothing", () => {
    const { pill, onClick } = setup();
    pointer("pointerDown", pill, 500);
    pointer("pointerMove", pill, 504);
    pointer("pointerUp", pill, 504);
    fireEvent.click(pill);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(bridge.movePill).not.toHaveBeenCalled();
    expect(bridge.dropPill).not.toHaveBeenCalled();
  });

  it("a move beyond 4px drags: cancels the hover timers, moves, drops and swallows the click", () => {
    const { pill, onClick, onDragStart } = setup();
    pointer("pointerDown", pill, 500, 40);
    pointer("pointerMove", pill, 520, 40);
    expect(onDragStart).toHaveBeenCalledTimes(1);
    paint();
    expect(bridge.movePill).toHaveBeenLastCalledWith(40);
    pointer("pointerMove", pill, 600, 40);
    pointer("pointerMove", pill, 700, 40);
    expect(bridge.movePill).toHaveBeenCalledTimes(1);
    paint();
    expect(bridge.movePill).toHaveBeenCalledTimes(2);
    expect(bridge.movePill).toHaveBeenLastCalledWith(40);
    pointer("pointerUp", pill, 700);
    fireEvent.click(pill);
    expect(bridge.dropPill).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("the next press after a drag clicks normally", () => {
    const { pill, onClick } = setup();
    pointer("pointerDown", pill, 500);
    pointer("pointerMove", pill, 600);
    pointer("pointerUp", pill, 600);
    fireEvent.click(pill);
    pointer("pointerDown", pill, 600);
    pointer("pointerUp", pill, 600);
    fireEvent.click(pill);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("pressing clears the hover timers straight away", () => {
    const { pill, onDragStart } = setup();
    pointer("pointerDown", pill, 500);
    expect(onDragStart).toHaveBeenCalledTimes(1);
  });

  it("losing the pointer capture ends the drag and later moves do nothing", () => {
    const { pill } = setup();
    pointer("pointerDown", pill, 500);
    pointer("pointerMove", pill, 600);
    paint();
    expect(bridge.movePill).toHaveBeenCalledTimes(1);
    fireEvent.lostPointerCapture(pill, { pointerId: 1 });
    expect(bridge.dropPill).toHaveBeenCalledTimes(1);
    pointer("pointerMove", pill, 700);
    paint();
    expect(bridge.movePill).toHaveBeenCalledTimes(1);
  });

  it("a move with no button held ends the drag", () => {
    const { pill } = setup();
    pointer("pointerDown", pill, 500);
    pointer("pointerMove", pill, 600);
    fireEvent.pointerMove(pill, { buttons: 0, screenX: 650, clientX: 40, pointerId: 1 });
    expect(bridge.dropPill).toHaveBeenCalledTimes(1);
    paint();
    expect(bridge.movePill).toHaveBeenCalledTimes(1);
  });

  it("unmounting mid-drag cancels the pending frame and saves the position", () => {
    const { pill, view } = setup();
    pointer("pointerDown", pill, 500);
    pointer("pointerMove", pill, 600);
    view.unmount();
    paint();
    expect(bridge.movePill).not.toHaveBeenCalled();
    expect(bridge.dropPill).toHaveBeenCalledTimes(1);
  });

  it("unmounting after a plain press saves nothing", () => {
    const { pill, view } = setup();
    pointer("pointerDown", pill, 500);
    view.unmount();
    expect(bridge.dropPill).not.toHaveBeenCalled();
  });
});
