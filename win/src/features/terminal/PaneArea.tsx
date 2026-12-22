import { useRef, useState } from "react";
import { dropTarget, type Divider, type DropEdge, type Tab } from "./layout";
import { Pane } from "./Pane";
import { useWorkspace } from "./hooks";
import type { TerminalStore } from "./store";
import styles from "./Pane.module.css";

type Props = { store: TerminalStore; tab: Tab; findFor: string | null; onCloseFind: () => void };

const pct = (value: number): string => `${value * 100}%`;

const MODAL = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]';

/** Hovering may take the focus unless it sits in a dialog, in a pane's find bar, or in a text field outside the panes (the tab search, a rename). */
export function mayMoveFocus(area: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return true;
  if (active.closest(MODAL) || active.closest('[role="search"]')) return false;
  if (area?.contains(active)) return true;
  return !(active.isContentEditable || active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement);
}

export function PaneArea({ store, tab, findFor, onCloseFind }: Props) {
  const { workspace } = store;
  useWorkspace(workspace);
  const area = useRef<HTMLDivElement>(null);
  const frames = tab.frames;
  const [moving, setMoving] = useState<{ session: string; over: { session: string; edge: DropEdge } | null } | null>(null);
  const split = Object.keys(frames).length > 1;

  const drag = (divider: Divider, event: React.PointerEvent<HTMLDivElement>) => {
    const box = area.current?.getBoundingClientRect();
    if (!box) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => workspace.resize(divider.path, divider.ratioAt({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height }));
    const stop = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", stop);
      target.removeEventListener("pointercancel", stop);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", stop);
    target.addEventListener("pointercancel", stop);
  };

  // Dragging a pane by its grip: the pane under the pointer shows the edge it would take, and releasing moves it there.
  const grab = (session: string, event: React.PointerEvent<HTMLElement>) => {
    const box = area.current?.getBoundingClientRect();
    if (!box || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const where = (e: PointerEvent) => dropTarget({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height }, frames, session);
    let over = null as ReturnType<typeof where>;
    setMoving({ session, over });
    const move = (e: PointerEvent) => {
      over = where(e);
      setMoving({ session, over });
    };
    const stop = (e: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", stop);
      target.removeEventListener("pointercancel", stop);
      const final = e.type === "pointerup" ? where(e) : null;
      setMoving(null);
      if (final) workspace.movePane(session, final.session, final.edge);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", stop);
    target.addEventListener("pointercancel", stop);
  };

  return (
    <div className={styles.area} ref={area}>
      {tab.sessions
        .filter((id) => frames[id])
        .map((id) => {
          const session = workspace.session(id);
          const rect = frames[id]!;
          if (!session) return null;
          return (
            <div
              key={id}
              className={styles.frame}
              data-moving={moving?.session === id}
              style={{ left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h) }}
              onMouseEnter={(event) => {
                // Focus follows the mouse between panes, as on the Mac: not while a button is held, a pane is dragged or a tab renamed, nor out of a field being typed in.
                if (id === tab.focused || moving || event.buttons !== 0 || workspace.renamingTabId !== null || !mayMoveFocus(area.current)) return;
                workspace.select(id);
              }}
            >
              {split && (
                <span className={styles.grip} role="button" aria-label="Arrastar painel" title="Arrastar painel" onPointerDown={(event) => grab(id, event)}>
                  ⋮⋮
                </span>
              )}
              {moving?.over?.session === id && <span className={styles.dropZone} data-edge={moving.over.edge} aria-hidden />}
              <Pane
                store={store}
                session={session}
                focused={id === tab.focused}
                split={split}
                findOpen={findFor === id}
                onCloseFind={onCloseFind}
                onFocus={() => id !== tab.focused && workspace.select(id)}
              />
            </div>
          );
        })}
      {tab.dividers.map((divider) => {
        const horizontal = divider.axis === "horizontal";
        const at = horizontal ? divider.bounds.x + divider.bounds.w * divider.ratio : divider.bounds.y + divider.bounds.h * divider.ratio;
        const style = horizontal
          ? { left: pct(at), top: pct(divider.bounds.y), height: pct(divider.bounds.h) }
          : { top: pct(at), left: pct(divider.bounds.x), width: pct(divider.bounds.w) };
        return (
          <div
            key={divider.path.join("-") || "root"}
            className={`${styles.divider} ${horizontal ? styles.dividerH : styles.dividerV}`}
            style={style}
            role="separator"
            aria-orientation={horizontal ? "vertical" : "horizontal"}
            onPointerDown={(event) => drag(divider, event)}
          />
        );
      })}
    </div>
  );
}
