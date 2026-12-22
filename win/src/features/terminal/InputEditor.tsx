import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CompletionMenu } from "./CompletionMenu";
import { commandSpans, programLookup } from "./commandSyntax";
import { BUILTINS, commonPrefix, complete, type Completion } from "./completion";
import type { CompletionSource } from "./completionSource";
import { HistoryNavigator, type CommandHistory } from "./history";
import { blockText } from "./BlockRow";
import { caretOffsetX } from "./caret";
import { sanitize } from "./blocks";
import { controlEdit } from "./lineEdit";
import type { TerminalSession } from "./session";
import styles from "./Pane.module.css";

export const PLACEHOLDER_IDLE = "Digite um comando (⇧↩ para nova linha)";
export const PLACEHOLDER_RUNNING = "Comando em execução: as teclas vão para o programa";
export const PLACEHOLDER_WAITING = "Digite a resposta para o programa";
export const PLACEHOLDER_ENDED = "Sessão encerrada";

const CURSOR_KEYS: Record<string, string> = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", Home: "H", End: "F" };
const TILDE_KEYS: Record<string, string> = { Delete: "3~", PageUp: "5~", PageDown: "6~", Insert: "2~" };

/** The bytes a running program expects for a key, or null when the key is not one it takes. */
function keyBytes(event: KeyboardEvent<HTMLTextAreaElement>, applicationCursor: boolean): string | null {
  const { key, ctrlKey, altKey, shiftKey } = event;
  // xterm modifier parameter: 1 + Shift(1) + Alt(2) + Ctrl(4).
  const modifier = 1 + (shiftKey ? 1 : 0) + (altKey ? 2 : 0) + (ctrlKey ? 4 : 0);
  if (key === "Enter") return "\r";
  if (key === "Backspace") return ctrlKey ? "\x17" : altKey ? "\x1b\x7f" : "\x7f";
  if (key === "Escape") return "\x1b";
  if (key === "Tab") return shiftKey ? "\x1b[Z" : "\t";
  const cursor = CURSOR_KEYS[key];
  if (cursor) return modifier > 1 ? `\x1b[1;${modifier}${cursor}` : (applicationCursor ? "\x1bO" : "\x1b[") + cursor;
  const tilde = TILDE_KEYS[key];
  if (tilde) return modifier > 1 ? `\x1b[${tilde.slice(0, -1)};${modifier}~` : `\x1b[${tilde}`;
  if (key.length !== 1) return null;
  // AltGr (ABNT2 "@", "{" ...) arrives as Ctrl+Alt: the character itself is what was typed.
  if ((ctrlKey && altKey) || event.getModifierState?.("AltGraph")) return key;
  if (ctrlKey && !altKey) {
    const code = key.toLowerCase().charCodeAt(0);
    return code >= 97 && code <= 122 ? String.fromCharCode(code - 96) : null;
  }
  if (altKey) return `\x1b${key}`;
  return key;
}

const SPAN_CLASS = { string: styles.synString, flag: styles.synFlag, path: styles.synPath } as const;

/** The text of the line with its words coloured; it sits under the transparent textarea and must take exactly the same room. */
function Highlighted({ text, lookup }: { text: string; lookup: ReturnType<typeof programLookup> }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const span of commandSpans(text, lookup.isProgram, lookup.isPrefixOfProgram)) {
    if (span.start > at) parts.push(text.slice(at, span.start));
    const className = span.kind === "command" ? (span.resolved ? styles.synOk : styles.synError) : SPAN_CLASS[span.kind];
    parts.push(
      <span key={span.start} className={className} data-syntax={span.kind === "command" ? (span.resolved ? "command" : "unknown") : span.kind}>
        {text.slice(span.start, span.end)}
      </span>,
    );
    at = span.end;
  }
  parts.push(text.slice(at));
  // A trailing line break needs something after it, or the last (empty) line has no height.
  return <>{parts}{text.endsWith("\n") ? "​" : null}</>;
}

type Search = { query: string; results: string[]; selection: number };

type Props = {
  session: TerminalSession;
  history: CommandHistory;
  completion: CompletionSource;
  onCompletionLoad: (listener: () => void) => () => void;
  focusKey: number;
  active: boolean;
  /** The pane's height: the line grows with its text but never past 40% of it, as on the Mac. */
  paneHeight?: number;
};

export const EDITOR_MAX_FRACTION = 0.4;
/** The tallest the input may be in a pane of this height (never under one row's worth). */
export const editorMaxHeight = (paneHeight: number): number => Math.max(24, Math.floor(paneHeight * EDITOR_MAX_FRACTION));

export function InputEditor({ session, history, completion, onCompletionLoad, focusKey, active, paneHeight }: Props) {
  const [text, setText] = useState("");
  const [items, setItems] = useState<Completion[]>([]);
  const [selection, setSelection] = useState(0);
  const [moved, setMoved] = useState(false);
  const [search, setSearch] = useState<Search | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const navigator = useRef(new HistoryNavigator());
  const cursor = useRef<number | null>(null);
  const nativeEdit = useRef(false);
  const [anchor, setAnchor] = useState<number | null>(null);

  const ended = session.phase.kind === "ended" || session.phase.kind === "failed";
  const running = session.isCommandRunning;
  // While a command runs the editor stays enabled but only forwards keys to the program.
  const disabled = ended || !session.isRunning;
  const [waiting, setWaiting] = useState(false);
  const composed = useRef<string | null>(null);
  const isWaiting = running && session.engine.term.buffer.normal.cursorX > 0;
  if (isWaiting !== waiting) setWaiting(isWaiting);

  // The cursor moves with every parsed write, which is not always a session change.
  useEffect(() => {
    const term = session.engine.term;
    const sync = () => setWaiting(session.isCommandRunning && term.buffer.normal.cursorX > 0);
    const sub = term.onWriteParsed?.(sync);
    return () => sub?.dispose();
  }, [session, session.engine]);
  const placeholder = ended ? PLACEHOLDER_ENDED : running ? (waiting ? PLACEHOLDER_WAITING : PLACEHOLDER_RUNNING) : PLACEHOLDER_IDLE;

  useEffect(() => {
    if (active && !disabled) area.current?.focus();
  }, [active, disabled, focusKey]);

  useLayoutEffect(() => {
    if (cursor.current !== null && area.current) {
      area.current.setSelectionRange(cursor.current, cursor.current);
      cursor.current = null;
    }
  });

  const context = useCallback(() => completion.context(session.directory, session.home), [completion, session]);
  const lookup = useMemo(() => programLookup(BUILTINS, () => context().executables()), [context]);
  const mirror = useRef<HTMLDivElement>(null);
  const candidates = useCallback(
    (value: string, position: number): Completion[] => (area.current && area.current.selectionStart !== area.current.selectionEnd ? [] : complete(value, position, context())),
    [context],
  );

  const close = useCallback(() => {
    setItems([]);
    setSelection(0);
    setMoved(false);
  }, []);

  /**
   * A change the code makes (a completion, a history entry, a paste) goes through the browser's own editing command, so
   * Ctrl+Z still undoes it and what came before it (the Mac keeps the undo stack across them). False where the browser
   * has no such command or the field is not the one being typed in; the caller then sets the text itself.
   */
  const editNatively = (start: number, end: number, insert: string): boolean => {
    const el = area.current;
    if (!el || window.document.activeElement !== el || typeof window.document.execCommand !== "function") return false;
    if (start === end && insert === "") return true;
    el.setSelectionRange(start, end);
    nativeEdit.current = true;
    try {
      return insert === "" ? window.document.execCommand("delete") : window.document.execCommand("insertText", false, insert);
    } catch {
      return false;
    } finally {
      nativeEdit.current = false;
    }
  };

  const replaceText = (range: [number, number], insert: string) => {
    const end = Math.min(range[1], text.length);
    cursor.current = range[0] + insert.length;
    if (editNatively(range[0], end, insert)) return;
    setText(text.slice(0, range[0]) + insert + text.slice(end));
  };

  useEffect(
    () =>
      onCompletionLoad(() => {
        if (items.length === 0 || !area.current) return;
        const found = complete(area.current.value, area.current.selectionStart, context());
        setItems(found);
        setSelection((s) => Math.min(s, Math.max(0, found.length - 1)));
      }),
    [onCompletionLoad, items.length, context],
  );

  const complete1 = () => {
    const found = candidates(text, area.current?.selectionStart ?? text.length);
    const first = found[0];
    if (!first) return;
    if (found.length === 1) {
      replaceText(first.replaceRange, first.insertText);
      return;
    }
    const typed = text.slice(first.replaceRange[0], first.replaceRange[1]);
    const common = commonPrefix(found);
    if (common.length > typed.length && common.toLowerCase().startsWith(typed.toLowerCase())) replaceText(first.replaceRange, common);
    setItems(found);
    setSelection(0);
    setMoved(false);
  };

  const accept = (index: number) => {
    const chosen = items[index];
    if (!chosen) return;
    close();
    replaceText(chosen.replaceRange, chosen.insertText);
  };

  const move = (step: number) => {
    if (items.length === 0) return;
    setSelection((selection + step + items.length) % items.length);
    setMoved(true);
  };

  const replaceAll = (value: string) => {
    cursor.current = value.length;
    if (!editNatively(0, text.length, value)) setText(value);
  };

  const openSearch = () => {
    close();
    setSearch({ query: "", results: history.search(""), selection: 0 });
  };
  const setQuery = (query: string) => setSearch({ query, results: history.search(query), selection: 0 });
  const acceptSearch = (index: number) => {
    const chosen = search?.results[index];
    setSearch(null);
    if (chosen !== undefined) {
      replaceAll(chosen);
      navigator.current.reset();
    }
  };

  const onSearchKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!search) return;
    const step = (by: number) => search.results.length > 0 && setSearch({ ...search, selection: (search.selection + by + search.results.length) % search.results.length });
    if (event.key === "Escape") setSearch(null);
    else if (event.key === "Enter") acceptSearch(search.selection);
    else if (event.key === "ArrowUp") step(-1);
    else if (event.key === "ArrowDown") step(1);
    else if (event.key === "Backspace") setQuery(search.query.slice(0, -1));
    else if (event.ctrlKey && event.key.toLowerCase() === "r") step(1);
    else if (event.ctrlKey && (event.key.toLowerCase() === "c" || event.key.toLowerCase() === "g")) setSearch(null);
    else if (!event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1) setQuery(search.query + event.key);
    else return;
    event.preventDefault();
  };

  const forwardKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.metaKey) return;
    if (event.key === "Insert" && event.shiftKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      void window.navigator.clipboard.readText().then((clip) => session.paste(clip));
      return;
    }
    if (event.ctrlKey && event.shiftKey) return;
    const lower = event.key.toLowerCase();
    // Ctrl+V pastes into the program; the paste event does the work.
    if (event.ctrlKey && !event.altKey && lower === "v") return;
    const bytes = keyBytes(event, session.engine.term.modes.applicationCursorKeysMode);
    if (bytes === null) return;
    event.preventDefault();
    session.write(bytes);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (running) return forwardKey(event);
    if (search) return onSearchKey(event);
    const el = event.currentTarget;
    const key = event.key;
    const plainCtrl = event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
    if (plainCtrl && key.toLowerCase() === "c") {
      if (el.selectionStart !== el.selectionEnd) return;
      event.preventDefault();
      // With the line empty and blocks picked, Ctrl+C copies them (Command+C on the Mac); otherwise it is the interrupt.
      const picked = session.blocks.blocks.filter((b) => session.selectedIds.has(b.id));
      if (text === "" && picked.length > 0) {
        void window.navigator.clipboard.writeText(picked.map((b) => blockText(b, "commandAndOutput")).join("\n\n"));
        return;
      }
      session.write("\x03");
      setText("");
      close();
      navigator.current.reset();
      return;
    }
    if (plainCtrl) {
      const lower = key.toLowerCase();
      const handled = (): void => event.preventDefault();
      if (lower === "r") { handled(); return openSearch(); }
      if (lower === "l") { handled(); return session.clearBlocks(); }
      // Ctrl+D ends the shell on an empty line and deletes the character ahead otherwise; A E U K W edit the current line, as in the Mac's input.
      if (lower === "d" && text === "") { handled(); session.write("\x04"); return; }
      const edit = controlEdit(lower, text, el.selectionStart, el.selectionEnd);
      if (edit) {
        handled();
        close();
        if ("range" in edit) return replaceText(edit.range, edit.insert);
        return el.setSelectionRange(edit.cursor, edit.cursor);
      }
    }
    if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && key === "Backspace") {
      event.preventDefault();
      close();
      const at = el.selectionStart;
      const start = el.selectionStart === el.selectionEnd ? text.slice(0, at).replace(/\S+\s*$/, "").length : at;
      return replaceText([start, el.selectionEnd], "");
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (key === "Tab") {
      event.preventDefault();
      if (disabled) return;
      if (event.shiftKey) move(-1);
      else if (items.length > 0) accept(selection);
      else complete1();
      return;
    }
    if (key === "Escape" && items.length === 0 && session.selectedIds.size > 0) {
      event.preventDefault();
      return session.selectBlock(null);
    }
    if (items.length > 0) {
      if (key === "Escape") { event.preventDefault(); return close(); }
      if (key === "ArrowUp" && !event.shiftKey) { event.preventDefault(); return move(-1); }
      if (key === "ArrowDown" && !event.shiftKey) { event.preventDefault(); return move(1); }
      if (key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (moved) return accept(selection);
        close();
      }
    }
    if (key === "ArrowUp" && !event.shiftKey && el.selectionStart === el.selectionEnd) {
      if (navigator.current.isNavigating || !text.slice(0, el.selectionStart).includes("\n")) {
        const previous = navigator.current.back(history.entries, text);
        if (previous !== null) { event.preventDefault(); replaceAll(previous); }
      }
      return;
    }
    if (key === "ArrowDown" && !event.shiftKey && el.selectionStart === el.selectionEnd && navigator.current.isNavigating) {
      const next = navigator.current.forward(history.entries, text);
      if (next !== null) { event.preventDefault(); replaceAll(next); }
      return;
    }
    if (key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (session.submit(text)) {
        setText("");
        close();
        navigator.current.reset();
      }
    }
  };

  const onChange = (value: string, position: number) => {
    setText(value);
    // The code's own edit (see editNatively) already settled the menu and the history position.
    if (nativeEdit.current) return;
    navigator.current.reset();
    if (items.length === 0) return;
    const typed = value[position - 1] ?? "";
    if (/[ ;|&]/.test(typed)) return close();
    const found = complete(value, position, context());
    setItems(found);
    setSelection(0);
    setMoved(false);
  };

  const rows = Math.min(10, Math.max(1, text.split("\n").length));
  const menu = useMemo(() => {
    if (search) {
      const rowsOf: Completion[] =
        search.results.length > 0
          ? search.results.map((r) => ({ insertText: r, display: r.replace(/\n/g, " ⏎ "), kind: "exec" as const, replaceRange: [0, 0] as [number, number] }))
          : [{ insertText: "", display: "Nenhum resultado", kind: "builtin" as const, replaceRange: [0, 0] as [number, number] }];
      return { items: rowsOf, selected: search.selection, header: `Ctrl+R  ${search.query}`, pick: acceptSearch };
    }
    return items.length > 0 ? { items, selected: selection, header: undefined, pick: accept } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, items, selection]);

  // The completion menu opens under the word being completed; a history search has no word, so its menu stays at the left.
  const anchorIndex = !search && items.length > 0 ? items[0]!.replaceRange[0] : null;
  useLayoutEffect(() => {
    const next = anchorIndex === null || !mirror.current || !editor.current ? null : caretOffsetX(mirror.current, editor.current, anchorIndex);
    setAnchor((was) => (was === next ? was : next));
  }, [anchorIndex, text, items.length]);

  return (
    <div className={styles.editor} ref={editor}>
      {menu && <CompletionMenu items={menu.items} selected={menu.selected} header={menu.header} anchor={search ? null : anchor} onPick={menu.pick} />}
      <div className={styles.inputBox}>
        <div className={styles.highlight} ref={mirror} aria-hidden data-testid="syntax">
          {!running && <Highlighted text={text} lookup={lookup} />}
        </div>
      <textarea
        ref={area}
        className={styles.input}
        aria-label="Linha de comando"
        value={text}
        rows={rows}
        style={paneHeight ? { maxHeight: editorMaxHeight(paneHeight) } : undefined}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onScroll={(event) => {
          if (mirror.current) mirror.current.scrollTop = event.currentTarget.scrollTop;
        }}
        onKeyDown={onKeyDown}
        onChange={(event) => {
          if (!running) return onChange(event.target.value, event.target.selectionStart);
          // Composition (dead keys, IME) is sent whole on compositionend, not piece by piece.
          if ((event.nativeEvent as InputEvent).isComposing) return setText(event.target.value);
          if (composed.current !== null && event.target.value === composed.current) {
            composed.current = null;
            return setText("");
          }
          session.write(event.target.value);
          setText("");
        }}
        onCompositionEnd={(event) => {
          if (!running) return;
          composed.current = event.data;
          if (event.data) session.write(event.data);
          setText("");
        }}
        onPaste={(event) => {
          if (search) {
            // A paste while searching the history goes into the query, one line of it.
            event.preventDefault();
            const clip = event.clipboardData.getData("text").replace(/\r?\n[\s\S]*$/, "");
            return setQuery(search.query + sanitize(clip));
          }
          event.preventDefault();
          const clip = event.clipboardData.getData("text");
          if (running) return session.paste(clip);
          // Control characters out and line ends as \n, so what lands in the line is what will be sent.
          const target = event.currentTarget;
          close();
          replaceText([target.selectionStart, target.selectionEnd], sanitize(clip.replace(/\r\n?/g, "\n")));
        }}
        onMouseDown={() => {
          close();
          setSearch(null);
        }}
      />
      </div>
    </div>
  );
}
