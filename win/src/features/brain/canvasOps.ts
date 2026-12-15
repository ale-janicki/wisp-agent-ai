import type { CanvasData, CanvasEdge, CanvasNode } from "./types";

export const MIN_WIDTH = 80;
export const MIN_HEIGHT = 40;
type Side = "top" | "right" | "bottom" | "left";

/** A 16-hex-digit id, the shape Obsidian writes. */
export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const defaultSize = (type: CanvasNode["type"]): { width: number; height: number } =>
  type === "group" ? { width: 400, height: 260 } : { width: 260, height: type === "text" ? 120 : 80 };

/** The new node's top-left so it sits at `center` (canvas coordinates). */
export function placeAt(type: CanvasNode["type"], center: { x: number; y: number }): Pick<CanvasNode, "x" | "y" | "width" | "height"> {
  const size = defaultSize(type);
  return { x: Math.round(center.x - size.width / 2), y: Math.round(center.y - size.height / 2), ...size };
}

export function addNode(data: CanvasData, node: CanvasNode): CanvasData {
  return { ...data, nodes: [...data.nodes, node] };
}

const inside = (outer: CanvasNode, node: CanvasNode) =>
  node.id !== outer.id && node.x >= outer.x && node.y >= outer.y && node.x + node.width <= outer.x + outer.width && node.y + node.height <= outer.y + outer.height;

/** What moves with a node: itself and, for a group, every node fully inside it (groups nest). */
export function carried(data: CanvasData, id: string): Set<string> {
  const out = new Set<string>();
  const visit = (nodeId: string) => {
    if (out.has(nodeId)) return;
    out.add(nodeId);
    const node = data.nodes.find((n) => n.id === nodeId);
    if (node?.type === "group") for (const other of data.nodes) if (inside(node, other)) visit(other.id);
  };
  visit(id);
  return out;
}

export function moveNode(data: CanvasData, id: string, dx: number, dy: number): CanvasData {
  if (dx === 0 && dy === 0) return data;
  const moving = carried(data, id);
  return { ...data, nodes: data.nodes.map((n) => (moving.has(n.id) ? { ...n, x: Math.round(n.x + dx), y: Math.round(n.y + dy) } : n)) };
}

export function resizeNode(data: CanvasData, id: string, width: number, height: number): CanvasData {
  return {
    ...data,
    nodes: data.nodes.map((n) => (n.id === id ? { ...n, width: Math.max(MIN_WIDTH, Math.round(width)), height: Math.max(MIN_HEIGHT, Math.round(height)) } : n)),
  };
}

export function updateNode(data: CanvasData, id: string, patch: Partial<CanvasNode>): CanvasData {
  return { ...data, nodes: data.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) };
}

/** Removes a node and every edge that touched it. */
export function removeNode(data: CanvasData, id: string): CanvasData {
  return { ...data, nodes: data.nodes.filter((n) => n.id !== id), edges: data.edges.filter((e) => e.fromNode !== id && e.toNode !== id) };
}

export function facing(from: CanvasNode, to: CanvasNode): Side {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "bottom" : "top";
}

const opposite: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };

/** An edge from one node to another (arrow at the end, like Obsidian's default); the same pair twice or a node to itself adds nothing. */
export function connect(data: CanvasData, from: string, to: string): CanvasData {
  const a = data.nodes.find((n) => n.id === from);
  const b = data.nodes.find((n) => n.id === to);
  if (!a || !b || from === to || data.edges.some((e) => e.fromNode === from && e.toNode === to)) return data;
  const side = facing(a, b);
  const edge: CanvasEdge = { id: newId(), fromNode: from, fromSide: side, toNode: to, toSide: opposite[side] };
  return { ...data, edges: [...data.edges, edge] };
}

export function bounds(data: CanvasData): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (data.nodes.length === 0) return null;
  return {
    minX: Math.min(...data.nodes.map((n) => n.x)),
    minY: Math.min(...data.nodes.map((n) => n.y)),
    maxX: Math.max(...data.nodes.map((n) => n.x + n.width)),
    maxY: Math.max(...data.nodes.map((n) => n.y + n.height)),
  };
}

/** Zoom by `factor` keeping the canvas point under `at` (screen coordinates inside the view) where it is. */
export function zoomAt(view: { x: number; y: number; k: number }, factor: number, at: { x: number; y: number }, min = 0.1, max = 4) {
  const k = Math.min(max, Math.max(min, view.k * factor));
  const ratio = k / view.k;
  return { k, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio };
}
