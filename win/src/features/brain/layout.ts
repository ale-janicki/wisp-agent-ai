export type LNode = { id: string; x: number; y: number; vx: number; vy: number; degree: number; fixed?: boolean };

/** The forces the panel adjusts (the Mac's "Forças"); the defaults reproduce the layout the graph always had. */
export type Forces = { center: number; repel: number; link: number; linkDistance: number };
export const DEFAULT_FORCES: Forces = { center: 0.5, repel: 10, link: 1, linkDistance: 30 };

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const LINK_DISTANCE = 44;
const REPULSION = 900;
const CELL = 90;
const DECAY = 0.6;
/** A node never moves more than this in one step: a hub pulled by hundreds of links at once would otherwise fly off and turn NaN. */
const MAX_SPEED = 60;
/** Repulsion is computed as if two nodes were never closer than this, so two nodes almost on top of each other do not fire apart. */
const MIN_D2 = 4;

export function initLayout(ids: string[], degrees: Record<string, number>, seeds: Record<string, { x: number; y: number }> = {}): LNode[] {
  return ids.map((id, i) => {
    const seed = seeds[id];
    const radius = 12 * Math.sqrt(i + 0.5);
    return {
      id,
      x: seed?.x ?? radius * Math.cos(i * GOLDEN),
      y: seed?.y ?? radius * Math.sin(i * GOLDEN),
      vx: 0,
      vy: 0,
      degree: degrees[id] ?? 0,
    };
  });
}

export function step(nodes: LNode[], edges: [number, number][], alpha: number, forces: Forces = DEFAULT_FORCES): void {
  const repulsion = REPULSION * (forces.repel / DEFAULT_FORCES.repel);
  const distance = LINK_DISTANCE * (forces.linkDistance / DEFAULT_FORCES.linkDistance);
  const gravity = 0.01 * (forces.center / DEFAULT_FORCES.center);
  const grid = new Map<string, number[]>();
  nodes.forEach((n, i) => {
    const key = `${Math.floor(n.x / CELL)},${Math.floor(n.y / CELL)}`;
    const cell = grid.get(key);
    if (cell) cell.push(i);
    else grid.set(key, [i]);
  });
  nodes.forEach((a, i) => {
    const cx = Math.floor(a.x / CELL);
    const cy = Math.floor(a.y / CELL);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (j <= i) continue;
          const b = nodes[j]!;
          let vx = a.x - b.x;
          let vy = a.y - b.y;
          let d2 = vx * vx + vy * vy;
          if (d2 === 0) {
            vx = (i % 2 ? 1 : -1) * 0.01;
            vy = 0.01;
            d2 = vx * vx + vy * vy;
          }
          const force = (repulsion * alpha) / Math.max(d2, MIN_D2);
          const d = Math.sqrt(d2);
          a.vx += (vx / d) * force;
          a.vy += (vy / d) * force;
          b.vx -= (vx / d) * force;
          b.vy -= (vy / d) * force;
        }
  });
  for (const [s, t] of edges) {
    const a = nodes[s]!;
    const b = nodes[t]!;
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const d = Math.hypot(vx, vy) || 0.01;
    const strength = 1 / Math.max(1, Math.min(a.degree, b.degree));
    const pull = ((d - distance) / d) * strength * 0.3 * forces.link * alpha;
    // As in d3's link force: the pull is shared by degree, so a hub barely moves and its leaves do the travelling.
    const da = Math.max(1, a.degree);
    const db = Math.max(1, b.degree);
    const bias = da / (da + db);
    a.vx += vx * pull * (1 - bias);
    a.vy += vy * pull * (1 - bias);
    b.vx -= vx * pull * bias;
    b.vy -= vy * pull * bias;
  }
  for (const n of nodes) {
    if (n.fixed) {
      n.vx = n.vy = 0;
      continue;
    }
    n.vx -= n.x * gravity * alpha;
    n.vy -= n.y * gravity * alpha;
    const speed = Math.hypot(n.vx, n.vy);
    if (speed > MAX_SPEED) {
      n.vx *= MAX_SPEED / speed;
      n.vy *= MAX_SPEED / speed;
    }
    n.x += n.vx;
    n.y += n.vy;
    n.vx *= DECAY;
    n.vy *= DECAY;
  }
}

export function settle(nodes: LNode[], edges: [number, number][], steps = 300): void {
  for (let i = 0; i < steps; i++) step(nodes, edges, Math.max(0.02, 1 - i / steps));
}
