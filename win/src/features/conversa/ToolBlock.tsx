import { useState } from "react";
import { ChevronRightIcon } from "../../shell/icons";
import type { ToolEntry } from "../../state/chat";
import { pretty } from "./format";
import styles from "./ToolBlock.module.css";

export function ToolBlock({ entry }: { entry: ToolEntry }) {
  const [open, setOpen] = useState(false);
  const { use, result } = entry;
  const failed = result?.is_error === true;
  const state = !result ? "rodando" : failed ? "erro" : "ok";
  return (
    <div className={styles.tool}>
      <button type="button" className={styles.head} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`${styles.dot} ${failed ? styles.err : result ? styles.ok : styles.busy}`} aria-hidden />
        <span className={styles.name}>{use.name}</span>
        <span className={styles.state}>{state}</span>
        <span className={`${styles.chevron} ${open ? styles.open : ""}`} aria-hidden>
          <ChevronRightIcon size={12} />
        </span>
      </button>
      {open && (
        <div className={styles.body}>
          <div className={styles.cap}>entrada</div>
          <pre>{pretty(use.input)}</pre>
          {result && (
            <>
              <div className={styles.cap}>resultado</div>
              <pre>{pretty(result.content)}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** One collapsible line for a whole run of tool calls, like the Mac's "ferramentas · N". */
export function ToolsGroup({ entries }: { entries: ToolEntry[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.group}>
      <button type="button" className={styles.groupHead} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>ferramentas · {entries.length}</span>
        <span className={`${styles.chevron} ${open ? styles.open : ""}`} aria-hidden>
          <ChevronRightIcon size={10} />
        </span>
      </button>
      {open && (
        <div className={styles.groupBody}>
          {entries.map((entry) => (
            <ToolBlock key={entry.use.id} entry={entry} />
          ))}
        </div>
      )}
    </div>
  );
}
