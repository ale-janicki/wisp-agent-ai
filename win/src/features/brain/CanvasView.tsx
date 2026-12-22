import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MinusIcon, PlusIcon } from "../../shell/icons";
import { addNode, bounds, connect, facing, moveNode, newId, placeAt, removeNode, resizeNode, updateNode, zoomAt } from "./canvasOps";
import { PromptDialog } from "./Overlays";
import type { CanvasData, CanvasEdge, CanvasNode } from "./types";
import styles from "./Drawing.module.css";

const PRESET: Record<string, string> = { "1": "#f2555a", "2": "#f5a03d", "3": "#f5d23d", "4": "#5bd66e", "5": "#4cc9d6", "6": "#a98bf0" };
const color = (value?: string) => (value ? (PRESET[value] ?? value) : undefined);
const HANDLE = 14;
const IMAGE_FILE = /\.(png|jpe?g|gif|svg|webp|bmp)$/i;
const REMARK = [remarkGfm];
/** Links inside a card are plain text, as on the Mac: clicking a card opens what the card points to, not what its text links to. */
const CARD_MARKDOWN = { a: ({ children }: { children?: React.ReactNode }) => <span>{children}</span> };

/** A text card shows its Markdown (headings, lists, emphasis, code), not the raw source. */
export function CardMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={REMARK} components={CARD_MARKDOWN}>
      {text}
    </ReactMarkdown>
  );
}

/** A card that points at an image file shows the image; every other file shows its kind and name. */
function FileCard({ node, loadImage }: { node: CanvasNode; loadImage?: (path: string) => Promise<string | null> }) {
  const file = node.file ?? "";
  const image = IMAGE_FILE.test(file);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!image || !loadImage) return;
    let alive = true;
    setFailed(false);
    loadImage(file)
      .then((url) => alive && (url ? setSrc(url) : setFailed(true)))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [file, image, loadImage]);
  if (image && src) return <img className={styles.nodeImage} src={src} alt={file} />;
  return (
    <div className={styles.nodeText}>
      <span className={styles.nodeKind}>{image && !failed ? "Imagem" : "Nota"}</span>
      <strong>{file.slice(file.lastIndexOf("/") + 1)}</strong>
      {node.subpath && <span className={styles.nodeKind}>{node.subpath}</span>}
    </div>
  );
}

type Point = { x: number; y: number };
type View = { x: number; y: number; k: number };
const SIDES = ["top", "right", "bottom", "left"] as const;

function anchor(node: CanvasNode, side: string): Point {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  if (side === "top") return { x: cx, y: node.y };
  if (side === "bottom") return { x: cx, y: node.y + node.height };
  if (side === "left") return { x: node.x, y: cy };
  return { x: node.x + node.width, y: cy };
}

const pull = (point: Point, side: string, amount: number): Point => ({
  x: point.x + (side === "right" ? amount : side === "left" ? -amount : 0),
  y: point.y + (side === "bottom" ? amount : side === "top" ? -amount : 0),
});

const edgeEnds = (edge: CanvasEdge & { fromEnd?: string; toEnd?: string }) => ({ from: edge.fromEnd === "arrow", to: (edge.toEnd ?? "arrow") === "arrow" });

function Edge({ edge, nodes }: { edge: CanvasEdge; nodes: Map<string, CanvasNode> }) {
  const from = nodes.get(edge.fromNode);
  const to = nodes.get(edge.toNode);
  if (!from || !to) return null;
  const fromSide = SIDES.includes(edge.fromSide as (typeof SIDES)[number]) ? edge.fromSide! : facing(from, to);
  const toSide = SIDES.includes(edge.toSide as (typeof SIDES)[number]) ? edge.toSide! : facing(to, from);
  const a = anchor(from, fromSide);
  const b = anchor(to, toSide);
  const reach = Math.max(40, Math.hypot(b.x - a.x, b.y - a.y) / 3);
  const c1 = pull(a, fromSide, reach);
  const c2 = pull(b, toSide, reach);
  const stroke = color(edge.color) ?? "var(--text-secondary)";
  const ends = edgeEnds(edge);
  const mid = { x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 };
  return (
    <g>
      <path
        d={`M${a.x},${a.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${b.x},${b.y}`}
        fill="none"
        stroke={stroke}
        strokeWidth={2}
        markerEnd={ends.to ? "url(#arrow)" : undefined}
        markerStart={ends.from ? "url(#arrow)" : undefined}
      />
      {edge.label && (
        <g>
          <rect x={mid.x - edge.label.length * 3.6 - 6} y={mid.y - 11} width={edge.label.length * 7.2 + 12} height={20} rx={6} fill="var(--surface-hi)" />
          <text x={mid.x} y={mid.y + 4} fill="var(--text-primary)" fontSize={13} textAnchor="middle">
            {edge.label}
          </text>
        </g>
      )}
    </g>
  );
}

function ResizeHandle({ node, onStart }: { node: CanvasNode; onStart: (e: React.MouseEvent) => void }) {
  return (
    <rect data-handle x={node.x + node.width - HANDLE} y={node.y + node.height - HANDLE} width={HANDLE} height={HANDLE} fill="var(--accent)" style={{ cursor: "nwse-resize" }} onMouseDown={onStart} />
  );
}

type Props = {
  data: CanvasData;
  editing?: boolean;
  onChange?: (next: CanvasData) => void;
  onOpenNote: (target: string) => void;
  onExternal?: (url: string) => void;
  /** Turns what the user typed into a vault path for a note card; null when no note matches. */
  resolveNote?: (name: string) => Promise<string | null>;
  /** Reads an image of the vault as a data URL (file cards that point at images). */
  loadImage?: (path: string) => Promise<string | null>;
};

type Drag = { kind: "pan"; last: Point } | { kind: "node"; id: string; origin: Point; base: CanvasData } | { kind: "resize"; id: string; origin: Point; base: CanvasData };
type Ask = { kind: "file" | "link" | "group" | "rename"; title: string; label: string; id?: string; initial?: string } | null;

export function CanvasView({ data, editing = false, onChange, onOpenNote, onExternal, resolveNote, loadImage }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [selected, setSelected] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const fitted = useRef(false);
  const nodes = useMemo(() => new Map(data.nodes.map((n) => [n.id, n])), [data]);
  const mutable = editing && !!onChange;

  const fit = () => {
    const box = host.current;
    const found = bounds(data);
    if (!box || !found) return setView({ x: 0, y: 0, k: 1 });
    const k = Math.min(box.clientWidth / (found.maxX - found.minX + 80), box.clientHeight / (found.maxY - found.minY + 80), 2) || 1;
    setView({ k, x: box.clientWidth / 2 - ((found.minX + found.maxX) / 2) * k, y: box.clientHeight / 2 - ((found.minY + found.maxY) / 2) * k });
  };

  useEffect(() => {
    if (fitted.current || data.nodes.length === 0) return;
    fitted.current = true;
    fit();
  }, [data]);

  useEffect(() => {
    if (!editing) {
      setSelected(null);
      setConnecting(null);
      setTyping(null);
    }
  }, [editing]);

  const center = (): Point => {
    const box = host.current;
    return { x: ((box?.clientWidth ?? 0) / 2 - view.x) / view.k, y: ((box?.clientHeight ?? 0) / 2 - view.y) / view.k };
  };

  const put = (type: CanvasNode["type"], extra: Partial<CanvasNode>) => {
    if (!onChange) return;
    const node = { id: newId(), type, ...placeAt(type, center()), ...extra } as CanvasNode;
    onChange(addNode(data, node));
    setSelected(node.id);
    if (type === "text") setTyping(node.id);
  };

  const submitAsk = async (value: string) => {
    const kind = ask?.kind;
    const renamed = ask?.id;
    setAsk(null);
    setProblem(null);
    const text = value.trim();
    if (kind === "rename" && renamed) return onChange?.(updateNode(data, renamed, { label: text }));
    if (kind === "group") return put("group", { label: text || "Grupo" });
    if (kind === "link") return put("link", { url: /^https?:\/\//i.test(text) ? text : `https://${text}` });
    const path = text && resolveNote ? await resolveNote(text).catch(() => null) : null;
    if (path) put("file", { file: path });
    else setProblem(`Não achei a nota “${text}”.`);
  };

  const remove = () => {
    if (!selected || !onChange) return;
    onChange(removeNode(data, selected));
    setSelected(null);
    setConnecting(null);
  };

  const local = (e: { clientX: number; clientY: number }): Point => {
    const rect = host.current?.getBoundingClientRect();
    return { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
  };

  const pressNode = (e: React.MouseEvent, node: CanvasNode) => {
    if (!mutable || typing === node.id) return;
    e.stopPropagation();
    if (connecting && connecting !== node.id) {
      onChange!(connect(data, connecting, node.id));
      setConnecting(null);
      setSelected(node.id);
      return;
    }
    setSelected(node.id);
    drag.current = { kind: "node", id: node.id, origin: { x: e.clientX, y: e.clientY }, base: data };
  };

  const startResize = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    drag.current = { kind: "resize", id, origin: { x: e.clientX, y: e.clientY }, base: data };
  };

  const open = (node: CanvasNode) => {
    if (node.type === "file" && node.file) onOpenNote(`${node.file}${node.subpath ?? ""}`);
    else if (node.type === "link" && node.url && /^https?:/i.test(node.url)) (onExternal ?? ((url: string) => window.open(url, "_blank", "noopener")))(node.url);
  };

  const onMove = (e: React.MouseEvent) => {
    const current = drag.current;
    if (!current) return;
    if (current.kind === "pan") {
      const dx = e.clientX - current.last.x;
      const dy = e.clientY - current.last.y;
      drag.current = { kind: "pan", last: { x: e.clientX, y: e.clientY } };
      return setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
    }
    const dx = (e.clientX - current.origin.x) / view.k;
    const dy = (e.clientY - current.origin.y) / view.k;
    if (current.kind === "node") onChange?.(moveNode(current.base, current.id, dx, dy));
    else {
      const node = current.base.nodes.find((n) => n.id === current.id);
      if (node) onChange?.(resizeNode(current.base, current.id, node.width + dx, node.height + dy));
    }
  };

  const cards = data.nodes.filter((n) => n.type !== "group");
  return (
    <div className={styles.canvasWrap}>
      <div className={styles.canvasTools}>
        {mutable && (
          <>
            <button type="button" onClick={() => put("text", { text: "" })}>
              + Texto
            </button>
            <button type="button" onClick={() => setAsk({ kind: "file", title: "Adicionar nota", label: "Nome da nota" })}>
              + Nota
            </button>
            <button type="button" onClick={() => setAsk({ kind: "link", title: "Adicionar link", label: "Endereço (https://…)" })}>
              + Link
            </button>
            <button type="button" onClick={() => setAsk({ kind: "group", title: "Adicionar grupo", label: "Nome do grupo" })}>
              + Grupo
            </button>
            <button type="button" aria-pressed={connecting !== null} disabled={!selected && connecting === null} onClick={() => setConnecting(connecting ? null : selected)}>
              {connecting ? "Escolha o destino…" : "Conectar"}
            </button>
            <button type="button" disabled={!selected} onClick={remove}>
              Apagar
            </button>
          </>
        )}
        <button type="button" onClick={() => setView((v) => zoomAt(v, 1.2, { x: (host.current?.clientWidth ?? 0) / 2, y: (host.current?.clientHeight ?? 0) / 2 }))} aria-label="Ampliar">
          <PlusIcon size={14} />
        </button>
        <button type="button" onClick={() => setView((v) => zoomAt(v, 1 / 1.2, { x: (host.current?.clientWidth ?? 0) / 2, y: (host.current?.clientHeight ?? 0) / 2 }))} aria-label="Reduzir">
          <MinusIcon size={14} />
        </button>
        <button type="button" onClick={fit}>
          Ajustar
        </button>
      </div>
      {problem && <span className={styles.note}>{problem}</span>}
      <div
        ref={host}
        className={styles.canvas}
        tabIndex={0}
        onKeyDown={(e) => {
          if (typing || !mutable) return;
          if ((e.key === "Delete" || e.key === "Backspace") && selected) {
            e.preventDefault();
            remove();
          } else if (e.key === "Escape") setConnecting(null);
        }}
        onMouseDown={(e) => {
          drag.current = { kind: "pan", last: { x: e.clientX, y: e.clientY } };
          setSelected(null);
          setConnecting(null);
          host.current?.focus();
        }}
        onMouseMove={onMove}
        onMouseUp={() => (drag.current = null)}
        onMouseLeave={() => (drag.current = null)}
        onWheel={(e) => {
          const at = local(e);
          if (e.ctrlKey || e.metaKey) setView((v) => zoomAt(v, Math.exp(-e.deltaY * 0.01), at));
          else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
        }}
      >
        <svg width="100%" height="100%" role="img" aria-label="Canvas">
          <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill="var(--text-secondary)" />
            </marker>
          </defs>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {data.nodes
              .filter((n) => n.type === "group")
              .map((n) => (
                <g key={n.id} onMouseDown={(e) => pressNode(e, n)} onDoubleClick={() => mutable && setAsk({ kind: "rename", id: n.id, initial: n.label ?? "", title: "Nome do grupo", label: "Nome do grupo" })}>
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.width}
                    height={n.height}
                    rx={12}
                    fill="var(--highlight)"
                    stroke={selected === n.id ? "var(--accent)" : (color(n.color) ?? "var(--text-tertiary)")}
                    strokeDasharray={selected === n.id ? undefined : "6 4"}
                    strokeWidth={selected === n.id ? 2 : 1}
                  />
                  {n.label && (
                    <text x={n.x + 10} y={n.y + 20} fill="var(--text-secondary)" fontSize={14}>
                      {n.label}
                    </text>
                  )}
                  {mutable && selected === n.id && <ResizeHandle node={n} onStart={(e) => startResize(e, n.id)} />}
                </g>
              ))}
            {data.edges.map((e) => (
              <Edge key={e.id} edge={e} nodes={nodes} />
            ))}
            {cards.map((n) => {
              const target = n.type === "file" ? `${n.file ?? ""}${n.subpath ?? ""}` : null;
              const isSelected = selected === n.id;
              return (
                <g
                  key={n.id}
                  style={{ cursor: mutable ? "move" : target || n.type === "link" ? "pointer" : "default" }}
                  onMouseDown={(e) => pressNode(e, n)}
                  onClick={() => !mutable && open(n)}
                  onDoubleClick={() => (mutable ? (n.type === "text" ? setTyping(n.id) : open(n)) : undefined)}
                >
                  <rect x={n.x} y={n.y} width={n.width} height={n.height} rx={10} fill="var(--surface-hi)" stroke={isSelected ? "var(--accent)" : (color(n.color) ?? "var(--text-tertiary)")} strokeWidth={isSelected || connecting === n.id ? 3 : 2} />
                  <foreignObject x={n.x + 8} y={n.y + 6} width={Math.max(0, n.width - 16)} height={Math.max(0, n.height - 12)}>
                    {typing === n.id ? (
                      <textarea
                        className={styles.nodeEdit}
                        autoFocus
                        defaultValue={n.text ?? ""}
                        aria-label="Texto do cartão"
                        onMouseDown={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
                        onBlur={(e) => {
                          onChange?.(updateNode(data, n.id, { text: e.target.value }));
                          setTyping(null);
                        }}
                      />
                    ) : (
                      n.type === "text" ? (
                        <div className={`${styles.nodeText} ${styles.nodeMarkdown}`}>
                          <CardMarkdown text={n.text ?? ""} />
                        </div>
                      ) : n.type === "file" ? (
                        <FileCard node={n} loadImage={loadImage} />
                      ) : (
                        <div className={styles.nodeText}>
                          <span className={styles.nodeKind}>Link</span>
                          <span className={styles.nodeLink}>{n.url}</span>
                        </div>
                      )
                    )}
                  </foreignObject>
                  {mutable && isSelected && (
                    <ResizeHandle node={n} onStart={(e) => startResize(e, n.id)} />
                  )}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      {ask && <PromptDialog title={ask.title} label={ask.label} initial={ask.initial} confirm={ask.kind === "rename" ? "Salvar" : "Adicionar"} onSubmit={(value) => void submitAsk(value)} onClose={() => setAsk(null)} />}
    </div>
  );
}
