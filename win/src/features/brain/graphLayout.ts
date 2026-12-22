import { DEFAULT_FORCES, type Forces, type LNode } from "./layout";
import type { GraphData } from "./types";

const KEY = "wisp.brain.graph.layout";
const MAX_SAVED = 6000;
/** The Mac's Theme.Graph: the folder palette is fixed across themes, the rest of the graph follows the theme variables. */
const PALETTE = ["#A3D65C", "#4FD1C5", "#60A5FA", "#F5B83D", "#C084FC", "#F472B6", "#FB923C", "#94A3B8"];
export const GRAPH_OTHER = "#6B6C72";
export const GRAPH_GHOST = "#45464B";

/** The current value of a theme variable (the canvas cannot use `var()`), read at draw time so a theme change shows on the next frame. */
export function themeColor(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

export type SavedLayout = { nodes: Record<string, { x: number; y: number }>; view?: { x: number; y: number; k: number } };

/** The folder a note is colored by: its first path segment ("" for the vault root). */
export const graphFolder = (id: string): string => (id.includes("/") ? id.slice(0, id.indexOf("/")) : "");

export function graphColor(folder: string): string {
  if (!folder) return GRAPH_OTHER;
  let hash = 0;
  for (const ch of folder) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length]!;
}

/** `#RRGGBB` at an opacity; anything else is returned as is. */
export function withAlpha(color: string, opacity: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return color;
  const n = parseInt(m[1]!, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity})`;
}

/** Positions survive leaving the tab: the graph resumes where it was instead of laying out from scratch. */
export function loadLayout(storage: Pick<Storage, "getItem"> = localStorage): SavedLayout | null {
  try {
    const raw = JSON.parse(storage.getItem(KEY) ?? "null") as { nodes?: Record<string, [number, number]>; view?: SavedLayout["view"] } | null;
    if (!raw?.nodes) return null;
    return {
      nodes: Object.fromEntries(Object.entries(raw.nodes).map(([id, [x, y]]) => [id, { x, y }])),
      view: raw.view,
    };
  } catch {
    return null;
  }
}

export function saveLayout(nodes: LNode[], view: { x: number; y: number; k: number }, storage: Pick<Storage, "setItem"> = localStorage): void {
  if (nodes.length === 0 || nodes.length > MAX_SAVED || nodes.some((n) => !Number.isFinite(n.x) || !Number.isFinite(n.y))) return;
  try {
    storage.setItem(
      KEY,
      JSON.stringify({ nodes: Object.fromEntries(nodes.map((n) => [n.id, [Math.round(n.x * 10) / 10, Math.round(n.y * 10) / 10]])), view }),
    );
  } catch {
    // Storage full or blocked: the next open lays the graph out again.
  }
}

/** Every control of the "Forças e exibição" panel, with the Mac's ranges and defaults. */
export type Controls = Forces & { nodeSize: number; linkThickness: number; textFade: number };
export const DEFAULT_CONTROLS: Controls = { ...DEFAULT_FORCES, nodeSize: 1, linkThickness: 1, textFade: 0 };
export const CONTROL_RANGES: Record<keyof Controls, [number, number]> = {
  center: [0, 1],
  repel: [0, 20],
  link: [0, 1],
  linkDistance: [10, 200],
  nodeSize: [0.5, 3],
  linkThickness: [0.25, 4],
  textFade: [-3, 3],
};
const CONTROLS_KEY = "wisp.brain.graph.controls";

export function loadControls(storage: Pick<Storage, "getItem"> = localStorage): Controls {
  try {
    const raw = JSON.parse(storage.getItem(CONTROLS_KEY) ?? "null") as Partial<Record<keyof Controls, unknown>> | null;
    const out = { ...DEFAULT_CONTROLS };
    for (const key of Object.keys(CONTROL_RANGES) as (keyof Controls)[]) {
      const value = raw?.[key];
      const [low, high] = CONTROL_RANGES[key];
      if (typeof value === "number" && Number.isFinite(value)) out[key] = Math.min(high, Math.max(low, value));
    }
    return out;
  } catch {
    return { ...DEFAULT_CONTROLS };
  }
}

export function saveControls(controls: Controls, storage: Pick<Storage, "setItem"> = localStorage): void {
  try {
    storage.setItem(CONTROLS_KEY, JSON.stringify(controls));
  } catch {
    // Not saved: the next open starts from the defaults.
  }
}

/** The note and everything within `depth` links of it (the local graph looks two steps out). */
export function neighborhood(data: GraphData, center: string, depth = 2): GraphData {
  if (!data.nodes.some((n) => n.id === center)) return data;
  const around = new Map<string, string[]>();
  for (const [a, b] of data.edges) {
    (around.get(a) ?? around.set(a, []).get(a)!).push(b);
    (around.get(b) ?? around.set(b, []).get(b)!).push(a);
  }
  const reached = new Set([center]);
  let edge = [center];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const id of edge)
      for (const other of around.get(id) ?? [])
        if (!reached.has(other)) {
          reached.add(other);
          next.push(other);
        }
    edge = next;
  }
  return { nodes: data.nodes.filter((n) => reached.has(n.id)), edges: data.edges.filter(([a, b]) => reached.has(a) && reached.has(b)) };
}

/** Labels appear once the zoom passes this; "Limiar do texto" moves it (higher = text sooner). */
export const labelZoom = (textFade: number): number => 1.4 * 2 ** -textFade;

/** Pan inertia: the speed (pixels per frame) shrinks each frame until the pan comes to rest (null). */
export function nextGlide(velocity: { x: number; y: number }): { x: number; y: number } | null {
  const next = { x: velocity.x * 0.92, y: velocity.y * 0.92 };
  return Math.hypot(next.x, next.y) < 0.15 ? null : next;
}
