import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon, CloseIcon, InfoIcon, MoreIcon, SpinnerIcon } from "../../shell/icons";
import { blockDuration, copyText, type CopyKind, type TerminalBlock } from "./blocks";
import { plainText } from "./capture";
import type { BlockMarks, Mark } from "./blockSearch";
import type { StyledLine } from "./styled";
import { cssFor, StyledLines } from "./StyledLines";
import styles from "./Pane.module.css";

export type BlockActions = {
  copy: (id: number, kind: CopyKind) => void;
  rerun: (id: number) => void;
  scrollTo: (id: number, where: "top" | "end") => void;
  select: (id: number, how: "replace" | "toggle" | "range") => void;
  clear: () => void;
};

type Props = {
  block: TerminalBlock;
  rev: number;
  selected: boolean;
  live: { lines: StyledLine[]; hidden: number } | null;
  actions: BlockActions;
  marks?: BlockMarks;
};

/** The command text with the search matches painted. */
function markedCommand(text: string, marks: readonly Mark[]): ReactNode {
  if (marks.length === 0) return text;
  const nodes: ReactNode[] = [];
  let at = 0;
  for (const mark of marks) {
    if (mark.start > at) nodes.push(text.slice(at, mark.start));
    nodes.push(
      <mark key={mark.start} className={mark.current ? styles.markCurrent : styles.mark} data-mark={mark.current ? "current" : "match"}>
        {text.slice(mark.start, mark.end)}
      </mark>,
    );
    at = mark.end;
  }
  nodes.push(text.slice(at));
  return nodes;
}

function glyph(block: TerminalBlock): { icon: ReactNode; label: string; className: string } {
  switch (block.status.kind) {
    case "running": return { icon: <SpinnerIcon size={13} />, label: "Em execução", className: styles.running! };
    case "finished": return block.status.code === 0 ? { icon: <CheckIcon size={13} />, label: "Terminou", className: styles.ok! } : { icon: <CloseIcon size={13} />, label: `Falhou (código ${block.status.code})`, className: styles.fail! };
    case "lost": return { icon: <InfoIcon size={13} />, label: "Sem código de saída", className: styles.lost! };
  }
}

function caption(block: TerminalBlock): string | null {
  if (block.status.kind === "running") return block.interrupted ? "interrompendo…" : null;
  const seconds = block.finishedAt === null ? null : blockDuration((block.finishedAt - block.startedAt) / 1000);
  return block.interrupted ? [seconds, "interrompido"].filter(Boolean).join(" · ") : seconds;
}

export const BlockRow = memo(function BlockRow({ block, selected, live, actions, marks }: Props) {
  const [menu, setMenu] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [menu]);

  const g = glyph(block);
  const lines: readonly StyledLine[] = block.status.kind === "running" ? (live?.lines ?? []) : (block.output ?? []);
  const hidden = block.status.kind === "running" ? (live?.hidden ?? 0) : block.dropped;
  const failed = block.status.kind === "finished" && block.status.code !== 0;
  const cap = caption(block);
  const command = block.command.replace(/\n+$/, "");
  const act = (run: () => void) => () => {
    setMenu(false);
    run();
  };

  return (
    <article className={styles.block} data-selected={selected} data-status={block.status.kind} data-failed={failed} data-block={block.id}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!selected) actions.select(block.id, "replace");
        const box = event.currentTarget.getBoundingClientRect();
        setAt({ x: event.clientX - box.left, y: event.clientY - box.top });
        setMenu(true);
      }}
      onMouseUp={(event) => {
        // Selecting text of the output copies it at once and drops the block selection.
        const picked = window.getSelection()?.toString() ?? "";
        if (picked && (event.target as HTMLElement).closest("[data-output]")) {
          void navigator.clipboard.writeText(picked);
          actions.clear();
        }
      }}
      onMouseDown={(event) => {
        const multi = event.shiftKey || event.ctrlKey;
        if (multi) event.preventDefault();
        actions.select(block.id, event.shiftKey ? "range" : event.ctrlKey ? "toggle" : "replace");
      }}>
      {block.prompt.length > 0 && (
        // The prompt the shell drew before the command, dimmed above it as on the Mac.
        <div data-prompt style={{ opacity: 0.75, margin: "0 0 2px", fontFamily: "var(--font-mono)", fontSize: 11, lineHeight: 1.4, userSelect: "text" }}>
          {block.prompt.map((line, i) => (
            <div key={i} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", minHeight: "1.4em" }}>
              {line.runs.length === 0 ? line.text : line.runs.map((run, r) => (
                <span key={r} style={cssFor(run.style)}>{line.text.slice(run.start, run.end)}</span>
              ))}
            </div>
          ))}
        </div>
      )}
      <header className={styles.blockHead}>
        <code className={styles.command}>{command ? markedCommand(command, marks?.command ?? []) : "(sem comando)"}</code>
        {cap && <span className={styles.caption}>{cap}</span>}
        {/* The status sits at the right of the command, after the time it took (the Mac's row). */}
        <span className={`${styles.glyph} ${g.className}`} title={g.label} aria-label={g.label} data-glyph>
          {g.icon}
        </span>
        <button type="button" className={styles.menuButton} aria-label="Ações do bloco" aria-expanded={menu} onClick={() => {
          setAt(null);
          setMenu((v) => !v);
        }}>
          <MoreIcon size={14} />
        </button>
        {menu && (
          <div className={styles.menu} role="menu" ref={menuRef} style={at ? { top: at.y, left: at.x, right: "auto" } : undefined}>
            <button type="button" role="menuitem" onClick={act(() => actions.copy(block.id, "command"))}>Copiar comando</button>
            <button type="button" role="menuitem" onClick={act(() => actions.copy(block.id, "output"))}>Copiar saída</button>
            <button type="button" role="menuitem" onClick={act(() => actions.copy(block.id, "commandAndOutput"))}>Copiar comando e saída</button>
            <hr />
            <button type="button" role="menuitem" onClick={act(() => actions.rerun(block.id))}>Executar de novo</button>
            <hr />
            <button type="button" role="menuitem" onClick={act(() => actions.scrollTo(block.id, "top"))}>Ir para o topo do bloco</button>
            <button type="button" role="menuitem" onClick={act(() => actions.scrollTo(block.id, "end"))}>Ir para o fim do bloco</button>
          </div>
        )}
      </header>
      {hidden > 0 && <div className={styles.hidden}>{block.status.kind === "running" ? `… ${hidden} linhas acima` : `${hidden} linhas anteriores omitidas`}</div>}
      {lines.length > 0 && (
        <div className={styles.output} data-output>
          <StyledLines lines={lines} marks={marks?.output} />
        </div>
      )}
    </article>
  );
});

export const blockText = (block: TerminalBlock, kind: CopyKind): string => copyText(kind, block.command, plainText(block.output ?? []));
