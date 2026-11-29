import { useEffect, useRef, useState, type MouseEvent } from "react";
import styles from "./ContextMenu.module.css";

export type MenuItem = { label: string; onSelect: () => void; danger?: boolean; disabled?: boolean };
export type MenuAnchor = { x: number; y: number };

/** Right-click handler plus the menu to render: `const menu = useContextMenu(() => items)`. */
export function useContextMenu(items: () => MenuItem[]) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  return {
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setAnchor({ x: e.clientX, y: e.clientY });
    },
    menu: anchor ? <ContextMenu anchor={anchor} items={items()} onClose={() => setAnchor(null)} /> : null,
  };
}

export function ContextMenu({ anchor, items, onClose }: { anchor: MenuAnchor; items: MenuItem[]; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState(anchor);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPlace({
      x: Math.max(4, Math.min(anchor.x, window.innerWidth - width - 4)),
      y: Math.max(4, Math.min(anchor.y, window.innerHeight - height - 4)),
    });
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [anchor]);

  useEffect(() => {
    const away = (e: Event) => {
      if (e.target instanceof Node && box.current?.contains(e.target)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("contextmenu", away, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("contextmenu", away, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <div ref={box} className={styles.menu} role="menu" style={{ left: place.x, top: place.y }}>
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={`${styles.item} ${item.danger ? styles.danger : ""}`}
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
