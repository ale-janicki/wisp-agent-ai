import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CanvasView } from "./CanvasView";
import type { CanvasData } from "./types";

const data: CanvasData = {
  nodes: [
    { id: "t", type: "text", x: 0, y: 0, width: 200, height: 100, text: "# Titulo\n\n- um\n- **dois**" },
    { id: "i", type: "file", x: 300, y: 0, width: 200, height: 120, file: "fotos/gato.png" },
    { id: "n", type: "file", x: 600, y: 0, width: 200, height: 120, file: "pessoas/Ana.md", subpath: "#Bio" },
    { id: "l", type: "link", x: 900, y: 0, width: 200, height: 80, url: "https://exemplo.com" },
  ],
  edges: [],
};

describe("canvas cards", () => {
  it("renders Markdown in text cards and an image for image file cards", async () => {
    const loadImage = vi.fn(async () => "data:image/png;base64,AAAA");
    render(<CanvasView data={data} onOpenNote={vi.fn()} loadImage={loadImage} />);
    expect(screen.getByRole("heading", { name: "Titulo" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("dois").tagName).toBe("STRONG");
    await waitFor(() => expect(screen.getByAltText("fotos/gato.png")).toHaveAttribute("src", "data:image/png;base64,AAAA"));
    expect(loadImage).toHaveBeenCalledWith("fotos/gato.png");
  });

  it("shows the kind and name for a note card and the address for a link card, and falls back when the image cannot be read", async () => {
    render(<CanvasView data={data} onOpenNote={vi.fn()} loadImage={async () => null} />);
    expect(screen.getByText("Ana.md")).toBeInTheDocument();
    expect(screen.getByText("#Bio")).toBeInTheDocument();
    expect(screen.getByText("https://exemplo.com")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("gato.png")).toBeInTheDocument());
    expect(screen.queryByAltText("fotos/gato.png")).not.toBeInTheDocument();
  });
});
