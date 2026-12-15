import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import { moveTo, slotAt, type Rect, type TileId } from "./tiles";

/** Pixels the pointer travels before a press becomes a drag (the Mac's `dragThreshold`). */
export const DRAG_THRESHOLD = 6;

export type Drag = { id: TileId; dx: number; dy: number; target: number; outline: Rect };

type Press = { id: TileId; x: number; y: number; active: boolean; slots: Rect[]; origin: Rect; from: number; target: number };

/**
 * Drag any tile to another slot: the lifted tile follows the pointer, the slot it would take is outlined,
 * and on release the new order goes to `onDrop` (the Mac's HomeDashboard reorder; the other tiles stay put until then).
 */
export function useTileDrag(ids: TileId[], onDrop: (next: TileId[]) => void) {
  const grid = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const press = useRef<Press | null>(null);
  const swallowClick = useRef(false);
  const latest = useRef({ ids, onDrop });
  latest.current = { ids, onDrop };
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  const rectOf = (el: Element | null): Rect => {
    const r = el?.getBoundingClientRect();
    return { left: r?.left ?? 0, top: r?.top ?? 0, width: r?.width ?? 0, height: r?.height ?? 0 };
  };

  const begin = useCallback((id: TileId, e: PointerEvent) => {
    if (e.button !== 0) return;
    swallowClick.current = false;
    cleanup.current?.();
    press.current = { id, x: e.clientX, y: e.clientY, active: false, slots: [], origin: { left: 0, top: 0, width: 0, height: 0 }, from: 0, target: 0 };

    const move = (event: globalThis.PointerEvent) => {
      const p = press.current;
      if (!p) return;
      const dx = event.clientX - p.x;
      const dy = event.clientY - p.y;
      if (!p.active) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        const order = latest.current.ids;
        p.slots = order.map((tile) => rectOf(grid.current?.querySelector(`[data-tile="${tile}"]`) ?? null));
        p.from = order.indexOf(p.id);
        p.target = p.from;
        p.origin = rectOf(grid.current);
        p.active = true;
        window.getSelection()?.removeAllRanges();
      }
      p.target = slotAt(event.clientX, event.clientY, p.slots) ?? p.from;
      const slot = p.slots[p.target] ?? p.slots[p.from]!;
      setDrag({ id: p.id, dx, dy, target: p.target, outline: { left: slot.left - p.origin.left, top: slot.top - p.origin.top, width: slot.width, height: slot.height } });
    };
    const end = () => {
      const p = press.current;
      cleanup.current?.();
      press.current = null;
      if (!p?.active) return;
      swallowClick.current = true;
      setTimeout(() => (swallowClick.current = false), 0);
      const next = moveTo(latest.current.ids, p.id, p.target);
      setDrag(null);
      if (next.join() !== latest.current.ids.join()) latest.current.onDrop(next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    cleanup.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      cleanup.current = null;
    };
  }, []);

  const tileProps = (id: TileId) => ({
    "data-tile": id,
    "data-lifted": drag?.id === id ? "" : undefined,
    onPointerDown: (e: PointerEvent) => begin(id, e),
    onClickCapture: (e: MouseEvent) => {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      e.stopPropagation();
      e.preventDefault();
    },
    style: drag?.id === id ? ({ transform: `translate(${drag.dx}px, ${drag.dy}px) scale(1.02)` } as CSSProperties) : undefined,
  });

  return { grid, drag, tileProps };
}
