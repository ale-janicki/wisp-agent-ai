import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockList, VIRTUAL_BLOCKS_FROM } from "./BlockList";
import { caretOffsetX, clampMenuLeft } from "./caret";
import { CompletionMenu } from "./CompletionMenu";
import { localDirectoryFromReport } from "./directory";
import { resolveLocalPath } from "./xtermFactory";
import { CommandHistory } from "./history";
import { editorMaxHeight } from "./InputEditor";
import { TerminalSession } from "./session";
import { buildStore, type Preferences, type TerminalStore } from "./store";
import { b64, headlessEngine, ScriptedBackend } from "./testSupport";
import { TerminalView } from "./TerminalView";

const copied: string[] = [];

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  // user-event swaps in a clipboard of its own once it is set up: this one is put back for every test.
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void copied.push(text) }, configurable: true });
});

afterEach(() => {
  copied.length = 0;
  localStorage.clear();
  vi.unstubAllGlobals();
});

class FakeObserver {
  static all: FakeObserver[] = [];
  constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {
    FakeObserver.all.push(this);
  }
  observe() {}
  disconnect() {}
  report(isIntersecting: boolean) {
    this.callback([{ isIntersecting }]);
  }
}

const prompt = (b: ScriptedBackend) => b.mark("cwd=file:///C:/work") + b.mark("A") + "PS C:\\work> " + b.mark("B");

async function sessionWithBlocks(count: number) {
  const backend = new ScriptedBackend();
  const session = new TerminalSession({
    shell: "pwsh",
    directory: "C:\\work",
    home: "C:\\Users\\dev",
    backend,
    history: new CommandHistory(),
    createEngine: (size) => headlessEngine({ cols: Math.min(size.cols, 40), rows: 8 }),
    now: () => 1000,
  });
  session.start({ cols: 40, rows: 8 });
  await new Promise((r) => setTimeout(r, 0));
  backend.output(prompt(backend));
  await session.whenIdle();
  // Finished blocks as the tracker keeps them (reading each off the screen is the session tests' business).
  session.blocks.replace(
    Array.from({ length: count }, (_, i) => ({
      id: i,
      command: `echo ${i}`,
      directory: "C:\\work",
      startedAt: 1000,
      finishedAt: 1000,
      status: { kind: "finished" as const, code: 0 },
      output: [{ text: `out ${i}`, runs: [] }],
      prompt: [],
      dropped: 0,
      interrupted: false,
      rev: 0,
    })),
  );
  return session;
}

describe("the block list on a long session", () => {
  it("draws only the blocks the viewport reaches, plus the last one, and keeps every block's place", async () => {
    FakeObserver.all = [];
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const count = VIRTUAL_BLOCKS_FROM + 20;
    const session = await sessionWithBlocks(count);
    const { container } = render(<BlockList session={session} onNotice={() => {}} marks={new Map()} reveal={null} />);
    expect(container.querySelectorAll("[data-slot]")).toHaveLength(count);
    expect(container.querySelectorAll("article")).toHaveLength(1);
    expect(screen.getByText("echo 59")).toBeInTheDocument();
    act(() => FakeObserver.all[3]!.report(true));
    expect(container.querySelectorAll("article")).toHaveLength(2);
    expect(screen.getByText("echo 3")).toBeInTheDocument();
    act(() => FakeObserver.all[3]!.report(false));
    expect(container.querySelectorAll("article")).toHaveLength(1);
    // A block that is not drawn can still be found by its id, to be scrolled to.
    expect(container.querySelector('[data-slot][data-block="3"]')).not.toBeNull();
    session.dispose();
  });

  it("the block holding the current search match is drawn although it is off screen, with its line", async () => {
    FakeObserver.all = [];
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const session = await sessionWithBlocks(VIRTUAL_BLOCKS_FROM + 5);
    const first = session.blocks.blocks[0]!;
    const reveal = { blockId: first.id, field: "output" as const, line: 0, key: 1 };
    const { container } = render(<BlockList session={session} onNotice={() => {}} marks={new Map()} reveal={reveal} />);
    expect(container.querySelectorAll("article")).toHaveLength(2);
    expect(container.querySelector(`[data-block="${first.id}"] [data-line="0"]`)).not.toBeNull();
    session.dispose();
  });

  it("a short session is drawn whole", async () => {
    FakeObserver.all = [];
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const session = await sessionWithBlocks(5);
    const { container } = render(<BlockList session={session} onNotice={() => {}} marks={new Map()} reveal={null} />);
    expect(container.querySelectorAll("article")).toHaveLength(5);
    session.dispose();
  });

  it("Ctrl+C in the list copies the selected blocks as command and output", async () => {
    const session = await sessionWithBlocks(2);
    render(<BlockList session={session} onNotice={() => {}} marks={new Map()} reveal={null} />);
    session.selectBlock(session.blocks.blocks[1]!.id);
    fireEvent.keyDown(screen.getByTestId("blocks"), { key: "c", ctrlKey: true });
    await waitFor(() => expect(copied).toEqual(["echo 1\nout 1"]));
    session.dispose();
  });
});

describe("the completion menu follows the word", () => {
  it("keeps its left edge at the anchor, inside the room it has", () => {
    expect(clampMenuLeft(40, 100, 300)).toBe(40);
    expect(clampMenuLeft(280, 100, 300)).toBe(200);
    expect(clampMenuLeft(-5, 100, 300)).toBe(0);
    expect(clampMenuLeft(40, 0, 0)).toBe(40);
  });

  it("opens at the anchor it is given", () => {
    const items = [{ insertText: "readme.md", display: "readme.md", kind: "file" as const, replaceRange: [5, 7] as [number, number] }];
    const { rerender } = render(<CompletionMenu items={items} selected={0} anchor={48} onPick={() => {}} />);
    expect(screen.getByRole("listbox").style.left).toBe("48px");
    rerender(<CompletionMenu items={items} selected={0} anchor={null} onPick={() => {}} />);
    expect(screen.getByRole("listbox").style.left).toBe("");
  });

  it("measures where a character starts in the mirrored text", () => {
    const container = document.createElement("div");
    const mirror = document.createElement("div");
    mirror.append("type ", Object.assign(document.createElement("span"), { textContent: "readme.md" }));
    container.append(mirror);
    document.body.append(container);
    const seen: [string, number][] = [];
    const real = document.createRange.bind(document);
    vi.spyOn(document, "createRange").mockImplementation(() => {
      const range = real();
      // jsdom does not lay anything out: these two stand in for the browser's measuring.
      range.getBoundingClientRect = () => ({ left: 0, width: 0, height: 0 }) as DOMRect;
      const start = range.setStart.bind(range);
      range.setStart = (node, offset) => {
        seen.push([(node as Text).data, offset]);
        // Eight pixels a character, the text of one node after the other.
        const before = (node as Text).data === "type " ? 0 : 5;
        range.getClientRects = () => [{ left: 100 + (before + offset) * 8, width: 8, height: 16 } as DOMRect] as unknown as DOMRectList;
        start(node, offset);
      };
      return range;
    });
    expect(caretOffsetX(mirror, container, 5)).toBe(140);
    expect(caretOffsetX(mirror, container, 2)).toBe(116);
    expect(seen).toEqual([["readme.md", 0], ["type ", 2]]);
    vi.restoreAllMocks();
    container.remove();
  });
});

describe("the editor's height", () => {
  it("never passes 40% of the pane, and never goes under one row", () => {
    expect(editorMaxHeight(500)).toBe(200);
    expect(editorMaxHeight(100)).toBe(40);
    expect(editorMaxHeight(30)).toBe(24);
  });
});

const prefs: Preferences = {
  shell: () => "pwsh",
  setShell: () => {},
  hooks: () => true,
  nativeBlocks: () => true,
  tabsCollapsed: () => false,
  setTabsCollapsed: () => {},
};

function setup() {
  const backend = new ScriptedBackend();
  backend.folders["C:\\work"] = [
    { name: "src", isDir: true },
    { name: "readme.md", isDir: false },
  ];
  const store = buildStore({
    backend,
    createEngine: (size) => headlessEngine({ cols: Math.min(size.cols, 40), rows: 8 }),
    prefs,
    home: "C:\\Users\\dev",
    shells: [{ id: "pwsh", label: "PowerShell 7" }],
    storage: { load: () => "C:\\work", save: () => {} },
  });
  store.workspace.openFirstIfNeeded();
  return { backend, store };
}

const spawned = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
async function ready(store: TerminalStore, backend: ScriptedBackend) {
  await spawned();
  await act(async () => {
    backend.output(prompt(backend));
    await store.workspace.selected!.whenIdle();
  });
}

describe("the terminal's keys", () => {
  it("Ctrl+Shift+W closes the focused session and never reaches the app's own Ctrl+Shift+W", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    const appKeys: string[] = [];
    const app = (event: KeyboardEvent) => void (event.key.toLowerCase() === "w" && appKeys.push(event.key));
    document.addEventListener("keydown", app);
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}{Shift>}w{/Shift}{/Control}");
    expect(store.workspace.sessions).toHaveLength(0);
    expect(appKeys).toEqual([]);
    document.removeEventListener("keydown", app);
  });

  it("Ctrl+Shift+W is the terminal's even with nothing to close", async () => {
    const { backend, store } = setup();
    const appKeys: string[] = [];
    const app = (event: KeyboardEvent) => void appKeys.push(event.key);
    document.addEventListener("keydown", app);
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const input = screen.getByLabelText("Linha de comando");
    await userEvent.setup().click(input);
    store.workspace.selected!.close();
    fireEvent.keyDown(input, { key: "W", ctrlKey: true, shiftKey: true });
    expect(appKeys.filter((k) => k === "W")).toEqual([]);
    document.removeEventListener("keydown", app);
  });

  it("on a program's alternate screen Ctrl+T goes to the program, and Ctrl+Alt+T opens a tab anyway (at the prompt Ctrl+T opens one)", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const session = store.workspace.selected!;
    await act(async () => {
      backend.output(backend.mark(`cmd=${b64("mytool")}`) + backend.mark("C") + "\r\n\x1b[?1049h");
      await session.whenIdle();
    });
    expect(session.mode).toEqual({ kind: "grid", reason: "alternateScreen" });
    const host = document.querySelector("[data-terminal]")!;
    fireEvent.keyDown(host, { key: "t", ctrlKey: true });
    expect(store.workspace.layout.tabs).toHaveLength(1);
    fireEvent.keyDown(host, { key: "t", ctrlKey: true, altKey: true });
    expect(store.workspace.layout.tabs).toHaveLength(2);
  });

  it("Ctrl+Shift+C copies the selected block's command only", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const session = store.workspace.selected!;
    session.submit("echo oi");
    await act(async () => {
      backend.output(backend.mark(`cmd=${b64("echo oi")}`) + backend.mark("C") + "\r\noi\r\n" + backend.mark("D;0") + prompt(backend));
      await session.whenIdle();
    });
    act(() => session.selectBlock(session.blocks.blocks[0]!.id));
    fireEvent.keyDown(screen.getByLabelText("Linha de comando"), { key: "C", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(copied).toEqual(["echo oi"]));
  });
});

describe("the tabs column", () => {
  it("the tab's icon is the terminal with a badge for its state, none while idle", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const tabs = screen.getByRole("navigation", { name: "Abas do terminal" });
    expect(within(tabs).getByLabelText("Parado").querySelector("[class*=badge]")).toBeNull();
    await user.type(screen.getByLabelText("Linha de comando"), "node{Enter}");
    await act(async () => {
      backend.output(backend.mark(`cmd=${b64("node")}`) + backend.mark("C") + "\r\n");
      await store.workspace.selected!.whenIdle();
    });
    const icon = within(tabs).getByLabelText("Em execução");
    expect(icon.querySelector("svg")).not.toBeNull();
    expect(icon.querySelector("[class*=badge]")).not.toBeNull();
  });

  it("finds a tab by any part of its full path, not only the shortened one", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const tabs = screen.getByRole("navigation", { name: "Abas do terminal" });
    await user.type(within(tabs).getByLabelText("Buscar abas"), "c:\\work");
    expect(within(tabs).getByText("work")).toBeInTheDocument();
    await user.clear(within(tabs).getByLabelText("Buscar abas"));
    await user.type(within(tabs).getByLabelText("Buscar abas"), "nowhere");
    expect(within(tabs).queryByText("work")).toBeNull();
  });

  it("the folded column shows the selected tab's title", async () => {
    localStorage.setItem("wisp.terminal.tabsCollapsed", "true");
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    expect(screen.getByTestId("selected-tab-title")).toHaveTextContent("work");
  });
});

describe("the panes of a split", () => {
  it("the focused one carries the corner mark and none is dimmed", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    expect(document.querySelectorAll("[class*=activeMark]")).toHaveLength(0);
    act(() => void store.workspace.split("horizontal"));
    expect(document.querySelectorAll("[class*=activeMark]")).toHaveLength(1);
  });
});

describe("a folder named by program output is never a network or device path", () => {
  it("refuses UNC, device and non-local file URLs, and keeps local ones", () => {
    for (const bad of ["file://evil/share/x", "\\\\evil\\share", "//evil/share", "\\\\?\\C:\\x", "\\\\.\\pipe\\x", "file:////evil/share"]) {
      expect(localDirectoryFromReport(bad), bad).toBeNull();
    }
    expect(localDirectoryFromReport("file://PC/C:/work/api")).toBe("C:\\work\\api");
    expect(localDirectoryFromReport("C:\\work")).toBe("C:\\work");
    expect(localDirectoryFromReport("/c/work")).toBe("C:\\work");
  });

  it("a session ignores such a report from the shell and from the host", async () => {
    const session = await sessionWithBlocks(0);
    session.setDirectoryFromReport("file://evil/share/x");
    session.setDirectoryFromReport("\\\\evil\\share");
    expect(session.directory).toBe("C:\\work");
    session.dispose();
  });

  it("a clicked path is never read against a network folder, nor is a network path opened", () => {
    expect(resolveLocalPath("src\\a.ts", "\\\\evil\\share")).toBeNull();
    expect(resolveLocalPath("a.ts", "\\\\?\\C:\\work")).toBeNull();
    expect(resolveLocalPath("\\\\evil\\share\\a.ts", "C:\\work")).toBeNull();
    expect(resolveLocalPath("src\\a.ts", "C:\\work")).toBe("C:\\work\\src\\a.ts");
  });
});

describe("the editor keeps its undo history", () => {
  it("a completion goes through the browser's insertText, so Ctrl+Z can take it back", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    const commands: [string, string | undefined][] = [];
    // jsdom has no editing commands: this one does what the browser's would, on the focused field.
    (document as unknown as { execCommand: unknown }).execCommand = (name: string, _ui?: boolean, value?: string) => {
      commands.push([name, value]);
      const field = document.activeElement as HTMLTextAreaElement;
      field.setRangeText(value ?? "", field.selectionStart, field.selectionEnd, "end");
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      return true;
    };
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const input = screen.getByLabelText("Linha de comando");
    await user.type(input, "type re");
    await user.keyboard("{Tab}{Tab}");
    await waitFor(() => expect(input).toHaveValue("type readme.md "));
    expect(commands.some(([name, value]) => name === "insertText" && value === "readme.md ")).toBe(true);
    delete (document as unknown as { execCommand?: unknown }).execCommand;
  });
});
