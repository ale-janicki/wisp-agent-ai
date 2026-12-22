import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronRightIcon, CommandIcon, FileIcon, FolderIcon } from "../../shell/icons";
import { clampMenuLeft } from "./caret";
import type { Completion } from "./completion";
import styles from "./Pane.module.css";

const ICON: Record<Completion["kind"], ReactNode> = {
  dir: <FolderIcon size={13} />,
  file: <FileIcon size={13} />,
  exec: <ChevronRightIcon size={13} />,
  builtin: <CommandIcon size={13} />,
};

type Props = {
  items: Completion[];
  selected: number;
  header?: string;
  /** Pixels from the editor's left edge to the word being completed; the menu opens there (the Mac's completionAnchor). */
  anchor?: number | null;
  onPick: (index: number) => void;
};

export function CompletionMenu({ items, selected, header, anchor, onPick }: Props) {
  const list = useRef<HTMLUListElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [selected, items]);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    node.style.left = anchor == null ? "" : `${clampMenuLeft(anchor, node.offsetWidth, node.parentElement?.clientWidth ?? 0)}px`;
  });
  return (
    <div ref={box} className={styles.menuList} role="listbox" aria-label={header ?? "Sugestões"}>
      {header && <div className={styles.menuHeader}>{header}</div>}
      <ul ref={list}>
        {items.map((item, i) => (
          <li
            key={`${item.insertText}-${i}`}
            role="option"
            aria-selected={i === selected}
            data-kind={item.kind}
            onMouseDown={(event) => {
              event.preventDefault();
              onPick(i);
            }}
          >
            <span className={styles.menuIcon}>{ICON[item.kind]}</span>
            <span className={styles.menuText}>{item.display}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
