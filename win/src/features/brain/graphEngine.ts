import { initLayout, step, type Forces, type LNode } from "./layout";

/** A full layout is this many steps; a reheat is a fraction of it. */
export const FULL_RUN = 300;
const FLOOR = 0.02;

export type SimInit = {
  ids: string[];
  degrees: number[];
  seeds: Record<string, { x: number; y: number }>;
  links: [number, number][];
  forces: Forces;
  /** Steps left to run at the start (a restored layout only settles a little). */
  ticks: number;
};

export type SimMessage =
  | { type: "init"; init: SimInit }
  | { type: "forces"; forces: Forces; reheat: number }
  | { type: "reheat"; fraction: number }
  | { type: "scatter" }
  | { type: "pin"; index: number; x: number; y: number }
  | { type: "unpin"; index: number }
  | { type: "stop" };

export type SimFrame = { positions: Float32Array; running: boolean };

/** The layout loop itself, with no thread or timer in it: the worker and the main-thread fallback both drive it. */
export class GraphEngine {
  nodes: LNode[];
  private left: number;
  private forces: Forces;
  private readonly init: SimInit;

  constructor(init: SimInit) {
    this.init = init;
    this.forces = init.forces;
    this.left = init.ticks;
    this.nodes = initLayout(init.ids, Object.fromEntries(init.ids.map((id, i) => [id, init.degrees[i] ?? 0])), init.seeds);
  }

  get running(): boolean {
    return this.left > 0;
  }

  apply(message: SimMessage): void {
    switch (message.type) {
      case "forces":
        this.forces = message.forces;
        this.reheat(message.reheat);
        break;
      case "reheat":
        this.reheat(message.fraction);
        break;
      case "scatter":
        this.nodes = initLayout(this.init.ids, Object.fromEntries(this.init.ids.map((id, i) => [id, this.init.degrees[i] ?? 0])), {});
        this.nodes.forEach((n, i) => {
          n.x *= 1.8 + (i % 3) * 0.2;
          n.y *= 1.8 + (i % 3) * 0.2;
        });
        this.reheat(1);
        break;
      case "pin": {
        const node = this.nodes[message.index];
        if (!node) break;
        node.fixed = true;
        node.x = message.x;
        node.y = message.y;
        this.reheat(0.3);
        break;
      }
      case "unpin": {
        const node = this.nodes[message.index];
        if (node) node.fixed = false;
        this.reheat(0.3);
        break;
      }
      default:
        break;
    }
  }

  private reheat(fraction: number): void {
    this.left = Math.max(this.left, Math.round(FULL_RUN * Math.min(1, Math.max(0, fraction))));
  }

  /** Runs up to `count` steps; the cooling is linear over a full run, as the layout always had. */
  advance(count: number): void {
    for (let i = 0; i < count && this.left > 0; i++, this.left--) step(this.nodes, this.init.links, Math.max(FLOOR, this.left / FULL_RUN), this.forces);
  }

  snapshot(): Float32Array {
    const out = new Float32Array(this.nodes.length * 2);
    this.nodes.forEach((n, i) => {
      out[2 * i] = n.x;
      out[2 * i + 1] = n.y;
    });
    return out;
  }
}
