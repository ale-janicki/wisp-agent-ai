import { useEffect, useMemo, useRef, useState } from "react";
import { MinusIcon, PlusIcon } from "../../shell/icons";
import { fold } from "./rank";
import { CONTROL_RANGES, DEFAULT_CONTROLS, GRAPH_GHOST, graphColor, graphFolder, labelZoom, loadControls, loadLayout, nextGlide, saveControls, saveLayout, themeColor, withAlpha, type Controls } from "./graphLayout";
import { FULL_RUN } from "./graphEngine";
import { clampZoom, DRAG_THRESHOLD, floorRadius, HOVER_GROWTH, hitNode, MIN_SCREEN_RADIUS, nodeRadius, placeLabels, selectLabels, wheelFactor, zoomShown } from "./graphInteraction";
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
    const folded = data.nodes.map((n) => fold(n.title));
    const colors = data.nodes.map((n) => (n.ghost ? GHOST_COLOR : graphColor(graphFolder(n.id))));
    const byDegree = Array.from({ length: data.nodes.length }, (_, i) => i).sort((a, b) => data.nodes[b]!.degree - data.nodes[a]!.degree);
    let frame = 0;
    let glideFrame = 0;
    let zoomFrame = 0;
    let zoomGoal: { k: number; px: number; py: number; wx: number; wy: number } | null = null;
    let hover = -1;
    let ring = -1;
    let autoFit = !restored;
    let running = false;
    let matchKey: string | null = null;
    let matchSet = new Set<number>();
    const matches = (needle: string) => {
      if (matchKey !== needle) {
        matchKey = needle;
        matchSet = new Set<number>();
        if (needle) folded.forEach((t, i) => t.includes(needle) && matchSet.add(i));
      }
      return matchSet;
    };

    const fit = () => {
      const list = nodes.current;
      if (list.length === 0 || !element.clientWidth || !element.clientHeight) return;
      const xs = list.map((n) => n.x);
      const ys = list.map((n) => n.y);
      const w = Math.max(...xs) - Math.min(...xs) || 1;
      const h = Math.max(...ys) - Math.min(...ys) || 1;
      state.k = clampZoom(Math.min(element.clientWidth / (w + 80), element.clientHeight / (h + 80), 3));
      state.x = element.clientWidth / 2 - ((Math.max(...xs) + Math.min(...xs)) / 2) * state.k;
      state.y = element.clientHeight / 2 - ((Math.max(...ys) + Math.min(...ys)) / 2) * state.k;
      zoomGoal = null;
    };

    const draw = () => {
      const look = controlsRef.current;
      const ratio = window.devicePixelRatio || 1;
      const width = element.clientWidth;
      const height = element.clientHeight;
      // Resizing reallocates the backing store: only when the size really changed.
      if (element.width !== Math.round(width * ratio)) element.width = Math.round(width * ratio);
      if (element.height !== Math.round(height * ratio)) element.height = Math.round(height * ratio);
      const k = state.k;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.setTransform(ratio * k, 0, 0, ratio * k, ratio * state.x, ratio * state.y);
      const accent = themeColor("--accent", "#A3D65C");
      const text = themeColor("--text-primary", "#F2F2F3");
      const dim = themeColor("--text-secondary", "#9A9BA1");
      const needle = fold(queryRef.current.trim());
      const found = matches(needle);
      const lit = (i: number) => !needle || found.has(i);
      const near = hover >= 0 ? neighbors.get(hover) : undefined;
      const involved = (i: number) => hover < 0 || i === hover || !!near?.has(i);
      const list = nodes.current;
      const radiusOf = (i: number) => floorRadius(nodeRadius(list[i]!.degree, look.nodeSize), k);

      ctx.lineWidth = look.linkThickness / k;
      ctx.beginPath();
      for (const [a, b] of links) {
        if (hover >= 0 && (a === hover || b === hover)) continue;
        ctx.moveTo(list[a]!.x, list[a]!.y);
        ctx.lineTo(list[b]!.x, list[b]!.y);
      }
      ctx.strokeStyle = withAlpha(text, hover >= 0 ? 0.05 : 0.12);
      ctx.stroke();
      if (hover >= 0) {
        ctx.beginPath();
        for (const [a, b] of links) {
          if (a !== hover && b !== hover) continue;
          ctx.moveTo(list[a]!.x, list[a]!.y);
          ctx.lineTo(list[b]!.x, list[b]!.y);
        }
        ctx.lineWidth = (1.5 * look.linkThickness) / k;
        ctx.strokeStyle = withAlpha(accent, 0.7);
        ctx.stroke();
      }

      // One path per (colour, dim/lit) bucket instead of one per node.
      const buckets = new Map<string, { color: string; alpha: number; members: number[] }>();
      const ghosts: [number[], number[]] = [[], []];
      for (let i = 0; i < list.length; i++) {
        if (i === hover) continue;
        const alpha = involved(i) ? 1 : 0.2;
        if (data.nodes[i]!.ghost) {
          ghosts[alpha === 1 ? 0 : 1].push(i);
          continue;
        }
        const color = lit(i) ? colors[i]! : withAlpha(dim, 0.35);
        const key = `${color}|${alpha}`;
        (buckets.get(key) ?? buckets.set(key, { color, alpha, members: [] }).get(key)!).members.push(i);
      }
      const circles = (members: number[], grow = 1) => {
        ctx.beginPath();
        for (const i of members) {
          const r = radiusOf(i) * grow;
          ctx.moveTo(list[i]!.x + r, list[i]!.y);
          ctx.arc(list[i]!.x, list[i]!.y, r, 0, Math.PI * 2);
        }
      };
      for (const { color, alpha, members } of buckets.values()) {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        circles(members);
        ctx.fill();
      }
      ctx.setLineDash([2 / k, 2 / k]);
      ctx.strokeStyle = GHOST_COLOR;
      ctx.lineWidth = 1 / k;
      ghosts.forEach((members, bucket) => {
        ctx.globalAlpha = bucket === 0 ? 1 : 0.2;
        circles(members);
        ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      if (hover >= 0) {
        if (data.nodes[hover]!.ghost) {
          ctx.setLineDash([2 / k, 2 / k]);
          ctx.strokeStyle = GHOST_COLOR;
          circles([hover], HOVER_GROWTH);
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = lit(hover) ? colors[hover]! : withAlpha(dim, 0.35);
          circles([hover], HOVER_GROWTH);
          ctx.fill();
        }
      }
      const ringed = hover >= 0 ? hover : needle ? ring : -1;
      if (ringed >= 0) {
        const n = list[ringed]!;
        ctx.strokeStyle = text;
        ctx.lineWidth = 1.5 / k;
        ctx.beginPath();
        ctx.arc(n.x, n.y, radiusOf(ringed) * (ringed === hover ? HOVER_GROWTH : 1) + 3 / k, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Labels live in screen space: constant size, centred under the node, skipped when they would overlap.
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      const focus: ReadonlySet<number> = hover >= 0 ? new Set([hover, ...(near ?? [])]) : needle ? found : new Set<number>();
      const picks = selectLabels({
        hovered: hover,
        best: needle ? ring : -1,
        focus,
        shown: zoomShown(k, labelZoom(look.textFade)),
        order: byDegree,
        screen: (i) => ({ x: list[i]!.x * k + state.x, y: list[i]!.y * k + state.y }),
        width,
        height,
      });
      const measured = picks.map((pick) => {
        ctx.font = pick.primary ? "500 13px sans-serif" : "12px sans-serif";
        const w = Math.min(220, ctx.measureText(data.nodes[pick.index]!.title).width);
        const n = list[pick.index]!;
        const r = Math.max(nodeRadius(n.degree, look.nodeSize) * k, MIN_SCREEN_RADIUS);
        return { ...pick, box: { x: n.x * k + state.x - w / 2, y: n.y * k + state.y + r + 3, w, h: 15 } };
      });
      for (const label of placeLabels(measured).reverse()) {
        const dimmed = hover >= 0 && !focus.has(label.index) ? 0.4 : 1;
        if (label.primary) {
          const b = label.box;
          ctx.fillStyle = themeColor("--surface-hi", "#2A2B30");
          ctx.globalAlpha = 0.92 * label.alpha;
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(b.x - 6, b.y - 1, b.w + 12, b.h + 2, (b.h + 2) / 2);
          else ctx.rect(b.x - 6, b.y - 1, b.w + 12, b.h + 2);
          ctx.fill();
        }
        ctx.globalAlpha = label.alpha * dimmed;
        ctx.font = label.primary ? "500 13px sans-serif" : "12px sans-serif";
        ctx.fillStyle = label.primary ? text : dim;
        ctx.fillText(data.nodes[label.index]!.title, label.box.x, label.box.y, label.box.w);
      }
      ctx.globalAlpha = 1;
    };
    /** One draw per animation frame, however many events asked for it. */
    const requestDraw = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
    };
    const drawNow = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      draw();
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
      requestDraw();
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
        ring = folded.findIndex((t) => t === needle);
        if (ring < 0) ring = folded.findIndex((t) => t.startsWith(needle));
        if (ring < 0) ring = folded.findIndex((t) => t.includes(needle));
      }
      if (ring >= 0) {
        const n = nodes.current[ring]!;
        state.x = element.clientWidth / 2 - n.x * state.k;
        state.y = element.clientHeight / 2 - n.y * state.k;
      }
      requestDraw();
    };

    const stopZoom = () => {
      cancelAnimationFrame(zoomFrame);
      zoomFrame = 0;
      zoomGoal = null;
    };
    const zoomStep = () => {
      zoomFrame = 0;
      const goal = zoomGoal;
      if (!goal) return;
      const gap = Math.log(goal.k / state.k);
      state.k = Math.abs(gap) < 0.003 ? goal.k : state.k * Math.exp(gap * 0.3);
      state.x = goal.px - goal.wx * state.k;
      state.y = goal.py - goal.wy * state.k;
      if (state.k === goal.k) zoomGoal = null;
      else zoomFrame = requestAnimationFrame(zoomStep);
      drawNow();
    };
    /** Eases toward the target keeping the world point under (px, py) still; repeated calls accumulate on the target. */
    const zoomSmoothly = (factor: number, px = element.clientWidth / 2, py = element.clientHeight / 2) => {
      autoFit = false;
      const target = clampZoom((zoomGoal?.k ?? state.k) * factor);
      zoomGoal = { k: target, px, py, wx: (px - state.x) / state.k, wy: (py - state.y) / state.k };
      if (!zoomFrame) zoomFrame = requestAnimationFrame(zoomStep);
    };
    const zoomNow = (factor: number, px: number, py: number) => {
      stopZoom();
      autoFit = false;
      const k = clampZoom(state.k * factor);
      state.x = px - ((px - state.x) / state.k) * k;
      state.y = py - ((py - state.y) / state.k) * k;
      state.k = k;
      requestDraw();
    };
    handlers.current = {
      zoom: (factor) => zoomSmoothly(factor),
      fit: () => {
        stopZoom();
        fit();
        requestDraw();
      },
      focus,
      redraw: requestDraw,
      animate: () => {
        autoFit = true;
        sim.current?.send({ type: "scatter" });
      },
    };

    const local = (event: MouseEvent) => {
      const box = element.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const at = (event: MouseEvent) => {
      const p = local(event);
      return hitNode(nodes.current, (i) => nodeRadius(nodes.current[i]!.degree, controlsRef.current.nodeSize), state, p.x, p.y);
    };
    const stopGlide = () => {
      cancelAnimationFrame(glideFrame);
      glideFrame = 0;
    };
    const cursor = (value: string) => {
      if (element.style.cursor !== value) element.style.cursor = value;
    };
    type Drag = { x: number; y: number; lastX: number; lastY: number; moved: boolean; node: number; at: number; vx: number; vy: number; grabX: number; grabY: number };
    let drag: Drag | null = null;
    const setHover = (next: number) => {
      if (next === hover) return;
      hover = next;
      requestDraw();
    };
    const down = (e: MouseEvent) => {
      if (e.button !== 0) return;
      stopGlide();
      stopZoom();
      const p = local(e);
      drag = { x: p.x, y: p.y, lastX: p.x, lastY: p.y, moved: false, node: at(e), at: performance.now(), vx: 0, vy: 0, grabX: 0, grabY: 0 };
    };
    const hoverMove = (e: MouseEvent) => {
      if (drag) return;
      setHover(at(e));
      cursor(hover >= 0 ? "pointer" : "default");
    };
    const dragMove = (e: MouseEvent) => {
      if (!drag) return;
      const p = local(e);
      if (!drag.moved) {
        if (Math.hypot(p.x - drag.x, p.y - drag.y) < DRAG_THRESHOLD) return;
        drag.moved = true;
        autoFit = false;
        if (drag.node >= 0) {
          const n = nodes.current[drag.node]!;
          drag.grabX = n.x - (drag.x - state.x) / state.k;
          drag.grabY = n.y - (drag.y - state.y) / state.k;
          setHover(drag.node);
        } else setHover(-1);
        cursor("grabbing");
      }
      const now = performance.now();
      if (drag.node >= 0) {
        const n = nodes.current[drag.node]!;
        n.x = (p.x - state.x) / state.k + drag.grabX;
        n.y = (p.y - state.y) / state.k + drag.grabY;
        sim.current?.send({ type: "pin", index: drag.node, x: n.x, y: n.y });
      } else {
        const dx = p.x - drag.lastX;
        const dy = p.y - drag.lastY;
        state.x += dx;
        state.y += dy;
        const frames = Math.max(1, (now - drag.at) / 16.7);
        // Blended speed of the last moves, in pixels per frame: what the pan keeps gliding with after the release.
        drag.vx = drag.vx * 0.65 + (dx / frames) * 0.35;
        drag.vy = drag.vy * 0.65 + (dy / frames) * 0.35;
      }
      drag.lastX = p.x;
      drag.lastY = p.y;
      drag.at = now;
      requestDraw();
    };
    const leave = () => {
      if (drag) return;
      setHover(-1);
      cursor("default");
    };
    const up = (e: MouseEvent) => {
      const current = drag;
      drag = null;
      if (!current) return;
      // A click opens the node it was pressed on, and only if the release is still over that node.
      const clicked = !current.moved && current.node >= 0 && at(e) === current.node ? current.node : -1;
      setHover(at(e));
      cursor(hover >= 0 ? "pointer" : "default");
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
          drawNow();
          glideFrame = requestAnimationFrame(glide);
        };
        glideFrame = requestAnimationFrame(glide);
      }
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      stopGlide();
      const p = local(e);
      const factor = wheelFactor(e);
      if (e.ctrlKey) zoomNow(factor, p.x, p.y);
      else zoomSmoothly(factor, p.x, p.y);
    };
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(requestDraw);
    resize?.observe(element);
    element.addEventListener("mousedown", down);
    element.addEventListener("mousemove", hoverMove);
    element.addEventListener("mouseleave", leave);
    window.addEventListener("mousemove", dragMove);
    window.addEventListener("mouseup", up);
    element.addEventListener("wheel", wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      stopGlide();
      stopZoom();
      persistLayout();
      sim.current?.stop();
      sim.current = null;
      resize?.disconnect();
      element.removeEventListener("mousedown", down);
      element.removeEventListener("mousemove", hoverMove);
      element.removeEventListener("mouseleave", leave);
      window.removeEventListener("mousemove", dragMove);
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
