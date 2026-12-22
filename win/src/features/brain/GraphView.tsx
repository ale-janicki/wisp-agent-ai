import { useEffect, useMemo, useRef, useState } from "react";
import { MinusIcon, PlusIcon } from "../../shell/icons";
import { fold } from "./rank";
import { CONTROL_RANGES, DEFAULT_CONTROLS, GRAPH_GHOST, graphColor, graphFolder, labelZoom, loadControls, loadLayout, nextGlide, saveControls, saveLayout, themeColor, withAlpha, type Controls } from "./graphLayout";
import { FULL_RUN } from "./graphEngine";
import { startSimulation, type Simulation } from "./graphSim";
import type { LNode } from "./layout";
import type { GraphData } from "./types";
import styles from "./Home.module.css";

const SETTLE_TICKS = 60;
const GHOST_COLOR = GRAPH_GHOST;

type Props = {
  data: GraphData;
  query: string;
  onOpen: (path: string) => void;
  /** A click on a "sem nota" node: offers to create the note. */
  onGhost?: (name: string) => void;
  ghosts: boolean;
  onGhosts: () => void;
  local: boolean;
  /** Title of the note the local graph is centred on (when there is one). */
  localTitle?: string | null;
  onLocal: () => void;
  /** Positions are remembered only for the whole graph, never for a local cut of it. */
  persist: boolean;
};
type View = { x: number; y: number; k: number };

const CONTROL_LABELS: [keyof Controls, string][] = [
  ["center", "Força central"],
  ["repel", "Repulsão"],
  ["link", "Força dos links"],
  ["linkDistance", "Distância dos links"],
  ["nodeSize", "Tamanho dos nós"],
  ["linkThickness", "Espessura dos links"],
  ["textFade", "Limiar do texto"],
];
const FORCE_KEYS: (keyof Controls)[] = ["center", "repel", "link", "linkDistance"];

export function GraphView({ data, query, onOpen, onGhost, ghosts, onGhosts, local, localTitle, onLocal, persist }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<View>({ x: 0, y: 0, k: 1 });
  const nodes = useRef<LNode[]>([]);
  const sim = useRef<Simulation | null>(null);
  const queryRef = useRef(query);
  const [controls, setControls] = useState<Controls>(() => loadControls());
  const controlsRef = useRef(controls);
  const [panel, setPanel] = useState(false);
  const [settling, setSettling] = useState(false);
  const handlers = useRef<{ zoom: (factor: number) => void; fit: () => void; focus: () => void; redraw: () => void; animate: () => void }>({
    zoom: () => {},
    fit: () => {},
    focus: () => {},
    redraw: () => {},
    animate: () => {},
  });
  const open = useRef(onOpen);
  const openGhost = useRef(onGhost);
  open.current = onOpen;
  openGhost.current = onGhost;
  queryRef.current = query;
  controlsRef.current = controls;

  const index = useMemo(() => new Map(data.nodes.map((n, i) => [n.id, i])), [data]);
  const links = useMemo(
    () => data.edges.flatMap(([a, b]) => (index.has(a) && index.has(b) ? [[index.get(a)!, index.get(b)!] as [number, number]] : [])),
    [data, index],
  );
  const neighbors = useMemo(() => {
    const map = new Map<number, Set<number>>();
    for (const [a, b] of links) {
      (map.get(a) ?? map.set(a, new Set()).get(a)!).add(b);
      (map.get(b) ?? map.set(b, new Set()).get(b)!).add(a);
    }
    return map;
  }, [links]);
  const noteCount = useMemo(() => data.nodes.filter((n) => !n.ghost).length, [data]);
  const ghostCount = data.nodes.length - noteCount;
  const found = useMemo(() => {
    const needle = fold(query.trim());
    return needle ? data.nodes.filter((n) => fold(n.title).includes(needle)).length : 0;
  }, [data, query]);
  const legend = useMemo(() => {
    const folders = new Map<string, number>();
    for (const n of data.nodes) if (!n.ghost) folders.set(graphFolder(n.id), (folders.get(graphFolder(n.id)) ?? 0) + 1);
    return [...folders.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  }, [data]);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext?.("2d");
    if (!element || !context) return;
    const ctx = context;
    const state = view.current;
    const saved = loadLayout();
    const seeds = saved?.nodes ?? {};
    const known = data.nodes.filter((n) => seeds[n.id]).length;
    const restored = persist && known > 0 && known >= data.nodes.length * 0.9;
    if (restored && saved?.view) Object.assign(state, saved.view);
    nodes.current = data.nodes.map((n) => ({ id: n.id, x: seeds[n.id]?.x ?? 0, y: seeds[n.id]?.y ?? 0, vx: 0, vy: 0, degree: n.degree }));
    let frame = 0;
    let glideFrame = 0;
    let hover = -1;
    let ring = -1;
    let autoFit = !restored;
    let running = false;

    const fit = () => {
      const list = nodes.current;
      if (list.length === 0) return;
      const xs = list.map((n) => n.x);
      const ys = list.map((n) => n.y);
      const w = Math.max(...xs) - Math.min(...xs) || 1;
      const h = Math.max(...ys) - Math.min(...ys) || 1;
      state.k = Math.min(element.clientWidth / (w + 80), element.clientHeight / (h + 80), 3);
      state.x = element.clientWidth / 2 - ((Math.max(...xs) + Math.min(...xs)) / 2) * state.k;
      state.y = element.clientHeight / 2 - ((Math.max(...ys) + Math.min(...ys)) / 2) * state.k;
    };

    const draw = () => {
      const look = controlsRef.current;
      const ratio = window.devicePixelRatio || 1;
      element.width = element.clientWidth * ratio;
      element.height = element.clientHeight * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, element.clientWidth, element.clientHeight);
      ctx.translate(state.x, state.y);
      ctx.scale(state.k, state.k);
      const accent = themeColor("--accent", "#A3D65C");
      const text = themeColor("--text-primary", "#F2F2F3");
      const dim = themeColor("--text-secondary", "#9A9BA1");
      const needle = fold(queryRef.current.trim());
      const lit = (i: number) => !needle || fold(data.nodes[i]!.title).includes(needle);
      const near = hover >= 0 ? neighbors.get(hover) : undefined;
      const involved = (i: number) => hover < 0 || i === hover || !!near?.has(i);
      ctx.lineWidth = look.linkThickness / state.k;
      for (const [a, b] of links) {
        const p = nodes.current[a]!;
        const q = nodes.current[b]!;
        ctx.strokeStyle = hover >= 0 && (a === hover || b === hover) ? withAlpha(accent, 0.7) : hover >= 0 ? withAlpha(text, 0.05) : withAlpha(text, 0.12);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
        ctx.stroke();
      }
      nodes.current.forEach((n, i) => {
        const ghost = data.nodes[i]!.ghost === true;
        const radius = (2.5 + Math.sqrt(n.degree) * 1.2) * look.nodeSize * (i === hover ? 1.5 : 1);
        ctx.globalAlpha = involved(i) ? 1 : 0.2;
        ctx.beginPath();
        ctx.arc(n.x, n.y, radius, 0, Math.PI * 2);
        if (ghost) {
          ctx.setLineDash([2 / state.k, 2 / state.k]);
          ctx.strokeStyle = GHOST_COLOR;
          ctx.lineWidth = 1 / state.k;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = lit(i) ? graphColor(graphFolder(n.id)) : withAlpha(dim, 0.35);
          ctx.fill();
        }
      });
      ctx.globalAlpha = 1;
      if (ring >= 0 && needle) {
        const n = nodes.current[ring]!;
        ctx.strokeStyle = text;
        ctx.lineWidth = 2 / state.k;
        ctx.beginPath();
        ctx.arc(n.x, n.y, (8 + Math.sqrt(n.degree) * 1.2) * look.nodeSize, 0, Math.PI * 2);
        ctx.stroke();
      }
      const labelled = new Set<number>(hover >= 0 ? [hover, ...(near ?? [])] : []);
      if (state.k >= labelZoom(look.textFade)) nodes.current.forEach((_n, i) => i < 90 && labelled.add(i));
      if (ring >= 0 && needle) labelled.add(ring);
      ctx.font = `${12 / state.k}px sans-serif`;
      for (const i of labelled) {
        const n = nodes.current[i]!;
        ctx.fillStyle = i === hover ? text : withAlpha(text, 0.7);
        ctx.fillText(data.nodes[i]!.title, n.x + 6 / state.k, n.y - 6 / state.k);
      }
    };

    const persistLayout = () => {
      if (persist) saveLayout(nodes.current, { x: state.x, y: state.y, k: state.k });
    };

    const onFrame = (next: { positions: Float32Array; running: boolean }) => {
      const list = nodes.current;
      for (let i = 0; i < list.length; i++) {
        list[i]!.x = next.positions[2 * i] ?? list[i]!.x;
        list[i]!.y = next.positions[2 * i + 1] ?? list[i]!.y;
      }
      if (autoFit) fit();
      draw();
      if (next.running !== running) {
        running = next.running;
        setSettling(running);
        if (!running) persistLayout();
      }
    };
    sim.current = startSimulation(
      {
        ids: data.nodes.map((n) => n.id),
        degrees: data.nodes.map((n) => n.degree),
        seeds,
        links,
        forces: controlsRef.current,
        ticks: restored ? SETTLE_TICKS : FULL_RUN,
      },
      onFrame,
    );

    const focus = () => {
      const needle = fold(queryRef.current.trim());
      ring = -1;
      if (needle) {
        const titles = data.nodes.map((n) => fold(n.title));
        ring = titles.findIndex((t) => t === needle);
        if (ring < 0) ring = titles.findIndex((t) => t.startsWith(needle));
        if (ring < 0) ring = titles.findIndex((t) => t.includes(needle));
      }
      if (ring >= 0) {
        const n = nodes.current[ring]!;
        state.x = element.clientWidth / 2 - n.x * state.k;
        state.y = element.clientHeight / 2 - n.y * state.k;
      }
      draw();
    };

    const zoomBy = (factor: number, px = element.clientWidth / 2, py = element.clientHeight / 2) => {
      state.x = px - (px - state.x) * factor;
      state.y = py - (py - state.y) * factor;
      state.k *= factor;
      draw();
    };
    handlers.current = {
      zoom: (factor) => zoomBy(factor),
      fit: () => {
        fit();
        draw();
      },
      focus,
      redraw: draw,
      animate: () => {
        autoFit = true;
        sim.current?.send({ type: "scatter" });
      },
    };

    const at = (event: MouseEvent) => {
      const box = element.getBoundingClientRect();
      const x = (event.clientX - box.left - state.x) / state.k;
      const y = (event.clientY - box.top - state.y) / state.k;
      let best = -1;
      let bestD = (10 / state.k) ** 2;
      nodes.current.forEach((n, i) => {
        const d = (n.x - x) ** 2 + (n.y - y) ** 2;
        if (d < bestD) [best, bestD] = [i, d];
      });
      return best;
    };
    const stopGlide = () => {
      cancelAnimationFrame(glideFrame);
      glideFrame = 0;
    };
    let drag: { x: number; y: number; moved: boolean; node: number; at: number; vx: number; vy: number } | null = null;
    const down = (e: MouseEvent) => {
      stopGlide();
      drag = { x: e.clientX, y: e.clientY, moved: false, node: at(e), at: performance.now(), vx: 0, vy: 0 };
    };
    const move = (e: MouseEvent) => {
      if (drag) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        const now = performance.now();
        if (drag.node >= 0 && (drag.moved || Math.hypot(dx, dy) > 3)) {
          const n = nodes.current[drag.node]!;
          n.x += dx / state.k;
          n.y += dy / state.k;
          sim.current?.send({ type: "pin", index: drag.node, x: n.x, y: n.y });
        } else if (drag.node < 0) {
          state.x += dx;
          state.y += dy;
          const frames = Math.max(1, (now - drag.at) / 16.7);
          // Blended speed of the last moves, in pixels per frame: what the pan keeps gliding with after the release.
          drag.vx = drag.vx * 0.65 + (dx / frames) * 0.35;
          drag.vy = drag.vy * 0.65 + (dy / frames) * 0.35;
        }
        if (Math.hypot(dx, dy) > 0) drag = { ...drag, x: e.clientX, y: e.clientY, at: now, moved: drag.moved || Math.hypot(dx, dy) > 3 };
        autoFit = false;
      }
      hover = at(e);
      draw();
    };
    const up = (e: MouseEvent) => {
      const current = drag;
      drag = null;
      if (!current) return;
      const clicked = !current.moved ? at(e) : -1;
      if (clicked >= 0) {
        const node = data.nodes[clicked]!;
        if (node.ghost) openGhost.current?.(node.title);
        else open.current(node.id);
      } else if (current.moved && current.node >= 0) {
        sim.current?.send({ type: "unpin", index: current.node });
        persistLayout();
      } else if (current.moved && performance.now() - current.at < 100) {
        let velocity: { x: number; y: number } | null = { x: current.vx, y: current.vy };
        const glide = () => {
          velocity = velocity && nextGlide(velocity);
          if (!velocity) return;
          state.x += velocity.x;
          state.y += velocity.y;
          draw();
          glideFrame = requestAnimationFrame(glide);
        };
        glideFrame = requestAnimationFrame(glide);
      }
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      stopGlide();
      autoFit = false;
      const box = element.getBoundingClientRect();
      zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - box.left, e.clientY - box.top);
    };
    element.addEventListener("mousedown", down);
    element.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    element.addEventListener("wheel", wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      stopGlide();
      persistLayout();
      sim.current?.stop();
      sim.current = null;
      element.removeEventListener("mousedown", down);
      element.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      element.removeEventListener("wheel", wheel);
    };
  }, [data, links, neighbors, persist]);

  const lastForces = useRef(controls);
  useEffect(() => {
    saveControls(controls);
    const moved = FORCE_KEYS.some((key) => controls[key] !== lastForces.current[key]);
    lastForces.current = controls;
    if (moved) sim.current?.send({ type: "forces", forces: controls, reheat: 0.3 });
    handlers.current.redraw();
  }, [controls]);

  useEffect(() => {
    if (canvas.current) handlers.current.focus();
  }, [query]);

  const caption = [
    local && localTitle ? `${localTitle} · ${noteCount} notas` : `${noteCount} notas · ${links.length} links`,
    found > 0 ? (found === 1 ? "1 encontrada" : `${found} encontradas`) : null,
    settling ? "organizando…" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className={styles.graphWrap}>
      <canvas ref={canvas} className={styles.graph} aria-label="Grafo das notas" />
      <div className={styles.graphTools}>
        <button type="button" aria-pressed={local} aria-label="Grafo local" title={local ? "Mostrar o grafo inteiro" : "Grafo local: a nota e vizinhos até 2 passos"} onClick={onLocal}>
          Local
        </button>
        <button type="button" aria-pressed={ghosts} aria-label="Links sem nota" title={ghosts ? "Esconder links sem nota" : "Mostrar links sem nota"} onClick={onGhosts}>
          Sem nota
        </button>
        <button type="button" aria-label="Reduzir" title="Afastar" onClick={() => handlers.current.zoom(1 / 1.4)}>
          <MinusIcon size={14} />
        </button>
        <button type="button" aria-label="Ampliar" title="Aproximar" onClick={() => handlers.current.zoom(1.4)}>
          <PlusIcon size={14} />
        </button>
        <button type="button" onClick={() => handlers.current.fit()}>
          Enquadrar
        </button>
        <button type="button" aria-pressed={panel} aria-expanded={panel} onClick={() => setPanel(!panel)}>
          Forças
        </button>
      </div>
      {panel && (
        <div className={styles.forces} role="group" aria-label="Forças e exibição">
          {CONTROL_LABELS.map(([key, label], i) => (
            <label key={key} className={styles.forceRow}>
              {i === 4 && <span className={styles.forceCaption}>Exibição</span>}
              {i === 0 && <span className={styles.forceCaption}>Forças</span>}
              <span className={styles.forceName}>{label}</span>
              <input
                type="range"
                aria-label={label}
                min={CONTROL_RANGES[key][0]}
                max={CONTROL_RANGES[key][1]}
                step={key === "linkDistance" ? 1 : 0.05}
                value={controls[key]}
                onChange={(e) => setControls({ ...controls, [key]: Number(e.target.value) })}
              />
              <span className={styles.forceValue}>{controls[key].toFixed(CONTROL_RANGES[key][1] > 20 ? 0 : 1)}</span>
            </label>
          ))}
          <div className={styles.forceActions}>
            <button type="button" title="Espalhar as notas e ver o grafo se organizar" onClick={() => handlers.current.animate()}>
              Animar
            </button>
            <button type="button" onClick={() => setControls({ ...DEFAULT_CONTROLS })}>
              Padrão
            </button>
          </div>
        </div>
      )}
      <div className={styles.graphLegend}>
        <span>{caption}</span>
        {legend.map(([folder]) => (
          <span key={folder}>
            <i style={{ background: graphColor(folder) }} /> {folder || "outros"}
          </span>
        ))}
        {ghostCount > 0 && (
          <span>
            <i style={{ background: "transparent", border: `1px dashed ${GHOST_COLOR}` }} /> sem nota
          </span>
        )}
      </div>
    </div>
  );
}
