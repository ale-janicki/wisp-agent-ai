import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { createFeatureBus } from "../../api/featureEvents";
import { ShellContext } from "../../shell/context";
import { flushForQuit } from "../../shell/quitFlush";
import type { BrainApi } from "./api";
import { addNode, connect, moveNode, removeNode, resizeNode, updateNode } from "./canvasOps";
import { keepCopy, retryStranded, strandedPaths } from "./recovery";
import type { CanvasData } from "./types";
import { useCanvasDoc } from "./useCanvasDoc";

const bridge = vi.hoisted(() => ({ keepUnsaved: vi.fn(), logLine: vi.fn() }));
vi.mock("../../shell/bridge", async (original) => ({ ...(await original<typeof import("../../shell/bridge")>()), ...bridge }));

const info = { port: 1, token: "t" };
const wrapper = ({ children }: { children: ReactNode }) => (
  <ShellContext.Provider value={{ info, bus: createFeatureBus(), session: {} as never, draft: "", setDraft: () => {}, focusComposer: false, navigate: () => {} }}>
    {children}
  </ShellContext.Provider>
);

beforeEach(() => {
  bridge.keepUnsaved.mockReset();
  bridge.logLine.mockReset();
  bridge.logLine.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("canvas operations keep what they do not know", () => {
  it("survives every operation: unknown root, node and edge fields", () => {
    const start = {
      version: 2,
      metadata: { a: 1 },
      nodes: [
        { id: "a", type: "text", x: 0, y: 0, width: 100, height: 50, text: "a", styleAttributes: { x: 1 } },
        { id: "b", type: "text", x: 300, y: 0, width: 100, height: 50, text: "b" },
      ],
      edges: [],
    } as unknown as CanvasData;
    const linked = connect(start, "a", "b") as CanvasData & Record<string, unknown>;
    const edge = linked.edges[0]!;
    const results = [
      addNode(start, { id: "c", type: "text", x: 0, y: 0, width: 1, height: 1 }),
      moveNode(start, "a", 5, 5),
      resizeNode(start, "a", 200, 200),
      updateNode(start, "a", { text: "novo" }),
      linked,
      removeNode(linked, "b"),
      removeNode(start, "b"),
    ] as (CanvasData & Record<string, unknown>)[];
    for (const out of results) {
      expect(out.version).toBe(2);
      expect(out.metadata).toEqual({ a: 1 });
      expect((out.nodes.find((n) => n.id === "a") as unknown as Record<string, unknown>).styleAttributes).toEqual({ x: 1 });
    }
    const patched = { ...linked, edges: [{ ...edge, color: "3", fromEnd: "arrow" }] } as CanvasData;
    expect(removeNode(patched, "zzz").edges[0]).toMatchObject({ color: "3", fromEnd: "arrow" });
    expect(moveNode(patched, "a", 1, 1).edges[0]).toMatchObject({ color: "3", fromEnd: "arrow" });
  });
});

describe("keepCopy", () => {
  const api = (recover: () => Promise<unknown>) => ({ recover }) as unknown as BrainApi;

  it("uses brain-recuperado first, then the local recovered folder, and only then reports the edit as lost", async () => {
    expect(await keepCopy(api(() => Promise.resolve({ saved: "x" })), "a.md", "texto")).toBe("recovered");
    expect(bridge.keepUnsaved).not.toHaveBeenCalled();

    bridge.keepUnsaved.mockResolvedValueOnce("C:/x/recovered/1-a.md");
    expect(await keepCopy(api(() => Promise.reject(new Error("sidecar fora"))), "a.md", "texto")).toBe("stashed");
    expect(bridge.keepUnsaved).toHaveBeenCalledWith("a.md", "texto");
    expect(bridge.logLine).toHaveBeenCalledWith(expect.stringContaining("sidecar fora"));

    bridge.keepUnsaved.mockRejectedValue(new Error("disco cheio"));
    expect(await keepCopy(api(() => Promise.reject(new Error("sidecar fora"))), "b/n.md", "perdido")).toBe("lost");
    expect(strandedPaths()).toEqual(["b/n.md"]);
    expect(bridge.logLine).toHaveBeenCalledWith(expect.stringContaining("NOT SAVED"));

    bridge.keepUnsaved.mockResolvedValue("C:/x/recovered/2-n.md");
    expect(await retryStranded(api(() => Promise.reject(new Error("ainda fora"))))).toEqual([]);
  });
});

describe("useCanvasDoc saves", () => {
  const canvas: CanvasData = { nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 10, height: 10, text: "1" }], edges: [] };
  const deferred = () => {
    let resolve!: (v: { hash: string }) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<{ hash: string }>((res, rej) => ((resolve = res), (reject = rej)));
    return { promise, resolve, reject };
  };

  it("runs saves one after another with the fresh hash, with no false conflict and no recovery copy", async () => {
    const first = deferred();
    const seen: string[] = [];
    const saveCanvas = vi.fn((_p: string, _c: unknown, hash: string) => {
      seen.push(hash);
      return seen.length === 1 ? first.promise : Promise.resolve({ hash: "h2" });
    });
    const recover = vi.fn();
    const api = { drawing: () => Promise.resolve({ kind: "canvas", canvas, hash: "h0", read_only: null }), saveCanvas, recover } as unknown as BrainApi;
    const { result } = renderHook(() => useCanvasDoc(api, "c.canvas"), { wrapper });
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    act(() => result.current.change({ ...canvas, nodes: [{ ...canvas.nodes[0]!, text: "2" }] }));
    const quit1 = flushForQuit();
    await waitFor(() => expect(saveCanvas).toHaveBeenCalledTimes(1));
    act(() => result.current.change({ ...canvas, nodes: [{ ...canvas.nodes[0]!, text: "3" }] }));
    const quit2 = flushForQuit();
    await act(async () => {
      await Promise.resolve();
    });
    expect(saveCanvas).toHaveBeenCalledTimes(1);
    first.resolve({ hash: "h1" });
    await Promise.all([quit1, quit2]);
    expect(seen).toEqual(["h0", "h1"]);
    expect(recover).not.toHaveBeenCalled();
    expect(result.current.external).toBe(false);
  });

  it("keeps one recovery copy when the disk refuses the write on quit, and reports the failure when not even that works", async () => {
    const recover = vi.fn().mockResolvedValue({ saved: "x" });
    const api = {
      drawing: () => Promise.resolve({ kind: "canvas", canvas, hash: "h0", read_only: null }),
      saveCanvas: vi.fn().mockRejectedValue(new ApiError(409, "mudou")),
      recover,
    } as unknown as BrainApi;
    const { result, unmount } = renderHook(() => useCanvasDoc(api, "c.canvas"), { wrapper });
    await waitFor(() => expect(result.current.canvas).not.toBeNull());
    act(() => result.current.change({ ...canvas, nodes: [] }));
    await flushForQuit();
    expect(recover).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.external).toBe(true));

    recover.mockRejectedValue(new Error("sidecar fora"));
    bridge.keepUnsaved.mockResolvedValue(null);
    await flushForQuit();
    expect(bridge.logLine).toHaveBeenCalledWith(expect.stringContaining("quit flush failed"));
    unmount();
  });
});
