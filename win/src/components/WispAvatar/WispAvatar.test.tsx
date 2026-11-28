import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WispAvatar } from "./WispAvatar";

describe("WispAvatar", () => {
  it("renders the figure with two eyes", () => {
    const { container } = render(<WispAvatar size={36} />);
    expect(container.querySelector("svg")).not.toBeNull();
    expect(container.querySelectorAll("svg g ellipse")).toHaveLength(2);
    expect(container.querySelector("img")).toBeNull();
  });

  it("renders the image instead of the figure when an image url is given", () => {
    const { container } = render(<WispAvatar size={36} imageUrl="http://x/a.png" />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("http://x/a.png");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("adds the busy class while busy", () => {
    const idle = render(<WispAvatar size={36} />);
    expect(idle.container.firstElementChild?.className).not.toMatch(/busy/);
    const busy = render(<WispAvatar size={36} busy />);
    expect(busy.container.firstElementChild?.className).toMatch(/busy/);
  });

  it("has the animation class only when it animates", () => {
    const on = render(<WispAvatar size={36} />);
    expect(on.container.firstElementChild?.className).toMatch(/animated/);
    const off = render(<WispAvatar size={36} animates={false} />);
    expect(off.container.firstElementChild?.className).not.toMatch(/animated/);
  });

  it("gives each instance its own gradient id", () => {
    const { container } = render(
      <>
        <WispAvatar size={24} />
        <WispAvatar size={24} />
      </>,
    );
    const ids = [...container.querySelectorAll("linearGradient")].map((n) => n.id);
    expect(new Set(ids).size).toBe(2);
  });
});
