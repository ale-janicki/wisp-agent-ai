import { useEffect, useRef, useState, type PointerEvent } from "react";
import { dropPill, movePill } from "../shell/bridge";
import { WispAvatar } from "./WispAvatar";
import styles from "./Pill.module.css";

export type PillTone = "idle" | "busy" | "attention" | "error";

const DRAG_THRESHOLD_PX = 4;

type Props = {
  label: string;
  tone: PillTone;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onDragStart: () => void;
  onClick: () => void;
  /** Full text of what the label shows when it is cut short, e.g. a notice. */
  hint?: string;
  /** A second button beside the pill, e.g. Entrar on a meeting notice. */
  action?: { label: string; onClick: () => void };
};

type Press = { startX: number; grab: number; active: boolean; frame: number | null };

export function Pill({ label, tone, hint, action, onMouseEnter, onMouseLeave, onDragStart, onClick }: Props) {
  const press = useRef<Press | null>(null);
  const dragged = useRef(false);
  const [dragging, setDragging] = useState(false);

  useEffect(
    () => () => {
      const p = press.current;
      press.current = null;
      if (!p) return;
      if (p.frame !== null) cancelAnimationFrame(p.frame);
      if (p.active) dropPill().catch(() => {});
    },
    [],
  );

  const flush = (p: Press) => {
    p.frame = null;
    movePill(p.grab).catch(() => {});
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragged.current = false;
    onDragStart();
    press.current = { startX: e.screenX, grab: e.clientX, active: false, frame: null };
  };

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (!p) return;
    if (e.buttons === 0) {
      endPress(e);
      return;
    }
    if (!p.active) {
      if (Math.abs(e.screenX - p.startX) <= DRAG_THRESHOLD_PX) return;
      p.active = true;
      dragged.current = true;
      setDragging(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    if (p.frame === null) p.frame = requestAnimationFrame(() => flush(p));
  };

  const endPress = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    press.current = null;
    if (!p?.active) return;
    if (p.frame !== null) {
      cancelAnimationFrame(p.frame);
      flush(p);
    }
    setDragging(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    dropPill().catch(() => {});
  };

  const handleClick = () => {
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    onClick();
  };

  const button = (
    <button
      type="button"
      className={dragging ? `${styles.pill} ${styles.dragging}` : styles.pill}
      aria-label={label}
      title={hint ?? "Arraste para mover"}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPress}
      onPointerCancel={endPress}
      onLostPointerCapture={endPress}
      onClick={handleClick}
    >
      <WispAvatar size={16} busy={tone === "busy"} />
      {tone !== "idle" && <span className={`${styles.dot} ${styles[tone]}`} aria-hidden />}
      {tone !== "idle" && <span className={styles.label}>{label}</span>}
    </button>
  );
  if (!action) return button;
  return (
    <div className={styles.row}>
      {button}
      <button type="button" className={styles.action} onClick={action.onClick}>
        {action.label}
      </button>
    </div>
  );
}
