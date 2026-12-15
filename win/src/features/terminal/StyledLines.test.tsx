import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StyledLines, CHUNK_LINES } from "./StyledLines";
import type { StyledLine } from "./styled";

const lines = (count: number): StyledLine[] => Array.from({ length: count }, (_, i) => ({ text: `line ${i}`, runs: [] }));

class FakeObserver {
  static all: FakeObserver[] = [];
  constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {
    FakeObserver.all.push(this);
  }
  observe() {}
  disconnect() {}
  report(isIntersecting: boolean) {
    this.callback([{ isIntersecting }]);
  }
}

class FakeResize {
  static all: FakeResize[] = [];
  constructor(private callback: (entries: { contentRect: { width: number } }[]) => void) {
    FakeResize.all.push(this);
  }
  observe() {}
  disconnect() {}
  width(value: number) {
    this.callback([{ contentRect: { width: value } }]);
  }
}

afterEach(() => {
  FakeResize.all = [];
  FakeObserver.all = [];
  vi.unstubAllGlobals();
});

describe("StyledLines on a long output", () => {
  it("draws only the chunks the viewport reaches, never the whole 100 000 lines", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const { container } = render(<StyledLines lines={lines(100_000)} />);
    expect(container.querySelectorAll("[data-chunk]")).toHaveLength(100_000 / CHUNK_LINES);
    expect(container.querySelectorAll("[data-line]")).toHaveLength(0);
    act(() => FakeObserver.all[3]!.report(true));
    expect(container.querySelectorAll("[data-line]")).toHaveLength(CHUNK_LINES);
    expect(container.querySelector('[data-chunk="3"]')!.getAttribute("data-drawn")).toBe("true");
    act(() => FakeObserver.all[3]!.report(false));
    expect(container.querySelectorAll("[data-line]")).toHaveLength(0);
  });

  it("the chunk holding the current search match is drawn although it is off screen", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const marks = new Map([[450, [{ start: 0, end: 4, current: true }]]]);
    const { container } = render(<StyledLines lines={lines(5_000)} marks={marks} />);
    expect(container.querySelectorAll("[data-line]")).toHaveLength(CHUNK_LINES);
    expect(container.querySelector('[data-line="450"] [data-mark="current"]')).not.toBeNull();
  });

  it("forgets a measured chunk height when the width changes", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    vi.stubGlobal("ResizeObserver", FakeResize);
    const { container } = render(<StyledLines lines={lines(5_000)} />);
    const chunk = container.querySelector<HTMLElement>('[data-chunk="2"]')!;
    Object.defineProperty(chunk, "offsetHeight", { value: 777, configurable: true });
    const index = 2;
    act(() => FakeObserver.all[index]!.report(true));
    act(() => FakeObserver.all[index]!.report(false));
    expect(chunk.style.height).toBe("777px");
    act(() => FakeResize.all[index]!.width(600));
    act(() => FakeResize.all[index]!.width(400));
    expect(chunk.style.height).toBe(`${CHUNK_LINES * 12 * 1.4}px`);
  });

  it("a short output is drawn whole", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const { container } = render(<StyledLines lines={lines(300)} />);
    expect(container.querySelectorAll("[data-line]")).toHaveLength(300);
  });
});
