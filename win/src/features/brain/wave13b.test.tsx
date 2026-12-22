import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { createFeatureBus } from "../../api/featureEvents";
import { ShellContext } from "../../shell/context";
import type { BrainApi } from "./api";
import { CLOSE_WAIT_MS, DrawingFrame, drawingBusy, settleDrawing } from "./DrawingFrame";
import { Home, scanningCaption } from "./Home";
import { fileUrlPath, outsideLink, refusedLinkMessage } from "./markdown";

const info = { port: 4242, token: "tok" };
const origin = "http://127.0.0.1:4242";
const PATH = "desenhos/mapa.excalidraw.md";

describe("links that leave the brain (policy)", () => {
  it("turns a local file: URL into a plain drive path and refuses everything it cannot reveal safely", () => {
    expect(fileUrlPath("file:///C:/dados/a%20b.txt")).toBe("C:\\dados\\a b.txt");
    expect(fileUrlPath("file://localhost/D:/x.pdf")).toBe("D:\\x.pdf");
    expect(fileUrlPath("file://server/share/x.txt")).toBeNull();
    expect(fileUrlPath("file:///etc/hosts")).toBeNull();
    expect(fileUrlPath("file:///C:/%zz")).toBeNull();
    expect(fileUrlPath("file:///C:/a/..%2f..%2fx")).toBeNull();
    expect(fileUrlPath("file:///C:/a/../x")).toBe("C:\\x"); // the URL parser already folds a literal ..
    expect(fileUrlPath("file:///C:/a%00b")).toBeNull();
    expect(fileUrlPath("file:///C:/a.txt:stream")).toBeNull();
    expect(fileUrlPath("file:///C:/%5C%5Csrv/x")).toBeNull();
    expect(fileUrlPath("file:///C:/a#b.txt")).toBeNull();
    expect(fileUrlPath("file:///C:/a.txt?x=1")).toBeNull();
    expect(fileUrlPath("file:///C:/PROGRA~1/x")).toBeNull();
  });

  it("reveals file:, refuses the rest with the scheme named", () => {
    expect(outsideLink("file:///C:/a.txt")).toEqual({ kind: "reveal", path: "C:\\a.txt" });
    expect(outsideLink("file:///etc/hosts")).toEqual({ kind: "refuse", scheme: "file" });
    expect(outsideLink("SSH://host")).toEqual({ kind: "refuse", scheme: "ssh" });
    expect(outsideLink("javascript:alert(1)")).toEqual({ kind: "refuse", scheme: "javascript" });
    expect(outsideLink("pasta/x.txt")).toEqual({ kind: "refuse", scheme: "" });
    expect(refusedLinkMessage("ssh")).toBe("Não abro links ssh: por segurança.");
    expect(refusedLinkMessage("")).toBe("Não abro links sem esquema: por segurança.");
  });
});

describe("graph loading caption", () => {
  it("counts the notes once it knows them", () => {
    expect(scanningCaption(0)).toBe("Lendo notas…");
    expect(scanningCaption(1234)).toBe("Lendo notas… 1234");
  });

  it("shows the caption under the skeleton while the graph is read", () => {
    const api = { graph: () => new Promise(() => undefined) } as unknown as BrainApi;
    render(<Home api={api} graph query="" version="1" onOpen={vi.fn()} noteCount={42} />);
    expect(screen.getByText("Lendo notas… 42")).toBeInTheDocument();
  });
});

describe("closing a drawing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  type Fake = { saveDrawing: ReturnType<typeof vi.fn>; recover: ReturnType<typeof vi.fn> };

  function mount(over: Partial<Fake> = {}) {
    const api = {
      drawing: vi.fn(async () => ({ kind: "excalidraw", hash: "h1", scene: "{}", files: {}, read_only: null })),
      saveDrawing: vi.fn(async (_p: string, _scene: string, _hash: string) => ({ hash: "h2" })),
      recover: vi.fn(async () => ({ saved: "x" })),
      ...over,
    };
    const bus = createFeatureBus();
    const view = render(
      <ShellContext.Provider value={{ info, bus, fetchImpl: fetch, session: { send: vi.fn() } as never, draft: "", setDraft: () => {}, focusComposer: false, navigate: vi.fn() }}>
        <DrawingFrame api={api as unknown as BrainApi} info={info} path={PATH} editing onOpenNote={vi.fn()} onReadOnly={vi.fn()} />
      </ShellContext.Provider>,
    );
    const frame = screen.getByTitle(`Desenho ${PATH}`) as HTMLIFrameElement;
    const sent = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => undefined);
    const fromPage = (message: Record<string, unknown>) =>
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data: { wisp: JSON.stringify(message) }, origin, source: frame.contentWindow }));
      });
    const types = () => sent.mock.calls.map(([m]) => JSON.parse((m as { wisp: string }).wisp).type as string);
    return { api, view, fromPage, types };
  }

  it("is not busy until the page reports an edit", async () => {
    const { fromPage, api } = mount();
    fromPage({ type: "ready" });
    await act(async () => undefined);
    expect(api.drawing).toHaveBeenCalled();
    expect(drawingBusy(PATH)).toBe(false);
    expect(await settleDrawing(PATH)).toBeNull();
    fromPage({ type: "dirty" });
    expect(drawingBusy(PATH)).toBe(true);
  });

  it("asks the page for a last save and waits for it to land before closing", async () => {
    const { fromPage, api, types } = mount();
    fromPage({ type: "ready" });
    await act(async () => undefined);
    fromPage({ type: "dirty" });
    let done = false;
    const settled = settleDrawing(PATH).then((warning) => {
      done = true;
      return warning;
    });
    await act(async () => undefined);
    expect(types()).toContain("requestSave");
    expect(done).toBe(false);
    expect(api.saveDrawing).not.toHaveBeenCalled();
    fromPage({ type: "save", scene: '{"elements":[1]}' });
    expect(await settled).toBeNull();
    expect(api.saveDrawing).toHaveBeenCalledWith(PATH, '{"elements":[1]}', "h1", false);
    expect(drawingBusy(PATH)).toBe(false);
  });

  it("warns when the page never answers, after the wait the Mac uses", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const { fromPage, api } = mount();
    fromPage({ type: "ready" });
    await act(async () => undefined);
    fromPage({ type: "dirty" });
    const settled = settleDrawing(PATH);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLOSE_WAIT_MS + 100);
    });
    expect(await settled).toBe("Não consegui salvar as últimas edições de mapa.excalidraw.md: a página não respondeu a tempo.");
    expect(api.saveDrawing).not.toHaveBeenCalled();
  });

  it("keeps a recovery copy and says so when the file changed on disk meanwhile", async () => {
    const { fromPage, api } = mount({
      saveDrawing: vi.fn(async () => {
        throw new ApiError(409, "conflict");
      }),
    });
    fromPage({ type: "ready" });
    await act(async () => undefined);
    fromPage({ type: "changed", scene: '{"elements":[2]}' });
    const warning = await settleDrawing(PATH);
    expect(warning).toBe("mapa.excalidraw.md mudou fora do Wisp. Suas edições foram guardadas em brain-recuperado.");
    expect(api.recover).toHaveBeenCalledWith(PATH, '{"elements":[2]}');
  });

  it("says nothing is held once the drawing is unmounted", () => {
    const { view } = mount();
    view.unmount();
    expect(drawingBusy(PATH)).toBe(false);
  });
});
