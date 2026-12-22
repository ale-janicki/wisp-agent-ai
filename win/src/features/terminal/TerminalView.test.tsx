import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { buildStore, type Preferences, type TerminalStore } from "./store";
import { b64, headlessEngine, ScriptedBackend } from "./testSupport";
import { mayMoveFocus } from "./PaneArea";
import { TerminalView } from "./TerminalView";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(navigator, { clipboard: { writeText: async () => undefined } });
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
  backend.programs = ["node"];
  const store = buildStore({
    backend,
    createEngine: (size) => headlessEngine({ cols: Math.min(size.cols, 40), rows: 8 }),
    prefs,
    home: "C:\\Users\\dev",
    shells: [
      { id: "pwsh", label: "PowerShell 7" },
      { id: "cmd", label: "Prompt de Comando" },
    ],
    storage: { load: () => "C:\\work", save: () => {} },
  });
  store.workspace.openFirstIfNeeded();
  return { backend, store };
}

const prompt = (b: ScriptedBackend) => b.mark("cwd=file:///C:/work") + b.mark("A") + "PS C:\\work> " + b.mark("B");
const spawned = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
async function ready(store: TerminalStore, backend: ScriptedBackend) {
  await spawned();
  await act(async () => {
    backend.output(prompt(backend));
    await store.workspace.selected!.whenIdle();
  });
}

describe("TerminalView", () => {
  it("shows the tab list with Nova aba, the tab, its folder and the editor", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const tabs = screen.getByRole("navigation", { name: "Abas do terminal" });
    expect(within(tabs).getByText("Nova aba")).toBeInTheDocument();
    expect(within(tabs).getByText("work")).toBeInTheDocument();
    expect(screen.getByLabelText("Linha de comando")).toHaveAttribute("placeholder", "Digite um comando (⇧↩ para nova linha)");
  });

  it("runs the line typed in the editor and shows the command as a block with its output", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.type(screen.getByLabelText("Linha de comando"), "echo oi{Enter}");
    expect(backend.writes).toEqual(["\x1becho oi\r"]);
    await act(async () => {
      backend.output(backend.mark(`cmd=${b64("echo oi")}`) + backend.mark("C") + "\r\noi\r\n");
      await store.workspace.selected!.whenIdle();
    });
    expect(screen.getByLabelText("Linha de comando")).toHaveAttribute("placeholder", "Comando em execução: as teclas vão para o programa");
    await act(async () => {
      backend.output(backend.mark("D;0") + prompt(backend));
      await store.workspace.selected!.whenIdle();
    });
    const block = within(screen.getByTestId("blocks")).getByRole("article");
    expect(within(block).getByText("echo oi")).toBeInTheDocument();
    expect(within(block).getByText("oi")).toBeInTheDocument();
    expect(within(block).getByLabelText("Terminou")).toBeInTheDocument();
    expect(screen.getByLabelText("Linha de comando")).toBeEnabled();
  });

  it("Tab completes a file name, shows several as a menu", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const input = screen.getByLabelText("Linha de comando");
    await user.type(input, "type re");
    await user.keyboard("{Tab}");
    await waitFor(() => expect(input).toHaveValue("type re"));
    await user.keyboard("{Tab}");
    await waitFor(() => expect(input).toHaveValue("type readme.md "));
  });

  it("the up arrow brings back what was run, and Ctrl+R searches the history", async () => {
    const { backend, store } = setup();
    store.history.append("git status");
    store.history.append("dir");
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const input = screen.getByLabelText("Linha de comando");
    await user.click(input);
    await user.keyboard("{ArrowUp}");
    expect(input).toHaveValue("dir");
    await user.keyboard("{ArrowUp}");
    expect(input).toHaveValue("git status");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(input).toHaveValue("");
    await user.keyboard("{Control>}r{/Control}gi");
    expect(screen.getByRole("listbox", { name: "Ctrl+R gi" })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(input).toHaveValue("git status");
  });

  it("Ctrl+C with nothing selected interrupts the command", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}c{/Control}");
    expect(backend.writes).toContain("\x03");
  });

  it("Ctrl+T opens another tab and Ctrl+1 goes back to the first", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}t{/Control}");
    expect(store.workspace.layout.tabs).toHaveLength(2);
    await user.keyboard("{Control>}1{/Control}");
    expect(store.workspace.layout.selectedTabId).toBe(store.workspace.layout.tabs[0]!.id);
  });

  it("Ctrl+Shift+W closes the pane and Ctrl+Shift+T brings the tab back", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}{Shift>}w{/Shift}{/Control}");
    expect(store.workspace.layout.tabs).toHaveLength(0);
    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
    expect(store.workspace.layout.tabs).toHaveLength(1);
  });

  it("Ctrl+W deletes a word and does not close anything", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const input = screen.getByLabelText("Linha de comando") as HTMLTextAreaElement;
    await user.type(input, "git status");
    await user.keyboard("{Control>}w{/Control}");
    expect(input).toHaveValue("git ");
    expect(store.workspace.layout.tabs).toHaveLength(1);
  });

  it("Ctrl+Backspace deletes a word, Ctrl+A and Ctrl+E go to the start and the end of the line", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const input = screen.getByLabelText("Linha de comando") as HTMLTextAreaElement;
    await user.type(input, "echo Ada");
    await user.keyboard("{Control>}{Backspace}{/Control}");
    expect(input).toHaveValue("echo ");
    await user.keyboard("{Control>}a{/Control}");
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 0]);
    await user.keyboard("{Control>}e{/Control}");
    expect([input.selectionStart, input.selectionEnd]).toEqual([5, 5]);
  });

  it("Ctrl+U, Ctrl+K and Ctrl+D edit the current line only", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const input = screen.getByLabelText("Linha de comando") as HTMLTextAreaElement;
    await user.type(input, "one two{Shift>}{Enter}{/Shift}three four");
    expect(input).toHaveValue("one two\nthree four");
    input.setSelectionRange(14, 14);
    await user.keyboard("{Control>}u{/Control}");
    expect(input).toHaveValue("one two\nfour");
    input.setSelectionRange(8, 8);
    await user.keyboard("{Control>}k{/Control}");
    expect(input).toHaveValue("one two\n");
    input.setSelectionRange(1, 1);
    await user.keyboard("{Control>}d{/Control}");
    expect(input).toHaveValue("oe two\n");
    expect(backend.writes).toEqual([]);
  });

  it("Ctrl+D on an empty line ends the shell input", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}d{/Control}");
    expect(backend.writes).toEqual(["\x04"]);
  });

  it("colours the command green when it exists and red when it does not, as the line is typed", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.type(screen.getByLabelText("Linha de comando"), "node --version ./x");
    const syntax = screen.getByTestId("syntax");
    await waitFor(() => expect(within(syntax).getByText("node")).toHaveAttribute("data-syntax", "command"));
    expect(within(syntax).getByText("--version")).toHaveAttribute("data-syntax", "flag");
    expect(within(syntax).getByText("./x")).toHaveAttribute("data-syntax", "path");
    await user.type(screen.getByLabelText("Linha de comando"), "{Control>}u{/Control}zzzz");
    expect(within(syntax).getByText("zzzz")).toHaveAttribute("data-syntax", "unknown");
  });

  it("Ctrl+C with the line empty and blocks picked copies them instead of interrupting", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    const copied: string[] = [];
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text: string) => void copied.push(text));
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.type(screen.getByLabelText("Linha de comando"), "echo oi{Enter}");
    await act(async () => {
      backend.output(backend.mark(`cmd=${b64("echo oi")}`) + backend.mark("C") + "\r\noi\r\n" + backend.mark("D;0") + prompt(backend));
      await store.workspace.selected!.whenIdle();
    });
    backend.writes.length = 0;
    await user.click(screen.getByText("echo oi"));
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}c{/Control}");
    expect(copied).toEqual(["echo oi\noi"]);
    expect(backend.writes).toEqual([]);
    await user.keyboard("{Escape}");
    expect(store.workspace.selected!.selectedIds.size).toBe(0);
    await user.keyboard("{Control>}c{/Control}");
    expect(backend.writes).toEqual(["\x03"]);
  });

  it("while a command runs the editor asks for the answer and sends the keys to the program", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.type(screen.getByLabelText("Linha de comando"), "ask{Enter}");
    await act(async () => {
      backend.output(backend.mark(`cmd=${b64("ask")}`) + backend.mark("C") + "\r\nNome: ");
      await store.workspace.selected!.whenIdle();
    });
    const input = screen.getByLabelText("Linha de comando");
    expect(input).toHaveAttribute("placeholder", "Digite a resposta para o programa");
    backend.writes.length = 0;
    await user.type(input, "Ada{Enter}");
    expect(backend.writes.join("")).toBe("Ada\r");
  });

  async function runAsk(backend: ScriptedBackend, store: TerminalStore) {
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.type(screen.getByLabelText("Linha de comando"), "ask{Enter}");
    await act(async () => {
      backend.output(backend.mark(`cmd=${b64("ask")}`) + backend.mark("C") + "\r\nNome: ");
      await store.workspace.selected!.whenIdle();
    });
    backend.writes.length = 0;
    return { user, input: screen.getByLabelText("Linha de comando") };
  }

  it("while a command runs Ctrl+W goes to the program, but Ctrl+T opens a tab (as on the Mac) and so does Ctrl+Alt+T", async () => {
    const { backend, store } = setup();
    const { user } = await runAsk(backend, store);
    await user.keyboard("{Control>}w{/Control}");
    expect(backend.writes.join("")).toBe("\x17");
    expect(store.workspace.layout.tabs).toHaveLength(1);
    await user.keyboard("{Control>}t{/Control}");
    expect(backend.writes.join("")).toBe("\x17");
    expect(store.workspace.layout.tabs).toHaveLength(2);
    await user.keyboard("{Control>}{Alt>}t{/Alt}{/Control}");
    expect(store.workspace.layout.tabs).toHaveLength(3);
  });

  it("the tab shortcuts work with nothing focused in the terminal, but not while another field is being typed in", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="fora" />
        <TerminalView store={store} />
      </>,
    );
    await ready(store, backend);
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard("{Control>}t{/Control}");
    expect(store.workspace.layout.tabs).toHaveLength(2);
    await user.keyboard("{Control>}1{/Control}");
    expect(store.workspace.layout.selectedTabId).toBe(store.workspace.layout.tabs[0]!.id);
    await user.click(screen.getByLabelText("fora"));
    await user.keyboard("{Control>}t{/Control}");
    expect(store.workspace.layout.tabs).toHaveLength(2);
  });

  it("forwards Ctrl+Left, Ctrl+Backspace and AltGr characters to the program", async () => {
    const { backend, store } = setup();
    const { input } = await runAsk(backend, store);
    fireEvent.keyDown(input, { key: "ArrowLeft", ctrlKey: true });
    fireEvent.keyDown(input, { key: "ArrowRight", ctrlKey: true });
    fireEvent.keyDown(input, { key: "Backspace", ctrlKey: true });
    fireEvent.keyDown(input, { key: "@", ctrlKey: true, altKey: true });
    expect(backend.writes).toEqual(["\x1b[1;5D", "\x1b[1;5C", "\x17", "@"]);
  });

  it("sends a dead-key composition as one character", async () => {
    const { backend, store } = setup();
    const { input } = await runAsk(backend, store);
    fireEvent.compositionStart(input);
    fireEvent.input(input, { target: { value: "´" }, isComposing: true });
    fireEvent.input(input, { target: { value: "á" }, isComposing: true });
    fireEvent.compositionEnd(input, { data: "á" });
    expect(backend.writes).toEqual(["á"]);
  });

  it("the answer hint follows the cursor", async () => {
    const { backend, store } = setup();
    const { input } = await runAsk(backend, store);
    expect(input).toHaveAttribute("placeholder", "Digite a resposta para o programa");
    await act(async () => {
      backend.output("Ada\r\n");
      await store.workspace.selected!.whenIdle();
    });
    await waitFor(() => expect(input).toHaveAttribute("placeholder", "Comando em execução: as teclas vão para o programa"));
  });

  it("Ctrl+click on a selected block deselects it and moves the anchor", async () => {
    const { backend, store } = setup();
    const session = store.workspace.selected!;
    await ready(store, backend);
    for (const name of ["one", "two"]) {
      await act(async () => {
        backend.output(backend.mark(`cmd=${b64(`echo ${name}`)}`) + backend.mark("C") + `\r\n${name}\r\n` + backend.mark("D;0") + prompt(backend));
        await session.whenIdle();
      });
    }
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    const rows = within(screen.getByTestId("blocks")).getAllByRole("article");
    await user.click(rows[0]!);
    await user.keyboard("{Control>}");
    await user.click(rows[1]!);
    expect(session.selectedIds.size).toBe(2);
    await user.click(rows[1]!);
    expect([...session.selectedIds]).toEqual([session.blocks.blocks[0]!.id]);
    expect(session.selectedBlockId).toBe(session.blocks.blocks[0]!.id);
    await user.click(rows[0]!);
    await user.keyboard("{/Control}");
    expect(session.selectedIds.size).toBe(0);
    expect(session.selectedBlockId).toBeNull();
  });

  it("Shift+click selects a range of blocks and Ctrl+Shift+C copies them together", async () => {
    const { backend, store } = setup();
    const session = store.workspace.selected!;
    await ready(store, backend);
    for (const name of ["one", "two", "three"]) {
      await act(async () => {
        backend.output(backend.mark(`cmd=${b64(`echo ${name}`)}`) + backend.mark("C") + `\r\n${name}\r\n` + backend.mark("D;0") + prompt(backend));
        await session.whenIdle();
      });
    }
    const user = userEvent.setup();
    const copied: string[] = [];
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (t: string) => void copied.push(t));
    render(<TerminalView store={store} />);
    const rows = within(screen.getByTestId("blocks")).getAllByRole("article");
    await user.click(rows[0]!);
    await user.keyboard("{Shift>}");
    await user.click(rows[2]!);
    await user.keyboard("{/Shift}");
    expect(session.selectedIds.size).toBe(3);
    await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}");
    expect(copied[0]).toContain("echo one");
    expect(copied[0]).toContain("echo three");
  });

  it("splits the pane with Ctrl+Shift+D and closes it with Ctrl+Shift+W", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}{Shift>}d{/Shift}{/Control}");
    expect(store.workspace.layout.selectedTab!.sessions).toHaveLength(2);
    expect(screen.getAllByRole("separator")).toHaveLength(1);
    await user.keyboard("{Control>}{Shift>}w{/Shift}{/Control}");
    expect(store.workspace.layout.selectedTab!.sessions).toHaveLength(1);
  });

  async function finished(backend: ScriptedBackend, store: TerminalStore, command: string, output: string, code: number) {
    await act(async () => {
      backend.output(backend.mark(`cmd=${b64(command)}`) + backend.mark("C") + `\r\n${output}\r\n` + backend.mark(`D;${code}`) + prompt(backend));
      await store.workspace.selected!.whenIdle();
    });
  }

  it("a failed block is red, a successful one is not", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await finished(backend, store, "ok", "fine", 0);
    await finished(backend, store, "boom", "bad", 3);
    const rows = document.querySelectorAll("[data-block]");
    expect([...rows].map((r) => r.getAttribute("data-failed"))).toEqual(["false", "true"]);
  });

  it("right click selects the block and opens a menu with Executar de novo", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await finished(backend, store, "echo oi", "oi", 0);
    fireEvent.contextMenu(screen.getByText("echo oi"));
    expect(store.workspace.selected!.selectedIds.size).toBe(1);
    expect(screen.getByRole("menuitem", { name: "Executar de novo" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Colar de novo" })).toBeNull();
    backend.writes.length = 0;
    await user.click(screen.getByRole("menuitem", { name: "Executar de novo" }));
    expect(backend.writes.join("")).toContain("echo oi");
  });

  it("search counts occurrences, ignores case and accents, highlights them and steps with Enter", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await finished(backend, store, "echo ação", "AÇÃO e ação", 0);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}f{/Control}");
    const find = screen.getByLabelText("Buscar nos blocos");
    await user.type(find, "acao");
    expect(screen.getByText("1/3")).toBeInTheDocument();
    const marks = document.querySelectorAll("[data-mark]");
    expect(marks).toHaveLength(3);
    expect(document.querySelectorAll('[data-mark="current"]')).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(screen.getByText("2/3")).toBeInTheDocument();
    await user.keyboard("{Shift>}{Enter}{/Shift}{Shift>}{Enter}{/Shift}");
    expect(screen.getByText("3/3")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByLabelText("Buscar nos blocos")).toBeNull();
    expect(document.querySelectorAll("[data-mark]")).toHaveLength(0);
    expect(screen.getByLabelText("Linha de comando")).toHaveFocus();
  });

  it("with the search open Ctrl+G steps to the next match and Ctrl+Shift+G still toggles the grid", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await finished(backend, store, "echo aa", "aa aa", 0);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}f{/Control}");
    await user.type(screen.getByLabelText("Buscar nos blocos"), "aa");
    expect(screen.getByText("1/3")).toBeInTheDocument();
    await user.keyboard("{Control>}g{/Control}");
    expect(screen.getByText("2/3")).toBeInTheDocument();
    // Ctrl+Shift+G is the grid toggle, not a second way to step.
    await user.keyboard("{Control>}{Shift>}g{/Shift}{/Control}");
    expect(store.workspace.selected!.mode).toEqual({ kind: "grid", reason: "manual" });
  });

  it("a long output is kept whole: no cut at 2000 lines", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const out = Array.from({ length: 2600 }, (_, i) => `line ${i}`).join("\r\n");
    await finished(backend, store, "long", out, 0);
    expect(document.querySelectorAll("[data-line]")).toHaveLength(2600);
    expect(screen.queryByText(/linhas anteriores omitidas/)).toBeNull();
  });

  it("each block shows the prompt the shell drew before its command", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await finished(backend, store, "echo oi", "oi", 0);
    const block = within(screen.getByTestId("blocks")).getByRole("article");
    const shown = block.querySelector("[data-prompt]");
    expect(shown).not.toBeNull();
    expect(shown!.textContent).toBe("PS C:\\work>");
    // The prompt is not part of the output: its lines are not numbered with it.
    expect(shown!.querySelector("[data-line]")).toBeNull();
    expect(block.querySelectorAll("[data-output] [data-line]")).toHaveLength(1);
  });

  it("Escape in the block list drops the selection and hands the keyboard back to the editor", async () => {
    const { backend, store } = setup();
    const session = store.workspace.selected!;
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await finished(backend, store, "echo oi", "oi", 0);
    await user.click(screen.getByText("echo oi"));
    expect(session.selectedIds.size).toBe(1);
    act(() => screen.getByTestId("blocks").focus());
    expect(screen.getByTestId("blocks")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(session.selectedIds.size).toBe(0);
    await waitFor(() => expect(screen.getByLabelText("Linha de comando")).toHaveFocus());
  });

  it("Ctrl+Shift+Up extends the block selection while a command is running", async () => {
    const { backend, store } = setup();
    const session = store.workspace.selected!;
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await finished(backend, store, "echo one", "one", 0);
    await finished(backend, store, "echo two", "two", 0);
    await user.type(screen.getByLabelText("Linha de comando"), "ask{Enter}");
    await act(async () => {
      backend.output(backend.mark(`cmd=${b64("ask")}`) + backend.mark("C") + "\r\nNome: ");
      await session.whenIdle();
    });
    expect(session.isCommandRunning).toBe(true);
    const [one, two] = session.blocks.blocks;
    await user.click(screen.getByText("echo two"));
    await user.click(screen.getByLabelText("Linha de comando"));
    backend.writes.length = 0;
    await user.keyboard("{Control>}{Shift>}{ArrowUp}{/Shift}{/Control}");
    expect([...session.selectedIds]).toEqual([one!.id, two!.id]);
    expect(backend.writes).toEqual([]);
  });

  it("switching to the grid by hand shows the way back for 3 seconds, then it goes", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    expect(screen.queryByTestId("grid-hint")).toBeNull();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await user.click(screen.getByLabelText("Linha de comando"));
      await user.keyboard("{Control>}{Shift>}g{/Shift}{/Control}");
      expect(store.workspace.selected!.mode).toEqual({ kind: "grid", reason: "manual" });
      expect(screen.getByTestId("grid-hint")).toHaveTextContent("Ctrl+Shift+G volta aos blocos");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2900);
      });
      expect(screen.getByTestId("grid-hint")).toHaveStyle({ opacity: "1" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(screen.queryByTestId("grid-hint")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a link that did not open says so in the pane, also while the grid is showing", async () => {
    const { backend, store } = setup();
    const session = store.workspace.selected!;
    render(<TerminalView store={store} />);
    await ready(store, backend);
    act(() => session.toggleGrid());
    expect(session.mode.kind).toBe("grid");
    act(() => session.notify("Não achei src/gone.ts."));
    expect(screen.getByText("Não achei src/gone.ts.")).toBeInTheDocument();
  });

  it("dragging a tab row reorders the tabs", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    act(() => {
      store.workspace.openSession();
      store.workspace.openSession();
    });
    const [a, b, c] = store.workspace.layout.tabs.map((t) => t.id);
    const rows = () => screen.getByRole("navigation", { name: "Abas do terminal" }).querySelectorAll<HTMLElement>("[draggable]");
    const data = { dataTransfer: { setData() {}, effectAllowed: "" } };
    fireEvent.dragStart(rows()[0]!, data);
    fireEvent.dragOver(rows()[2]!, { ...data, clientY: 10_000 });
    fireEvent.drop(rows()[2]!, data);
    expect(store.workspace.layout.tabs.map((t) => t.id)).toEqual([b, c, a]);
  });

  it("dragging a pane by its grip onto the edge of another moves it there", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}{Shift>}d{/Shift}{/Control}");
    const tab = store.workspace.layout.selectedTab!;
    const [first, second] = tab.sessions as [string, string];
    const before = { ...tab.frames[second]! };
    const area = document.querySelector<HTMLElement>('[class*="_area_"]')!;
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000, x: 0, y: 0, toJSON() {} });
    const grips = screen.getAllByRole("button", { name: "Arrastar painel" });
    for (const grip of grips) grip.setPointerCapture = () => {};
    // Grab the focused (second) pane and drop it on the top edge of the first pane.
    const grip = grips[1]!;
    fireEvent.pointerDown(grip, { pointerId: 1, button: 0 });
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 100, clientY: 20 });
    fireEvent.pointerUp(grip, { pointerId: 1, clientX: 100, clientY: 20 });
    const after = store.workspace.layout.selectedTab!.frames;
    expect(after[second]).not.toEqual(before);
    expect(after[second]!.y).toBe(0);
    expect(after[first]!.y).toBeGreaterThan(0);
  });

  it("closing the last tab leaves the empty state with Nova sessão", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByRole("button", { name: "Fechar aba" }));
    expect(screen.getByText("Nenhuma sessão aberta")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Nova sessão" }));
    expect(store.workspace.layout.tabs).toHaveLength(1);
  });

  it("closes the pane when the shell ends by itself, and ⇧ Ctrl+Shift+T brings the tab back", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await act(async () => {
      backend.exit(2);
      await store.workspace.selected!.whenIdle();
    });
    expect(screen.getByText("Nenhuma sessão aberta")).toBeInTheDocument();
    expect(store.workspace.reopenClosedTab()).toBe(true);
  });

  it("shows the error bar with Reabrir when the shell cannot start", async () => {
    const { backend, store } = setup();
    backend.failSpawn = "sem pwsh";
    render(<TerminalView store={store} />);
    store.workspace.openSession();
    await spawned();
    expect(screen.getByText("Não abriu o shell: sem pwsh")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reabrir" })).toBeInTheDocument();
  });
});

describe("TerminalView: tabs width and focus following the mouse", () => {
  it("drags the tabs column between 160 and 320 and remembers it", async () => {
    window.localStorage.removeItem("wisp.terminal.sidebarWidth");
    const { backend, store } = setup();
    const view = render(<TerminalView store={store} />);
    await ready(store, backend);
    const column = screen.getByRole("navigation", { name: "Abas do terminal" });
    const handle = within(column).getByRole("slider", { name: "Largura das abas" });
    fireEvent.mouseDown(handle, { button: 0, clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 160 });
    expect(column.style.width).toBe("260px");
    fireEvent.mouseMove(window, { clientX: 900 });
    expect(column.style.width).toBe("320px");
    fireEvent.mouseMove(window, { clientX: -900 });
    expect(column.style.width).toBe("160px");
    fireEvent.mouseMove(window, { clientX: 140 });
    expect(column.style.width).toBe("240px");
    fireEvent.mouseUp(window);
    expect(window.localStorage.getItem("wisp.terminal.sidebarWidth")).toBe("240");
    fireEvent.mouseMove(window, { clientX: 400 });
    expect(column.style.width).toBe("240px");

    view.unmount();
    render(<TerminalView store={store} />);
    expect(screen.getByRole("navigation", { name: "Abas do terminal" }).style.width).toBe("240px");
  });

  it("resizes with the arrow keys when the handle has focus", async () => {
    window.localStorage.setItem("wisp.terminal.sidebarWidth", "312");
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const handle = screen.getByRole("slider", { name: "Largura das abas" });
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(screen.getByRole("navigation", { name: "Abas do terminal" }).style.width).toBe("320px");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(screen.getByRole("navigation", { name: "Abas do terminal" }).style.width).toBe("288px");
    expect(window.localStorage.getItem("wisp.terminal.sidebarWidth")).toBe("288");
    window.localStorage.removeItem("wisp.terminal.sidebarWidth");
  });

  async function twoPanes() {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const first = store.workspace.layout.focusedSession!;
    store.workspace.split("horizontal");
    await spawned();
    const second = store.workspace.layout.focusedSession!;
    expect(second).not.toBe(first);
    const frames = [...document.querySelectorAll<HTMLElement>("[data-moving]")];
    expect(frames).toHaveLength(2);
    return { store, first, second, frames };
  }

  it("moves the focus to the pane the mouse enters", async () => {
    const { store, first, frames } = await twoPanes();
    fireEvent.mouseEnter(frames[0]!);
    expect(store.workspace.layout.focusedSession).toBe(first);
  });

  it("keeps the focus while a button is held, a tab is being renamed or a field outside the panes is being typed in", async () => {
    const { store, first, second, frames } = await twoPanes();
    fireEvent.mouseEnter(frames[0]!, { buttons: 1 });
    expect(store.workspace.layout.focusedSession).toBe(second);

    const search = screen.getByLabelText("Buscar abas");
    search.focus();
    fireEvent.mouseEnter(frames[0]!);
    expect(store.workspace.layout.focusedSession).toBe(second);

    (search as HTMLInputElement).blur();
    store.workspace.startRenaming(store.workspace.layout.selectedTab!.id);
    fireEvent.mouseEnter(frames[0]!);
    expect(store.workspace.layout.focusedSession).toBe(second);

    store.workspace.cancelRenaming();
    fireEvent.mouseEnter(frames[0]!);
    expect(store.workspace.layout.focusedSession).toBe(first);
  });
});

describe("mayMoveFocus", () => {
  const focusIn = (html: string, pick: string, area?: HTMLElement) => {
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    (host.querySelector(pick) as HTMLElement).focus();
    return { area: area ?? host.querySelector<HTMLElement>("[data-area]"), done: () => host.remove() };
  };

  it("lets hover take the focus from the body, the pane's editor or a plain button", () => {
    const body = focusIn("<div data-area><textarea></textarea></div><button>x</button>", "textarea");
    expect(mayMoveFocus(body.area)).toBe(true);
    body.done();
    const button = focusIn("<div data-area></div><button>x</button>", "button");
    expect(mayMoveFocus(button.area)).toBe(true);
    button.done();
  });

  it("keeps the focus inside a dialog (buttons included), the pane's find bar and fields outside the panes", () => {
    const dialog = focusIn('<div data-area></div><div role="dialog"><button>ok</button></div>', "button");
    expect(mayMoveFocus(dialog.area)).toBe(false);
    dialog.done();
    const modal = focusIn('<div data-area></div><div aria-modal="true"><button>ok</button></div>', "button");
    expect(mayMoveFocus(modal.area)).toBe(false);
    modal.done();
    const find = focusIn('<div data-area><div role="search"><input /></div></div>', "input");
    expect(mayMoveFocus(find.area)).toBe(false);
    find.done();
    const outside = focusIn("<div data-area></div><input />", "input");
    expect(mayMoveFocus(outside.area)).toBe(false);
    outside.done();
  });
});
