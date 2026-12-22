import { describe, expect, it } from "vitest";
import { FULL_RUN, GraphEngine, type SimInit } from "./graphEngine";
import { CONTROL_RANGES, DEFAULT_CONTROLS, loadControls, neighborhood, nextGlide, labelZoom } from "./graphLayout";
import { DEFAULT_FORCES } from "./layout";
import type { GraphData } from "./types";

const init = (over: Partial<SimInit> = {}): SimInit => ({
  ids: ["a", "b", "c"],
  degrees: [1, 2, 1],
  seeds: {},
  links: [
    [0, 1],
    [1, 2],
  ],
  forces: DEFAULT_FORCES,
  ticks: FULL_RUN,
  ...over,
});

describe("graph engine (the loop that runs in the worker)", () => {
  it("keeps a vault with big hubs on screen instead of flying apart into NaN", () => {
    // The shape of a real vault: a few index notes linked to hundreds of notes each, plus a mesh among the rest.
    const count = 3000;
    const ids = Array.from({ length: count }, (_, i) => `n${i}`);
    const links: [number, number][] = [];
    for (let hub = 0; hub < 5; hub++) for (let i = 5; i < count; i += 1 + hub) links.push([hub, i]);
    for (let i = 5; i < count - 7; i += 3) links.push([i, i + 7]);
    const degrees = new Array<number>(count).fill(0);
    for (const [a, b] of links) degrees[a]!++, degrees[b]!++;
    const engine = new GraphEngine({ ids, degrees, seeds: {}, links, forces: DEFAULT_FORCES, ticks: FULL_RUN });
    for (let i = 0; i < 100 && engine.running; i++) engine.advance(4);
    const positions = engine.snapshot();
    expect(positions.every(Number.isFinite)).toBe(true);
    expect(Math.max(...positions.map(Math.abs))).toBeLessThan(5000);
  });

  it("runs a full layout, settles, and a reheat runs a fraction of it again", () => {
    const engine = new GraphEngine(init());
    expect(engine.running).toBe(true);
    engine.advance(FULL_RUN + 10);
    expect(engine.running).toBe(false);
    const before = engine.snapshot();
    engine.apply({ type: "reheat", fraction: 0.1 });
    expect(engine.running).toBe(true);
    engine.advance(5);
    expect(Array.from(engine.snapshot())).not.toEqual(Array.from(before));
    expect(engine.snapshot()).toHaveLength(6);
  });

  it("keeps a pinned node where the pointer put it while the rest moves", () => {
    const engine = new GraphEngine(init({ ticks: 0 }));
    engine.apply({ type: "pin", index: 1, x: 500, y: -200 });
    engine.advance(50);
    const pinned = engine.snapshot();
    expect([pinned[2], pinned[3]]).toEqual([500, -200]);
    engine.apply({ type: "unpin", index: 1 });
    engine.advance(50);
    expect(engine.snapshot()[2]).not.toBe(500);
  });

  it("changes the layout when the repulsion changes", () => {
    const far = new GraphEngine(init({ forces: { ...DEFAULT_FORCES, linkDistance: 150 } }));
    const near = new GraphEngine(init({ forces: { ...DEFAULT_FORCES, linkDistance: 10 } }));
    far.advance(FULL_RUN);
    near.advance(FULL_RUN);
    const span = (e: GraphEngine) => Math.hypot(e.nodes[0]!.x - e.nodes[2]!.x, e.nodes[0]!.y - e.nodes[2]!.y);
    expect(span(far)).toBeGreaterThan(span(near));
  });

  it("scatter re-seeds the nodes and reheats fully", () => {
    const engine = new GraphEngine(init({ ticks: 0 }));
    engine.apply({ type: "scatter" });
    expect(engine.running).toBe(true);
  });
});

describe("graph helpers", () => {
  const data: GraphData = {
    nodes: ["a", "b", "c", "d", "e"].map((id) => ({ id, title: id, degree: 1 })),
    edges: [
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
      ["d", "e"],
    ],
  };

  it("cuts the local graph at two steps from the note", () => {
    const local = neighborhood(data, "a");
    expect(local.nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(local.edges).toEqual([
      ["a", "b"],
      ["b", "c"],
    ]);
    expect(neighborhood(data, "zz")).toBe(data);
  });

  it("clamps saved controls into the ranges and falls back to the defaults", () => {
    const storage = { getItem: () => JSON.stringify({ repel: 99, textFade: -9, nodeSize: "x" }) };
    const loaded = loadControls(storage);
    expect(loaded.repel).toBe(CONTROL_RANGES.repel[1]);
    expect(loaded.textFade).toBe(CONTROL_RANGES.textFade[0]);
    expect(loaded.nodeSize).toBe(DEFAULT_CONTROLS.nodeSize);
    expect(loadControls({ getItem: () => "not json" })).toEqual(DEFAULT_CONTROLS);
  });

  it("lets the pan glide until it stops, and shows text sooner with a higher threshold", () => {
    let v: { x: number; y: number } | null = { x: 20, y: 0 };
    let frames = 0;
    while (v && frames < 500) {
      v = nextGlide(v);
      frames++;
    }
    expect(v).toBeNull();
    expect(frames).toBeGreaterThan(10);
    expect(labelZoom(1)).toBeLessThan(labelZoom(0));
  });
});
