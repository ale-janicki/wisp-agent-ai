/** Pure interaction logic of the graph canvas (zoom, hit-testing, label placement), kept apart from the drawing so it is testable. */

/** The Mac's GraphSimulator.minimumScreenRadius: a node never gets smaller than this on screen. */
export const MIN_SCREEN_RADIUS = 1.6;
/** Extra pixels around a node that still count as pointing at it. */
export const HIT_SLOP = 4;
export const ZOOM_MIN = 0.02;
export const ZOOM_MAX = 16;
export const HOVER_GROWTH = 1.3;
export const MAX_LABELS = 90;
/** Pixels of pointer travel before a press turns into a drag (node or pan). */
export const DRAG_THRESHOLD = 3;

const WHEEL_COEFFICIENT = 0.0017; // one mouse notch (deltaY 100) is ~18.5%
const PINCH_COEFFICIENT = 0.01; // touchpad pinch reaches WebView2 as ctrl+wheel with small deltas
const LINE_PIXELS = 16;
const PAGE_PIXELS = 400;
const MAX_DELTA = 400;
const MAX_PINCH_DELTA = 20;

export const clampZoom = (k: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, k));

/** The zoom multiplier of one wheel event: proportional to the distance scrolled, whatever the unit the device reports. */
export function wheelFactor(e: { deltaY: number; deltaMode?: number; ctrlKey?: boolean }): number {
  const unit = e.deltaMode === 1 ? LINE_PIXELS : e.deltaMode === 2 ? PAGE_PIXELS : 1;
  // A pinch arrives as small ctrl+wheel deltas; a ctrl+mouse notch (deltaY 100) is capped so it does not jump ~2.7x.
  const cap = e.ctrlKey ? MAX_PINCH_DELTA : MAX_DELTA;
  const pixels = Math.max(-cap, Math.min(cap, e.deltaY * unit));
  return Math.exp(-pixels * (e.ctrlKey ? PINCH_COEFFICIENT : WHEEL_COEFFICIENT));
}

/** World radius of a node (before the screen floor). */
export const nodeRadius = (degree: number, nodeSize: number): number => (2.5 + Math.sqrt(degree) * 1.2) * nodeSize;

/** Radius in world units that keeps the node at least `MIN_SCREEN_RADIUS` pixels on screen. */
export const floorRadius = (radius: number, k: number): number => Math.max(radius * k, MIN_SCREEN_RADIUS) / k;

/** The nearest node whose screen reach (radius, floored, plus a slop) contains the point; -1 when none. */
export function hitNode(
  nodes: ReadonlyArray<{ x: number; y: number }>,
  radiusOf: (i: number) => number,
  view: { x: number; y: number; k: number },
  sx: number,
  sy: number,
): number {
  const wx = (sx - view.x) / view.k;
  const wy = (sy - view.y) / view.k;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    const dx = n.x - wx;
    const dy = n.y - wy;
    const d = dx * dx + dy * dy;
    if (d >= bestD) continue;
    const reach = (Math.max(radiusOf(i) * view.k, MIN_SCREEN_RADIUS) + HIT_SLOP) / view.k;
    if (d < reach * reach) [best, bestD] = [i, d];
  }
  return best;
}

/** Label opacity from the zoom: 0 a stop below the threshold, 1 at it (the Mac's clamp(log2(zoom) - fade + 1, 0, 1)). */
export const zoomShown = (k: number, threshold: number): number => Math.min(1, Math.max(0, Math.log2(k / threshold) + 1));

export type LabelPick = { index: number; alpha: number; primary: boolean };

/**
 * Which labels to try, in priority order: hovered node, best search match, hover neighbours (or search matches),
 * then the visible nodes by degree. `order` is every node index sorted by degree, descending.
 */
export function selectLabels(input: {
  hovered: number;
  best: number;
  focus: ReadonlySet<number>;
  shown: number;
  order: ArrayLike<number>;
  /** Screen position of node i. */
  screen: (i: number) => { x: number; y: number };
  width: number;
  height: number;
  limit?: number;
}): LabelPick[] {
  const limit = input.limit ?? MAX_LABELS;
  const picks: LabelPick[] = [];
  const taken = new Set<number>();
  const take = (index: number, alpha: number, primary = false) => {
    if (alpha <= 0.02 || picks.length >= limit || taken.has(index)) return;
    taken.add(index);
    picks.push({ index, alpha, primary });
  };
  if (input.hovered >= 0) take(input.hovered, 1, true);
  if (input.best >= 0) take(input.best, 1, input.hovered < 0);
  const visible = (i: number) => {
    const p = input.screen(i);
    return p.x >= -40 && p.x <= input.width + 40 && p.y >= -20 && p.y <= input.height + 20;
  };
  if (input.focus.size > 0)
    for (let j = 0; j < input.order.length && picks.length < limit; j++) {
      const i = input.order[j]!;
      if (input.focus.has(i) && visible(i)) take(i, 1);
    }
  if (input.shown > 0.02)
    for (let j = 0; j < input.order.length && picks.length < limit; j++) {
      const i = input.order[j]!;
      if (visible(i)) take(i, input.shown);
    }
  return picks;
}

export type LabelBox = { x: number; y: number; w: number; h: number };
const intersects = (a: LabelBox, b: LabelBox) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Walks the picks in priority order and keeps those whose padded box overlaps none already kept. */
export function placeLabels<T extends { box: LabelBox }>(picks: T[], padX = 6, padY = 2): T[] {
  const placed: LabelBox[] = [];
  const kept: T[] = [];
  for (const pick of picks) {
    const b = pick.box;
    const padded = { x: b.x - padX, y: b.y - padY, w: b.w + 2 * padX, h: b.h + 2 * padY };
    if (placed.some((p) => intersects(p, padded))) continue;
    placed.push(padded);
    kept.push(pick);
  }
  return kept;
}
