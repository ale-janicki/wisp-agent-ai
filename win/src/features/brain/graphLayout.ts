import type { LNode } from "./layout";

const KEY = "wisp.brain.graph.layout";
const MAX_SAVED = 6000;
const PALETTE = ["#a3d65c", "#4cc9d6", "#f5a03d", "#a98bf0", "#f2555a", "#5b9bf0", "#f5d23d", "#e07fc2"];

export type SavedLayout = { nodes: Record<string, { x: number; y: number }>; view?: { x: number; y: number; k: number } };

/** The folder a note is colored by: its first path segment ("" for the vault root). */
export const graphFolder = (id: string): string => (id.includes("/") ? id.slice(0, id.indexOf("/")) : "");

export function graphColor(folder: string): string {
  if (!folder) return "#9a9ba1";
  let hash = 0;
  for (const ch of folder) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length]!;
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
