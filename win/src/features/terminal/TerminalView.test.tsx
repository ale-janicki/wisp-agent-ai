import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { buildStore, type Preferences, type TerminalStore } from "./store";
import { b64, headlessEngine, ScriptedBackend } from "./testSupport";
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

  it("Ctrl+Shift+T opens another tab and Ctrl+1 goes back to the first", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
    expect(store.workspace.layout.tabs).toHaveLength(2);
    await user.keyboard("{Control>}1{/Control}");
    expect(store.workspace.layout.selectedTabId).toBe(store.workspace.layout.tabs[0]!.id);
  });

  it("Ctrl+T opens a tab and Ctrl+W closes it", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await user.click(screen.getByLabelText("Linha de comando"));
    await user.keyboard("{Control>}t{/Control}");
    expect(store.workspace.layout.tabs).toHaveLength(2);
    await user.keyboard("{Control>}w{/Control}");
    expect(store.workspace.layout.tabs).toHaveLength(1);
  });

  it("Ctrl+Backspace deletes a word and Ctrl+A selects the whole line", async () => {
    const { backend, store } = setup();
    const user = userEvent.setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    const input = screen.getByLabelText("Linha de comando") as HTMLTextAreaElement;
    await user.type(input, "echo Ada");
    await user.keyboard("{Control>}{Backspace}{/Control}");
    expect(input).toHaveValue("echo ");
    await user.keyboard("{Control>}a{/Control}");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(5);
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

  it("while a command runs Ctrl+W and Ctrl+T go to the program, but Ctrl+Shift+T still opens a tab", async () => {
    const { backend, store } = setup();
    const { user } = await runAsk(backend, store);
    await user.keyboard("{Control>}w{/Control}{Control>}t{/Control}");
    expect(backend.writes.join("")).toBe("\x17\x14");
    expect(store.workspace.layout.tabs).toHaveLength(1);
    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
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

  it("shows the Reabrir bar when the shell ends", async () => {
    const { backend, store } = setup();
    render(<TerminalView store={store} />);
    await ready(store, backend);
    await act(async () => {
      backend.exit(2);
      await store.workspace.selected!.whenIdle();
    });
    expect(screen.getByText("Código de saída 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reabrir" })).toBeInTheDocument();
  });
});
