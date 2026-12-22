import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { BlockRow, blockText, type BlockActions } from "./BlockRow";
import type { BlockMarks } from "./blockSearch";
import type { CopyKind } from "./blocks";
import type { TerminalSession } from "./session";
import { useSession } from "./hooks";
import styles from "./Pane.module.css";

type Props = {
  session: TerminalSession;
  onNotice: (text: string) => void;
  marks: ReadonlyMap<number, BlockMarks>;
  /** Where the current match is, so the list can bring it into view. */
  reveal: { blockId: number; field: "command" | "output"; line: number; key: number } | null;
  /** Where the typing goes back to once the list lets go of the keyboard. */
  onFocusEditor?: () => void;
};

export function BlockList({ session, onNotice, marks, reveal, onFocusEditor }: Props) {
  const version = useSession(session);
  const scroller = useRef<HTMLDivElement>(null);
  const follows = useRef(true);

  const actions = useMemo<BlockActions>(
    () => ({
      copy: (id: number, kind: CopyKind) => {
        const block = session.blocks.block(id);
        if (!block) return;
        // With several blocks picked the menu acts on all of them, in the order they ran.
        const picked = session.selectedIds.has(id) && session.selectedIds.size > 1 ? session.blocks.blocks.filter((b) => session.selectedIds.has(b.id)) : [block];
        void navigator.clipboard.writeText(picked.map((b) => blockText(b, kind)).join("\n\n"));
      },
      rerun: (id: number) => {
        const decision = session.rerun(id);
        if (!decision.ok) onNotice(decision.refusal);
      },
      scrollTo: (id: number, where: "top" | "end") => {
        const node = scroller.current?.querySelector<HTMLElement>(`[data-block="${id}"]`);
        if (!node || !scroller.current) return;
        follows.current = false;
        scroller.current.scrollTop = where === "top" ? node.offsetTop : node.offsetTop + node.offsetHeight - scroller.current.clientHeight;
      },
      select: (id: number, how) => session.selectBlock(id, how),
      clear: () => session.selectBlock(null),
    }),
    [session, onNotice],
  );

  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && follows.current) node.scrollTop = node.scrollHeight;
  }, [version]);

  const onScroll = useCallback(() => {
    const node = scroller.current;
    if (node) follows.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
  }, []);

  useLayoutEffect(() => {
    const root = scroller.current;
    if (!reveal || !root) return;
    const row = root.querySelector<HTMLElement>(`[data-block="${reveal.blockId}"]`);
    if (!row) return;
    follows.current = false;
    const target = reveal.field === "output" ? (row.querySelector<HTMLElement>(`[data-line="${reveal.line}"]`) ?? row) : row;
    const top = target.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
    if (top < root.scrollTop || top > root.scrollTop + root.clientHeight - 40) root.scrollTop = Math.max(0, top - root.clientHeight / 2);
  }, [reveal]);

  const { blocks, live } = session;
  const selectedIds = session.selectedIds;
  return (
    <div className={styles.blocks} ref={scroller} onScroll={onScroll} data-testid="blocks" tabIndex={-1} style={{ outline: "none" }}
      onKeyDown={(event) => {
        // As on the Mac: Escape in the list drops the block selection and hands the keyboard back to the editor.
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        session.selectBlock(null);
        onFocusEditor?.();
      }}
      onMouseDown={(event) => {
      // A click on the empty part of the list drops the block selection.
      if (event.target === event.currentTarget) session.selectBlock(null);
    }}>
      {blocks.blocks.map((block) => (
        <BlockRow
          key={block.id}
          block={block}
          rev={block.rev}
          selected={selectedIds.has(block.id)}
          live={live && live.id === block.id ? live : null}
          actions={actions}
          marks={marks.get(block.id)}
        />
      ))}
    </div>
  );
}
