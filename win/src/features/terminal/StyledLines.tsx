import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Mark } from "./blockSearch";
import { paletteColor, TERMINAL_BACKGROUND, TERMINAL_FOREGROUND } from "./palette";
import type { CellStyle, StyledLine, TermColor } from "./styled";
import styles from "./StyledLines.module.css";

const resolve = (color: TermColor, fallback: string): string => (color === null ? fallback : typeof color === "number" ? paletteColor(color) : color);

export function cssFor(style: CellStyle): CSSProperties {
  let fg = resolve(style.fg, TERMINAL_FOREGROUND);
  let bg = style.bg === null ? undefined : resolve(style.bg, TERMINAL_BACKGROUND);
  if (style.inverse) {
    const swapped = fg;
    fg = bg ?? TERMINAL_BACKGROUND;
    bg = swapped;
  }
  const css: CSSProperties = {};
  if (style.fg !== null || style.inverse) css.color = fg;
  if (bg !== undefined) css.backgroundColor = bg;
  if (style.bold) css.fontWeight = 700;
  if (style.dim) css.opacity = 0.6;
  if (style.italic) css.fontStyle = "italic";
  const decorations = [style.underline ? "underline" : "", style.strike ? "line-through" : ""].filter(Boolean).join(" ");
  if (decorations) css.textDecoration = decorations;
  return css;
}

const isDefault = (style: CellStyle): boolean => Object.keys(cssFor(style)).length === 0;

/** The matches of a search in the lines of one output, by line number. */
export type LineMarks = ReadonlyMap<number, readonly Mark[]>;

/** The line's text cut wherever its colours change or a match starts or ends. */
function pieces(line: StyledLine, marks: readonly Mark[]): ReactNode[] {
  const cuts = new Set<number>([0, line.text.length]);
  for (const run of line.runs) {
    cuts.add(run.start);
    cuts.add(run.end);
  }
  for (const mark of marks) {
    cuts.add(Math.max(0, mark.start));
    cuts.add(Math.min(line.text.length, mark.end));
  }
  const points = [...cuts].filter((p) => p >= 0 && p <= line.text.length).sort((a, b) => a - b);
  const nodes: ReactNode[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const start = points[i]!;
    const end = points[i + 1]!;
    const run = line.runs.find((r) => r.start <= start && end <= r.end);
    const mark = marks.find((m) => m.start <= start && end <= m.end);
    const css = run && !isDefault(run.style) ? cssFor(run.style) : undefined;
    const text = line.text.slice(start, end);
    if (!css && !mark) nodes.push(text);
    else
      nodes.push(
        <span key={start} style={css} className={mark ? (mark.current ? styles.markCurrent : styles.mark) : undefined} data-mark={mark ? (mark.current ? "current" : "match") : undefined}>
          {text}
        </span>,
      );
  }
  return nodes;
}

const Line = memo(function Line({ line, index, marks }: { line: StyledLine; index: number; marks: readonly Mark[] | undefined }) {
  if (line.text === "") return <div className={styles.line} data-line={index}>{"​"}</div>;
  if (!marks && line.runs.length === 0) return <div className={styles.line} data-line={index}>{line.text}</div>;
  if (!marks) {
    return (
      <div className={styles.line} data-line={index}>
        {line.runs.map((run, i) =>
          isDefault(run.style) ? line.text.slice(run.start, run.end) : (
            <span key={i} style={cssFor(run.style)}>
              {line.text.slice(run.start, run.end)}
            </span>
          ),
        )}
      </div>
    );
  }
  return <div className={styles.line} data-line={index}>{pieces(line, marks)}</div>;
});

export const CHUNK_LINES = 200;
/** From this many lines on, the chunks away from the screen are not in the DOM at all. */
export const VIRTUAL_FROM = 1_000;
/** How far above and below the visible area a chunk is already drawn. */
const MARGIN_PX = 1200;
/** A guess for a chunk that was never drawn: its line count at the output's line height. */
const LINE_PX = 12 * 1.4;

type ChunkProps = { lines: readonly StyledLine[]; from: number; to: number; marks: LineMarks | undefined; pinned: boolean; virtual: boolean };

function ChunkBody({ lines, from, to, marks }: Pick<ChunkProps, "lines" | "from" | "to" | "marks">) {
  const rows: ReactNode[] = [];
  for (let i = from; i < to; i++) rows.push(<Line key={i} line={lines[i]!} index={i} marks={marks?.get(i)} />);
  return <>{rows}</>;
}

/**
 * One slice of a long output. Away from the screen it is an empty box of the height it last had, so a hundred
 * thousand lines are never a hundred thousand nodes; it is drawn while it is within MARGIN_PX of the viewport (or
 * holds the current search match).
 */
function VirtualChunk(props: ChunkProps) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const height = useRef<number | null>(null);
  const width = useRef<number | null>(null);
  const [, redraw] = useState(0);
  // A height measured at another width is wrong (lines wrap differently): forget it when the width changes.
  useEffect(() => {
    const node = box.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (width.current !== null && next !== width.current) {
        height.current = null;
        redraw((n) => n + 1);
      }
      width.current = next;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const node = box.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => setNear(entries.some((entry) => entry.isIntersecting)), { rootMargin: `${MARGIN_PX}px 0px` });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const drawn = near || props.pinned || typeof IntersectionObserver === "undefined";
  useLayoutEffect(() => {
    if (drawn && box.current) height.current = box.current.offsetHeight;
  });
  return (
    <div ref={box} className={styles.chunk} data-chunk={props.from / CHUNK_LINES} data-drawn={drawn} style={drawn ? undefined : { height: height.current ?? (props.to - props.from) * LINE_PX }}>
      {drawn && <ChunkBody {...props} />}
    </div>
  );
}

// A chunk that holds the same lines as before is not drawn again, which keeps a long live output cheap.
const Chunk = memo(
  function Chunk(props: ChunkProps) {
    if (props.virtual) return <VirtualChunk {...props} />;
    return (
      <div className={styles.chunk} data-chunk={props.from / CHUNK_LINES}>
        <ChunkBody {...props} />
      </div>
    );
  },
  (a, b) =>
    a.from === b.from && a.to === b.to && a.marks === b.marks && a.pinned === b.pinned && a.virtual === b.virtual && a.lines[a.from] === b.lines[b.from] && a.lines[a.to - 1] === b.lines[b.to - 1],
);

export function StyledLines({ lines, marks }: { lines: readonly StyledLine[]; marks?: LineMarks }) {
  const virtual = lines.length > VIRTUAL_FROM;
  let pinnedChunk = -1;
  if (virtual && marks) {
    for (const [line, list] of marks) {
      if (list.some((mark) => mark.current)) pinnedChunk = Math.floor(line / CHUNK_LINES);
    }
  }
  const chunks: ReactNode[] = [];
  for (let from = 0; from < lines.length; from += CHUNK_LINES) {
    chunks.push(
      <Chunk key={from} lines={lines} from={from} to={Math.min(lines.length, from + CHUNK_LINES)} marks={marks} pinned={from / CHUNK_LINES === pinnedChunk} virtual={virtual} />,
    );
  }
  return (
    <div className={styles.lines} data-virtual={virtual}>
      {chunks}
    </div>
  );
}
