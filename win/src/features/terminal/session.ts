import type { TerminalBackend, PtyEvent } from "./backend";
import { BlockTracker, clearsScreen, decideRerun, IDLE, inputBytes, pasteBytes, REFUSAL_EMPTY, sanitize, type Activity, type RerunDecision } from "./blocks";
import { captureLines, type BufferLike } from "./capture";
import { folderName, localDirectoryFromReport, windowsPathFromMsys } from "./directory";
import type { CommandHistory } from "./history";
import { RESET_GRID, ShellStream, type ShellEvent } from "./marks";
import { DEFAULT_ALLOWLIST, decidePaneMode, type PaneMode } from "./paneMode";
import { clearLineFor, cmdCommandLine, makeNonce, planLaunch, type ShellId } from "./shellIntegration";
import type { StyledLine } from "./styled";

export type TermBuffer = BufferLike & { readonly baseY: number; readonly cursorX: number; readonly cursorY: number };

export type TermLike = {
  readonly cols: number;
  readonly rows: number;
  readonly buffer: { readonly normal: TermBuffer };
  readonly modes: { readonly bracketedPasteMode: boolean; readonly applicationCursorKeysMode: boolean };
  write(data: string, callback?: () => void): void;
  resize(cols: number, rows: number): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onTitleChange(listener: (title: string) => void): { dispose(): void };
  onWriteParsed?(listener: () => void): { dispose(): void };
};

export type Engine = {
  term: TermLike;
  attach?(host: HTMLElement): void;
  fit?(): { cols: number; rows: number } | null;
  focus?(): void;
  selection?(): string;
  /** How many rows of history the terminal keeps. */
  setScrollback?(rows: number): void;
  /** The shell's folder, which a relative path in the output is resolved against when it is clicked. */
  setDirectory?(path: string): void;
  /** The shell told the terminal its folder by itself (OSC 7, OSC 9;9), with no shell integration. */
  onDirectoryReport?(listener: (report: string) => void): void;
  find?: {
    next(query: string): boolean;
    previous(query: string): boolean;
    clear(): void;
    /** Called with the active match (-1 when unknown) and how many there are, whenever the search result changes. */
    onResults(listener: (index: number, count: number) => void): void;
  };
  dispose(): void;
};

export type Phase = { kind: "idle" } | { kind: "running" } | { kind: "ended"; code: number | null } | { kind: "failed"; message: string };

export type SessionOptions = {
  id?: string;
  shell: ShellId;
  directory: string;
  home: string;
  backend: TerminalBackend;
  history: CommandHistory;
  createEngine: (size: { cols: number; rows: number }) => Engine;
  integrationEnabled?: () => boolean;
  nativeBlocks?: () => boolean;
  allowlist?: ReadonlySet<string>;
  now?: () => number;
  /** How long a shell may stay silent before its first prompt before the pane shows the raw terminal (0.5 s, as on the Mac app). */
  startupGrace?: number;
};

export const DEFAULT_SIZE = { cols: 120, rows: 30 } as const;
export const MAX_OUTPUT_LINES = 100_000;
/** The history of a terminal without blocks (the Mac's SwiftTerm default). */
export const PLAIN_SCROLLBACK = 500;
const LIVE_DELAY_MS = 60;
/** Rows of a running command shown at once (the Mac's maxLiveRows); the finished block keeps up to MAX_OUTPUT_LINES. */
export const LIVE_ROWS = 500;
const STARTUP_GRACE_MS = 500;

export const failureText = (reason: string): string => `Não abriu o shell: ${reason}`;

export class TerminalSession {
  readonly id: string;
  readonly shell: ShellId;
  readonly home: string;
  phase: Phase = { kind: "idle" };
  title = "";
  directory: string;
  activity: Activity = IDLE;
  mode: PaneMode = { kind: "grid", reason: "plainShell" };
  isIntegrated = false;
  isNative = false;
  selectedBlockId: number | null = null;
  /** The moving end of a Shift selection (the other end is selectedBlockId). */
  rangeEnd: number | null = null;
  private picked = new Set<number>();
  historyFile: string | null = null;
  readonly blocks = new BlockTracker();
  live: { id: number; lines: StyledLine[]; hidden: number } | null = null;
  engine: Engine;
  onDirectory: ((path: string) => void) | null = null;
  onHistoryFile: ((path: string) => void) | null = null;
  /** The shell process ended on its own (`exit`, a crash): the workspace closes the pane. */
  onExit: (() => void) | null = null;
  /** The pane shows this text for a moment (a link that did not open). */
  onNotice: ((text: string) => void) | null = null;
  notify(text: string): void {
    this.onNotice?.(text);
  }

  private readonly opts: SessionOptions;
  private readonly allowlist: ReadonlySet<string>;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private stream = new ShellStream(null, false);
  private chain: Promise<void> = Promise.resolve();
  private generation = 0;
  private atPrompt = false;
  private sawPrompt = false;
  private inAlternateScreen = false;
  private mouseTracking = false;
  private runningCommand: string | null = null;
  private ranInGrid = false;
  private manualMode: PaneMode | null = null;
  private size: { cols: number; rows: number } = { ...DEFAULT_SIZE };
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  private subscriptions: { dispose(): void }[] = [];
  private spawned = false;
  /** cmd: the block whose D mark never came (a trailing rem, :: or if swallowed it); the exit code is asked for at the next prompt. */
  private awaitingExit: number | null = null;
  /** The exit-code request was sent for that block (once only), and whether the user typed at the prompt meanwhile. */
  private exitAsked = false;
  private typedWhileAwaiting = false;
  private queued: string[] = [];
  private startupStalled = false;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  /** The buffer row the current prompt began on, and what the shell drew there once the prompt ended. */
  private promptRow: number | null = null;
  private promptLines: StyledLine[] = [];

  constructor(options: SessionOptions) {
    this.opts = options;
    this.id = options.id ?? crypto.randomUUID();
    this.shell = options.shell;
    this.home = options.home;
    this.directory = options.directory;
    this.allowlist = options.allowlist ?? DEFAULT_ALLOWLIST;
    this.now = options.now ?? Date.now;
    this.engine = options.createEngine(this.size);
    this.engine.setDirectory?.(this.directory);
    this.watchEngine();
  }

  /** A shell with no integration still tells where it is by itself (OSC 7, OSC 9;9); with the marks on, the marks are the truth. */
  private watchEngine(): void {
    const engine = this.engine;
    engine.onDirectoryReport?.((report) => {
      if (this.engine === engine && !this.isIntegrated) this.setDirectoryFromReport(report);
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getVersion = (): number => this.version;
  private changed(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  whenIdle(): Promise<void> {
    return this.chain;
  }

  get isRunning(): boolean {
    return this.phase.kind === "running";
  }
  get isCommandRunning(): boolean {
    return this.blocks.running !== undefined;
  }
  /** The shell's own title wins, as on the Mac, unless it is only the program's path (what cmd and PowerShell set by default). */
  get name(): string {
    const title = this.title.trim();
    if (title !== "" && !/\.exe$|^[A-Za-z]:\\|^\/\S*$/i.test(title)) return title;
    return this.directory ? folderName(this.directory, this.home) : this.shell;
  }

  start(size: { cols: number; rows: number } = this.size): void {
    if (this.phase.kind !== "idle") return;
    this.size = size;
    void this.launch();
  }

  reopen(): void {
    if (this.phase.kind !== "ended" && this.phase.kind !== "failed") return;
    this.unhook();
    this.engine.dispose();
    this.engine = this.opts.createEngine(this.size);
    this.engine.setDirectory?.(this.directory);
    this.watchEngine();
    this.blocks.replace([]);
    this.selectedBlockId = null;
    this.picked.clear();
    this.live = null;
    this.syncActivity();
    this.phase = { kind: "idle" };
    void this.launch();
    this.changed();
  }

  resize(size: { cols: number; rows: number }): void {
    if (size.cols < 2 || size.rows < 1) return;
    this.size = size;
    this.engine.term.resize(size.cols, size.rows);
    if (this.isRunning && this.spawned) this.opts.backend.resize(this.id, size.cols, size.rows);
  }

  close(): void {
    this.generation += 1;
    if (this.phase.kind === "running") this.opts.backend.kill(this.id);
    this.phase = { kind: "idle" };
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.stopStartupTimer();
  }

  dispose(): void {
    this.close();
    this.unhook();
    this.engine.dispose();
    this.listeners.clear();
  }

  private unhook(): void {
    for (const s of this.subscriptions) s.dispose();
    this.subscriptions = [];
  }

  private async launch(): Promise<void> {
    this.generation += 1;
    const mine = this.generation;
    const nonce = makeNonce();
    const plan = planLaunch(this.shell, this.opts.integrationEnabled?.() ?? true, nonce);
    this.isIntegrated = plan.integrated;
    this.isNative = plan.integrated && (this.opts.nativeBlocks?.() ?? true);
    // As on the Mac: the long history is only for a shell that runs blocks, whose output is read from the buffer.
    this.engine.setScrollback?.(this.isNative ? MAX_OUTPUT_LINES : PLAIN_SCROLLBACK);
    this.stream = new ShellStream(plan.nonce, this.isNative);
    this.chain = Promise.resolve();
    this.atPrompt = false;
    this.sawPrompt = false;
    this.inAlternateScreen = false;
    this.mouseTracking = false;
    this.runningCommand = null;
    this.ranInGrid = false;
    this.manualMode = null;
    this.historyFile = null;
    this.title = "";
    this.spawned = false;
    this.queued = [];
    this.startupStalled = false;
    this.awaitingExit = null;
    this.promptRow = null;
    this.promptLines = [];
    this.stopStartupTimer();
    this.refreshMode();
    const term = this.engine.term;
    this.subscriptions.push(
      term.onData((data) => {
        if (this.generation === mine) this.write(data);
      }),
      term.onTitleChange((title) => {
        if (this.generation !== mine) return;
        this.title = title;
        this.changed();
      }),
    );
    this.phase = { kind: "running" };
    const asked = this.size;
    try {
      await this.opts.backend.spawn(
        { id: this.id, shell: plan.shell, cwd: this.directory || null, cols: asked.cols, rows: asked.rows, nonce: plan.nonce, integration: plan.integration },
        (event) => {
          if (this.generation === mine) this.receive(event);
        },
      );
      if (this.generation === mine) this.spawnDone(asked);
    } catch (error) {
      if (this.generation === mine) this.phase = { kind: "failed", message: failureText(error instanceof Error ? error.message : String(error)) };
    }
    this.changed();
  }

  /** The shell exists now: what was typed and resized while it started goes in, in the order it came. */
  private spawnDone(asked: { cols: number; rows: number }): void {
    this.spawned = true;
    if (this.size.cols !== asked.cols || this.size.rows !== asked.rows) this.opts.backend.resize(this.id, this.size.cols, this.size.rows);
    const pending = this.queued.join("");
    this.queued = [];
    if (pending !== "") this.opts.backend.write(this.id, pending);
    if (this.isNative && this.phase.kind === "running" && !this.sawPrompt) {
      const mine = this.generation;
      this.startupTimer = setTimeout(() => {
        this.startupTimer = null;
        if (this.generation !== mine || this.sawPrompt || this.phase.kind !== "running") return;
        this.startupStalled = true;
        this.refreshMode();
        this.changed();
      }, this.opts.startupGrace ?? STARTUP_GRACE_MS);
    }
  }

  private stopStartupTimer(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = null;
  }

  private receive(event: PtyEvent): void {
    const mine = this.generation;
    this.chain = this.chain
      .then(() => {
        if (event.event === "output") return this.process(event.text);
        if (event.event === "directory") {
          // The host read the shell process's folder: it is the way to follow it with no marks (the marks win when they are on).
          if (!this.isIntegrated) this.setDirectoryFromReport(event.path);
          return false;
        }
        this.ended(event.code);
        return true;
      })
      .catch((error: unknown) => {
        console.warn("terminal: output failed", error);
        return false;
      })
      .then((visible) => {
        if (visible && mine === this.generation) this.changed();
      });
  }

  private ended(code: number | null): void {
    this.phase = { kind: "ended", code };
    this.blocks.shellEnded(this.now());
    this.live = null;
    this.syncActivity();
    this.stopStartupTimer();
    this.onExit?.();
  }

  private async process(text: string): Promise<boolean> {
    const term = this.engine.term;
    const events: ShellEvent[] = [];
    for (const piece of this.stream.cut(text)) {
      if (piece.kind === "text") await new Promise<void>((resolve) => term.write(piece.text, resolve));
      else if (piece.kind === "resetGrid") await new Promise<void>((resolve) => term.write(RESET_GRID, resolve));
      else {
        events.push(piece.event);
        this.apply(piece.event);
      }
    }
    if (events.length > 0) this.syncActivity();
    this.scheduleLive();
    return events.length > 0;
  }

  private apply(event: ShellEvent): void {
    if (event.type === "historyFile") {
      const path = windowsPathFromMsys(event.path) ?? event.path;
      this.historyFile = path;
      this.onHistoryFile?.(path);
    }
    if (event.type === "declined") {
      this.isIntegrated = false;
      this.isNative = false;
    }
    if (this.isNative && event.type === "cleared") return;
    const runningBefore = this.blocks.running?.id ?? null;
    if (this.isNative && this.shell === "cmd" && this.recoverExit(event, runningBefore)) return;
    this.blocks.apply(event, this.now());
    if (this.isNative) this.applyNative(event, runningBefore);
    if (event.type === "declined") this.refreshMode();
    if (event.type === "directory" || event.type === "commandEnd") this.syncDirectory();
    if (this.selectedBlockId !== null && !this.blocks.block(this.selectedBlockId)) this.selectedBlockId = null;
  }

  /**
   * cmd runs `hook C & command & hook D` as one line, and a command can swallow the tail (a trailing rem or ::, an
   * if that is false). The prompt then comes back with the block still running. Instead of closing it as lost, the
   * output is kept as it is and the hook is asked for the exit code at that prompt, where nothing reads the input.
   * Returns true when the event was taken here.
   */
  private recoverExit(event: ShellEvent, runningBefore: number | null): boolean {
    const waiting = this.awaitingExit;
    if (event.type === "promptStart") {
      if (waiting === null) {
        if (runningBefore === null) return false;
        this.awaitingExit = runningBefore;
        this.exitAsked = false;
        this.typedWhileAwaiting = false;
        this.atPrompt = false;
        this.sawPrompt = true;
        this.finishOutput(runningBefore);
        this.leaveGrid();
        return true;
      }
      // A second prompt and still no D: the hook did not answer (it is gone or changed). Close as lost; never ask again.
      this.giveUpExit();
      this.blocks.apply(event, this.now());
      this.atPrompt = false;
      this.leaveGrid();
      return true;
    }
    if (event.type === "promptEnd" && waiting !== null) {
      // Typing at that prompt is the user's: the request would land in the middle of it.
      if (this.typedWhileAwaiting) {
        this.giveUpExit();
        this.atPrompt = true;
      } else if (!this.exitAsked) {
        this.exitAsked = true;
        this.send('call "%WISP_CMD_HOOK%" D\r');
      }
      return true;
    }
    if (event.type === "commandEnd" && waiting !== null) {
      this.awaitingExit = null;
      // The same close as a D mark that came in the line, without reading the screen again: it now holds the prompt.
      this.blocks.apply(event, this.now());
      const finished = this.blocks.block(waiting);
      if (finished && clearsScreen(finished.command)) this.blocks.replace([]);
      this.live = null;
      this.leaveGrid();
      this.syncDirectory();
      return true;
    }
    return false;
  }

  private giveUpExit(): void {
    this.awaitingExit = null;
    this.blocks.apply({ type: "commandEnd", exitCode: null }, this.now());
    this.live = null;
  }

  private applyNative(event: ShellEvent, runningBefore: number | null): void {
    switch (event.type) {
      case "alternateScreen":
        this.inAlternateScreen = event.on;
        this.refreshMode();
        break;
      case "mouseTracking":
        this.mouseTracking = event.on;
        this.refreshMode();
        break;
      case "promptStart":
        this.atPrompt = false;
        this.sawPrompt = true;
        if (runningBefore !== null) this.finishOutput(runningBefore);
        this.leaveGrid();
        this.promptLines = [];
        this.promptRow = this.cursorRow();
        break;
      case "promptEnd":
        this.atPrompt = this.blocks.running === undefined;
        this.readPrompt();
        break;
      case "commandStart": {
        this.atPrompt = false;
        const running = this.blocks.running;
        if (running) {
          this.blocks.setPrompt(running.id, this.promptLines);
          this.runningCommand = running.command;
          this.refreshMode();
        }
        break;
      }
      case "commandEnd": {
        const finished = runningBefore === null ? undefined : this.blocks.block(runningBefore);
        if (finished && finished.status.kind !== "running") {
          this.finishOutput(finished.id);
          if (clearsScreen(finished.command)) this.blocks.replace([]);
        }
        this.live = null;
        this.leaveGrid();
        break;
      }
      default:
        break;
    }
  }

  private cursorRow(): number {
    const buffer = this.engine.term.buffer.normal;
    return buffer.baseY + buffer.cursorY;
  }

  /** The prompt the shell just drew: the rows from where it began to the cursor, which the end mark sits right after. */
  private readPrompt(): void {
    if (this.promptRow === null) return;
    const lines = captureLines(this.engine.term.buffer.normal, this.promptRow, this.cursorRow() + 1);
    while (lines.length > 0 && lines[lines.length - 1]!.text === "") lines.pop();
    this.promptLines = lines;
  }

  /** The whole screen buffer as lines, from its first row. Beyond MAX_OUTPUT_LINES the oldest are dropped and counted. */
  private captureOutput(): { lines: StyledLine[]; dropped: number } {
    const buffer = this.engine.term.buffer.normal;
    const end = buffer.baseY + buffer.cursorY + (buffer.cursorX > 0 ? 1 : 0);
    let lines = captureLines(buffer, 0, end);
    if (lines[0]?.text === "") lines = lines.slice(1);
    while (lines.length > 0 && lines[lines.length - 1]!.text === "") lines.pop();
    const dropped = Math.max(0, lines.length - MAX_OUTPUT_LINES);
    return { lines: dropped > 0 ? lines.slice(dropped) : lines, dropped };
  }

  private finishOutput(id: number): void {
    if (this.ranInGrid) {
      this.blocks.setOutput(id, []);
      return;
    }
    const { lines, dropped } = this.captureOutput();
    this.blocks.setOutput(id, lines, dropped);
  }

  /**
   * What a running command has printed, the last LIVE_ROWS rows of it (the Mac's maxLiveRows); the rows above are
   * only counted. Reading a fixed window keeps each tick the same small cost however long the output grows, and
   * the finished block reads the whole buffer once.
   */
  private liveOutput(): { lines: StyledLine[]; hidden: number } {
    const buffer = this.engine.term.buffer.normal;
    const end = buffer.baseY + buffer.cursorY + (buffer.cursorX > 0 ? 1 : 0);
    let start = Math.max(0, end - LIVE_ROWS);
    while (start > 0 && buffer.getLine(start)?.isWrapped) start -= 1;
    const lines = captureLines(buffer, start, end);
    // The first row of a command is the line its start mark sits on, which is empty.
    if (start === 0 && lines[0]?.text === "") lines.shift();
    return { lines, hidden: start };
  }

  private scheduleLive(): void {
    if (this.liveTimer || !this.isNative || !this.blocks.running) return;
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      const running = this.blocks.running;
      if (!running || this.mode.kind !== "blocks") return;
      this.live = { id: running.id, ...this.liveOutput() };
      this.changed();
    }, LIVE_DELAY_MS);
  }

  private syncDirectory(): void {
    const path = this.blocks.directory;
    if (!path || path === this.directory) return;
    this.directory = path;
    this.engine.setDirectory?.(path);
    this.onDirectory?.(path);
  }

  private syncActivity(): void {
    const current = this.blocks.activity;
    if (current.state !== this.activity.state || current.command !== this.activity.command) this.activity = current;
  }

  private leaveGrid(): void {
    this.runningCommand = null;
    this.inAlternateScreen = false;
    this.mouseTracking = false;
    this.ranInGrid = false;
    this.manualMode = null;
    this.refreshMode();
  }

  private refreshMode(): void {
    let next: PaneMode = { kind: "grid", reason: "plainShell" };
    if (this.isNative) {
      next = decidePaneMode({ altScreen: this.inAlternateScreen, mouse: this.mouseTracking, command: this.runningCommand, allowlist: this.allowlist });
      if (next.kind === "grid" && (next.reason === "allowlisted" || next.reason === "mouseTracking")) this.ranInGrid = true;
      // A shell that asks something before its first prompt (a profile script's "update? [Y/n]") would leave a blank tab.
      if (!this.sawPrompt && this.startupStalled) next = { kind: "grid", reason: "startup" };
      if (this.manualMode) next = this.manualMode;
    }
    const same = next.kind === this.mode.kind && (next.kind === "blocks" || (this.mode.kind === "grid" && this.mode.reason === next.reason));
    if (!same) this.mode = next;
  }

  toggleGrid(): void {
    if (!this.isNative || !this.isRunning) return;
    this.manualMode = this.mode.kind === "grid" ? { kind: "blocks" } : { kind: "grid", reason: "manual" };
    this.refreshMode();
    this.changed();
  }

  write(data: string): void {
    if (!this.isRunning) return;
    if (this.awaitingExit !== null) this.typedWhileAwaiting = true;
    if (data.includes("\x03") && this.blocks.markInterrupted()) this.changed();
    this.send(data);
  }

  /** Bytes for the shell, in order. Until the shell exists they wait, so nothing typed while it starts is lost. */
  private send(data: string): void {
    if (this.spawned) this.opts.backend.write(this.id, data);
    else this.queued.push(data);
  }

  /** The keystrokes that put one command on the shell's line and run it. */
  private lineBytes(text: string): string {
    if (this.shell === "cmd") return `${clearLineFor("cmd")}${cmdCommandLine(sanitize(text).replace(/\n+$/, ""))}\r`;
    return inputBytes(text, this.engine.term.modes.bracketedPasteMode, clearLineFor(this.shell));
  }

  submit(text: string): boolean {
    if (!this.isRunning || !this.isNative || this.blocks.running || !(this.atPrompt || this.sawPrompt)) return false;
    if (text.trim() === "") return false;
    this.atPrompt = false;
    this.opts.history.append(text);
    this.send(this.lineBytes(text));
    return true;
  }

  paste(text: string): void {
    const bytes = pasteBytes(text, this.engine.term.modes.bracketedPasteMode);
    if (bytes !== "") this.write(bytes);
  }

  rerun(id: number): RerunDecision {
    const block = this.blocks.block(id);
    if (!block) return { ok: false, refusal: REFUSAL_EMPTY };
    const decision = decideRerun(block.command, this.engine.term.modes.bracketedPasteMode, this.isRunning && !this.blocks.running);
    if (decision.ok) {
      this.atPrompt = false;
      this.opts.history.append(block.command);
      this.send(this.lineBytes(block.command));
    }
    return decision;
  }

  clearBlocks(): void {
    this.blocks.replace([]);
    this.selectedBlockId = null;
    this.picked.clear();
    this.live = null;
    this.changed();
  }

  /** "replace" is a plain click, "toggle" is Ctrl+click, "range" is Shift+click from the last plain click. */
  selectBlock(id: number | null, how: "replace" | "toggle" | "range" = "replace"): void {
    if (id === null || how === "replace" || this.selectedBlockId === null) {
      this.rangeEnd = null;
      if (this.selectedBlockId === id && this.picked.size === 0) return;
      this.selectedBlockId = id;
      this.picked.clear();
    } else if (how === "toggle") {
      this.rangeEnd = null;
      const all = new Set(this.selectedIds);
      if (all.has(id)) all.delete(id);
      else all.add(id);
      this.picked = all;
      // Toggling the anchor off hands it to another picked block, or clears it.
      this.selectedBlockId = all.has(id) ? id : (([...all].pop() ?? null));
    } else {
      const ids = this.blocks.blocks.map((b) => b.id);
      const from = ids.indexOf(this.selectedBlockId);
      const to = ids.indexOf(id);
      if (from < 0 || to < 0) return;
      this.picked = new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
      this.rangeEnd = id;
    }
    this.changed();
  }

  /** Every selected block, in the order they appear. */
  get selectedIds(): ReadonlySet<number> {
    const all = new Set(this.picked);
    if (this.selectedBlockId !== null) all.add(this.selectedBlockId);
    return new Set(this.blocks.blocks.filter((b) => all.has(b.id)).map((b) => b.id));
  }

  get canSubmit(): boolean {
    return this.isRunning && this.isNative && !this.blocks.running && (this.atPrompt || this.sawPrompt);
  }

  setDirectoryFromReport(report: string): void {
    const path = localDirectoryFromReport(report);
    if (path && path !== this.directory) {
      this.directory = path;
      this.engine.setDirectory?.(path);
      this.onDirectory?.(path);
      this.changed();
    }
  }
}
