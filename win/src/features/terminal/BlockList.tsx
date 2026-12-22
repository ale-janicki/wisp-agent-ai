import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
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

/** From this many blocks on, the ones far from the screen are not in the DOM (the Mac's table only builds the rows in view). */
export const VIRTUAL_BLOCKS_FROM = 40;
/** How far above and below the visible area a block is still drawn. */
const BLOCK_MARGIN_PX = 1500;
/** A guess for a block that was never drawn: its header and prompt, plus its lines at the output's line height. */
const BLOCK_HEAD_PX = 48;
const OUTPUT_LINE_PX = 12 * 1.4;

type SlotProps = { id: number; root: RefObject<HTMLElement | null>; virtual: boolean; pinned: boolean; estimate: number; children: ReactNode };

/**
 * One block of the list. Away from the screen it is an empty box of the height it last had, so a long session is never
 * thousands of rows of nodes; the block is drawn while it is within BLOCK_MARGIN_PX of the list's viewport, or when it is
 * pinned (the running or last block, the one holding the current search match).
 */
function Slot({ id, root, virtual, pinned, estimate, children }: SlotProps) {
  const box = useRef<HTMLDivElement>(null);
  const height = useRef<number | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = box.current;
    if (!virtual || !node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last) setNear(last.isIntersecting);
      },
      { root: root.current, rootMargin: `${BLOCK_MARGIN_PX}px 0px` },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [virtual, root]);
  const drawn = !virtual || near || pinned || typeof IntersectionObserver === "undefined";
  useLayoutEffect(() => {
    if (drawn && box.current) height.current = box.current.offsetHeight;
  });
  return (
    <div ref={box} data-slot data-block={drawn ? undefined : id} data-drawn={drawn} style={drawn ? { flex: "none" } : { flex: "none", height: height.current ?? estimate }}>
      {drawn && children}
    </div>
  );
}

const estimateHeight = (lines: number): number => BLOCK_HEAD_PX + lines * OUTPUT_LINE_PX;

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
  const virtual = blocks.blocks.length > VIRTUAL_BLOCKS_FROM;
  return (
    <div className={styles.blocks} ref={scroller} onScroll={onScroll} data-testid="blocks" tabIndex={-1} style={{ outline: "none" }}
      onKeyDown={(event) => {
        // As on the Mac (Command+C in the list): the selected blocks as command and output, unless text of an output is selected, which copies as text.
        if (event.key.toLowerCase() === "c" && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && !event.defaultPrevented) {
          if ((window.getSelection()?.toString() ?? "") !== "" || session.selectedBlockId === null) return;
          event.preventDefault();
          actions.copy(session.selectedBlockId, "commandAndOutput");
          return;
        }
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
      {blocks.blocks.map((block, index) => (
        <Slot
          key={block.id}
          id={block.id}
          root={scroller}
          virtual={virtual}
          pinned={index === blocks.blocks.length - 1 || block.status.kind === "running" || reveal?.blockId === block.id}
          estimate={estimateHeight(block.output?.length ?? 0)}
        >
          <BlockRow
            block={block}
            rev={block.rev}
            selected={selectedIds.has(block.id)}
            live={live && live.id === block.id ? live : null}
            actions={actions}
            marks={marks.get(block.id)}
          />
        </Slot>
      ))}
    </div>
  );
}
