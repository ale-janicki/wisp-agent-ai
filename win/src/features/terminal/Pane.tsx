import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BlockList } from "./BlockList";
import { findMatches, marksByBlock } from "./blockSearch";
import { ContextChips } from "./ContextChips";
import { FindBar } from "./FindBar";
import { InputEditor } from "./InputEditor";
import { useSession } from "./hooks";
import type { TerminalSession } from "./session";
import type { TerminalStore } from "./store";
import styles from "./Pane.module.css";

type Props = {
  store: TerminalStore;
  session: TerminalSession;
  focused: boolean;
  split: boolean;
  findOpen: boolean;
  onCloseFind: () => void;
  onFocus: () => void;
};

// Ctrl+Shift+G is the Windows binding of the Mac's ⇧⌘G (see shortcuts.ts).
const GRID_HINT = "Ctrl+Shift+G volta aos blocos";
const GRID_HINT_MS = 3000;
const GRID_HINT_FADE_MS = 400;

function endedNote(session: TerminalSession): string | null {
  const phase = session.phase;
  if (phase.kind === "failed") return phase.message;
  if (phase.kind === "ended") return phase.code === null ? "Encerrado por um sinal" : `Código de saída ${phase.code}`;
  return null;
}

export function Pane({ store, session, focused, split, findOpen, onCloseFind, onFocus }: Props) {
  const version = useSession(session);
  const pane = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [focusKey, setFocusKey] = useState(0);
  const [paneHeight, setPaneHeight] = useState(0);
  const [gridResult, setGridResult] = useState({ index: -1, count: 0 });
  const engine = session.engine;
  const grid = session.mode.kind === "grid";
  const note = endedNote(session);
  const finished = [...session.blocks.blocks].reverse().find((b) => b.status.kind !== "running")?.id ?? null;
  void version;

  useEffect(() => {
    if (host.current) engine.attach?.(host.current);
  }, [engine]);

  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const size = engine.fit?.();
        if (size) session.resize(size);
      });
    };
    const observer = new ResizeObserver((entries) => {
      const height = entries[entries.length - 1]?.contentRect.height;
      if (height) setPaneHeight(Math.round(height));
      fit();
    });
    observer.observe(element);
    fit();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [engine, session]);

  useEffect(() => {
    if (!focused) return;
    // A running block command keeps the editor focused: it forwards the keys to the program.
    if (grid) engine.focus?.();
    else setFocusKey((k) => k + 1);
  }, [focused, grid, engine]);

  // Switched to the grid by hand: a hint for how to come back, 3 s and a short fade, as on the Mac.
  const manual = session.mode.kind === "grid" && session.mode.reason === "manual";
  const [hint, setHint] = useState<"off" | "shown" | "fading">("off");
  useEffect(() => {
    if (!manual) {
      setHint("off");
      return;
    }
    setHint("shown");
    const fade = setTimeout(() => setHint("fading"), GRID_HINT_MS);
    const gone = setTimeout(() => setHint("off"), GRID_HINT_MS + GRID_HINT_FADE_MS);
    return () => {
      clearTimeout(fade);
      clearTimeout(gone);
    };
  }, [manual]);

  useEffect(() => {
    session.onNotice = setNotice;
    return () => {
      if (session.onNotice === setNotice) session.onNotice = null;
    };
  }, [session]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const { live } = session;
  const matches = useMemo(
    () =>
      grid || !query
        ? []
        : findMatches(
            query,
            session.blocks.blocks.map((b) => ({ id: b.id, command: b.command, output: b.status.kind === "running" ? (live && live.id === b.id ? live.lines : null) : b.output })),
          ),
    // The blocks change in place; the session version says when they did.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [grid, query, version, session],
  );
  const total = grid ? gridResult.count : matches.length;
  const current = total === 0 ? 0 : grid ? Math.max(0, gridResult.index) + 1 : Math.min(index, total - 1) + 1;
  const marks = useMemo(() => marksByBlock(matches, matches.length > 0 ? Math.min(index, matches.length - 1) : null), [matches, index]);
  const [revealKey, setRevealKey] = useState(0);
  const reveal = useMemo(() => {
    const match = matches[Math.min(index, matches.length - 1)];
    return match ? { blockId: match.blockId, field: match.field, line: match.line, key: revealKey } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, revealKey, matches.length === 0, query]);

  useEffect(() => {
    engine.find?.onResults((resultIndex, count) => setGridResult({ index: resultIndex, count }));
  }, [engine]);

  const step = useCallback(
    (by: number) => {
      if (grid) {
        if (query) (by > 0 ? engine.find?.next(query) : engine.find?.previous(query));
        return;
      }
      if (matches.length > 0) {
        setIndex((i) => (Math.min(i, matches.length - 1) + by + matches.length) % matches.length);
        setRevealKey((k) => k + 1);
      }
    },
    [grid, engine, query, matches.length],
  );

  const closeFind = useCallback(() => {
    engine.find?.clear();
    setQuery("");
    setGridResult({ index: -1, count: 0 });
    onCloseFind();
    // Focus goes back to where the typing is.
    if (grid) engine.focus?.();
    else setFocusKey((k) => k + 1);
  }, [engine, grid, onCloseFind]);

  return (
    <div
      ref={pane}
      className={styles.pane}
      data-focused={focused}
      data-split={split}
      data-mode={session.mode.kind}
      onPointerDownCapture={(event) => {
        onFocus();
        if ((event.target as HTMLElement).closest('[role="search"]')) return;
        if (!grid) setFocusKey((k) => k + 1);
        else engine.focus?.();
      }}
      onKeyDownCapture={(event) => {
        if (!findOpen || event.altKey || event.metaKey) return;
        // F3 and Shift+F3, or exactly Ctrl+G (Ctrl+Shift+G is not ours). Keys typed into a program that owns the screen stay its own.
        const next = event.key === "F3" ? !event.ctrlKey : event.key.toLowerCase() === "g" && event.ctrlKey && !event.shiftKey;
        if (!next || (grid && host.current?.contains(event.target as Node))) return;
        event.preventDefault();
        event.stopPropagation();
        step(event.shiftKey ? -1 : 1);
      }}
    >
      {findOpen && (
        <FindBar
          query={query}
          onQuery={(q) => {
            setQuery(q);
            setIndex(0);
            setRevealKey((k) => k + 1);
            if (grid) {
              if (q) engine.find?.next(q);
              else {
                engine.find?.clear();
                setGridResult({ index: -1, count: 0 });
              }
            }
          }}
          current={current}
          total={total}
          onPrevious={() => step(-1)}
          onNext={() => step(1)}
          onClose={closeFind}
        />
      )}
      <div className={styles.grid} ref={host} data-visible={grid} aria-hidden={!grid} />
      {hint !== "off" && (
        <div
          className={styles.notice}
          role="status"
          data-testid="grid-hint"
          style={{ left: "auto", right: 20, bottom: 10, zIndex: 4, pointerEvents: "none", opacity: hint === "shown" ? 1 : 0, transition: `opacity ${GRID_HINT_FADE_MS}ms` }}
        >
          {GRID_HINT}
        </div>
      )}
      {!grid && (
        <div className={styles.layer}>
          <BlockList session={session} onNotice={setNotice} marks={marks} reveal={reveal} onFocusEditor={() => setFocusKey((k) => k + 1)} />
          <footer className={styles.footer}>
            <ContextChips backend={store.backend} directory={session.directory} home={store.home} finishedKey={finished} />
            <InputEditor
              session={session}
              history={store.history}
              completion={store.completion}
              onCompletionLoad={store.onCompletionLoad}
              focusKey={focusKey}
              active={focused}
              paneHeight={paneHeight}
            />
          </footer>
        </div>
      )}
      {notice && (
        // In the grid too: a path clicked in a program's output that did not open says so here.
        <div className={styles.notice} role="status" style={grid ? { bottom: 12 } : undefined}>
          {notice}
        </div>
      )}
      {note && (
        <div className={styles.ended}>
          <span>{note}</span>
          <button type="button" onClick={() => session.reopen()}>
            Reabrir
          </button>
        </div>
      )}
      {split && focused && <span className={styles.activeMark} aria-hidden />}
    </div>
  );
}
