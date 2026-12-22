import { useEffect, useState } from "react";
import type { BrainApi } from "./api";
import type { Backlink } from "./types";
import styles from "./Panels.module.css";

/** The Mac lists at most three contexts per note. */
export const CONTEXT_LIMIT = 3;

type Props = { api: BrainApi; path: string; version: string; onOpen: (path: string, line: number) => void };

/** Notes that point here, always expanded: the Mac's side panel opens on this list. */
export function Backlinks({ api, path, version, onOpen }: Props) {
  const [items, setItems] = useState<Backlink[] | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .backlinks(path)
      .then((list) => alive && setItems(list))
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, [api, path, version]);
  return (
    <>
      {items?.length === 0 && <p className={styles.muted}>Nenhuma nota aponta para esta.</p>}
      {items?.map((item) => (
        <div key={item.path} className={styles.backlink}>
          <button type="button" className={styles.linkTitle} onClick={() => onOpen(item.path, item.contexts[0]?.line ?? 0)}>
            {item.title}
          </button>
          {item.contexts.slice(0, CONTEXT_LIMIT).map((c) => (
            <button key={c.line} type="button" className={styles.context} onClick={() => onOpen(item.path, c.line)}>
              {c.text}
            </button>
          ))}
        </div>
      ))}
    </>
  );
}
