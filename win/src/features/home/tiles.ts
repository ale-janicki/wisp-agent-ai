export const TILE_IDS = ["music", "usage", "alerts", "conversation"] as const;
export type TileId = (typeof TILE_IDS)[number];

/** The Mac's DashboardTileID.normalized: known tiles once each in the saved order, the missing ones after. */
export function normalizeOrder(saved: unknown): TileId[] {
  const kept: TileId[] = [];
  for (const id of Array.isArray(saved) ? saved : []) if ((TILE_IDS as readonly unknown[]).includes(id) && !kept.includes(id as TileId)) kept.push(id as TileId);
  return [...kept, ...TILE_IDS.filter((id) => !kept.includes(id))];
}

export type Rect = { left: number; top: number; width: number; height: number };

/** The slot under the point, else the one whose centre is nearest (the Mac's `slot(at:in:)`). */
export function slotAt(x: number, y: number, slots: Rect[]): number | null {
  const hit = slots.findIndex((r) => x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height);
  if (hit >= 0) return hit;
  let best: number | null = null;
  let bestDistance = Infinity;
  slots.forEach((r, i) => {
    const distance = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  });
  return best;
}

/** `id` moved so it ends at index `target`; everything else keeps its order. */
export function moveTo<T>(ids: T[], id: T, target: number): T[] {
  if (!ids.includes(id)) return ids;
  const rest = ids.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(rest.length, target)), 0, id);
  return rest;
}
