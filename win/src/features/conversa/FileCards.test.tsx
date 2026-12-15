import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FileInfo } from "../../api/types";
import { FileCards } from "./FileCards";

const bridge = vi.hoisted(() => ({
  openTarget: vi.fn(async () => {}),
  revealPath: vi.fn(async () => {}),
}));
vi.mock("../../shell/bridge", () => bridge);

const infos: Record<string, FileInfo> = {
  "C:/docs/nota.txt": { exists: true, name: "nota.txt", size: 1500, image: false },
  "C:/docs/foto.png": { exists: true, name: "foto.png", size: 2048, image: true },
  "C:/docs/sumiu.txt": { exists: false, name: "sumiu.txt", size: null, image: false },
};

function mount(text: string) {
  const loadInfo = vi.fn(async (path: string) => infos[path] ?? { exists: false, name: path, size: null, image: false });
  const loadImage = vi.fn(async () => "blob:thumb");
  render(<FileCards text={text} loadImage={loadImage} loadInfo={loadInfo} />);
  return { loadInfo, loadImage };
}

beforeEach(() => Object.values(bridge).forEach((fn) => fn.mockClear()));

describe("file cards", () => {
  it("shows a card with the name and size of a file the reply links, asking the sidecar in reply scope", async () => {
    const { loadInfo } = mount("pronto: [nota](file:///C:/docs/nota.txt)");
    expect(await screen.findByText("nota.txt")).toBeInTheDocument();
    expect(screen.getByText("1,5 KB")).toBeInTheDocument();
    expect(loadInfo).toHaveBeenCalledWith("C:/docs/nota.txt", true);
  });

  it("shows no card for a file that is not there", async () => {
    const { loadInfo } = mount("file:///C:/docs/sumiu.txt");
    await vi.waitFor(() => expect(loadInfo).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /Abrir/ })).not.toBeInTheDocument();
  });

  it("draws a thumbnail for an image", async () => {
    const { loadImage } = mount("file:///C:/docs/foto.png");
    await screen.findByText("foto.png");
    expect(loadImage).toHaveBeenCalledWith("C:/docs/foto.png");
    await vi.waitFor(() => expect(document.querySelector("img")?.getAttribute("src")).toBe("blob:thumb"));
  });

  it("opens the file on click or Enter and reveals it from the menu", async () => {
    mount("file:///C:/docs/nota.txt");
    const card = await screen.findByRole("button", { name: /nota\.txt/ });
    await userEvent.click(card);
    expect(bridge.openTarget).toHaveBeenCalledWith("C:/docs/nota.txt");
    card.focus();
    await userEvent.keyboard("{Enter}");
    expect(bridge.openTarget).toHaveBeenCalledTimes(2);
    await userEvent.pointer({ target: card, keys: "[MouseRight]" });
    await userEvent.click(screen.getByRole("menuitem", { name: "Mostrar no Explorer" }));
    expect(bridge.revealPath).toHaveBeenCalledWith("C:/docs/nota.txt");
  });

  it("renders nothing when the text links no file", () => {
    const { loadInfo } = mount("sem arquivos aqui");
    expect(loadInfo).not.toHaveBeenCalled();
    expect(document.querySelector("[class*=cards]")).toBeNull();
  });
});
