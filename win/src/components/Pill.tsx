import { useEffect, useRef, useState, type PointerEvent } from "react";
import { dropPill, movePill } from "../shell/bridge";
import { WispAvatar } from "./WispAvatar";
import styles from "./Pill.module.css";

export type PillTone = "idle" | "busy" | "attention" | "error";

const DRAG_THRESHOLD_PX = 4;

export type Recording = "recording" | "paused";

type Props = {
  /** What the pill says to a screen reader; also its band text when no `text` is given and the tone is not idle. */
  label: string;
  tone: PillTone;
  /** The line the band shows while active (the current step, a result, a failure). */
  text?: string | null;
  /** The persona picture; the drawn mascot when absent. */
  avatarUrl?: string | null;
  /** Counts up with every new notice: each arrival makes the outline glow once. */
  arrivals?: number;
  /** Music is playing: three bars on the right. */
  playing?: boolean;
  /** A meeting is being recorded. */
  recording?: Recording | null;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onDragStart: () => void;
  onClick: () => void;
  /** Full text of what the label shows when it is cut short, e.g. a notice. */
  hint?: string;
};

type Press = { startX: number; grab: number; active: boolean; frame: number | null };

export function Pill({ label, tone, text, avatarUrl, arrivals = 0, playing = false, recording = null, hint, onMouseEnter, onMouseLeave, onDragStart, onClick }: Props) {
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

  const line = text === undefined ? (tone === "idle" ? null : label) : text;
  const classes = [styles.pill, dragging && styles.dragging, arrivals > 0 && (arrivals % 2 === 0 ? styles.glowA : styles.glowB)].filter(Boolean).join(" ");

  return (
    <button
      type="button"
      className={classes}
      aria-label={text || label}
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
      <WispAvatar size={16} busy={tone === "busy"} imageUrl={avatarUrl ?? undefined} />
      {tone !== "idle" && <span className={`${styles.dot} ${styles[tone]}`} aria-hidden />}
      {line && <span className={styles.label}>{line}</span>}
      {recording && <span className={`${styles.rec} ${recording === "paused" ? styles.paused : ""}`} role="img" aria-label={recording === "paused" ? "Gravação pausada" : "Gravando"} />}
      {playing && (
        <span className={styles.bars} role="img" aria-label="Tocando música">
          <i />
          <i />
          <i />
        </span>
      )}
    </button>
  );
}
