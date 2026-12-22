import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { createFeatureBus, type FeatureBus } from "../../api/featureEvents";
import { ShellContext } from "../../shell/context";
import { BrainTab, resetBrainSession } from "./BrainTab";

const revealPath = vi.hoisted(() => vi.fn(async (_path: string) => undefined));
vi.mock("../../shell/bridge", async (original) => ({ ...(await original<typeof import("../../shell/bridge")>()), revealPath }));

const info = { port: 4242, token: "tok" };
const SIDE_TOGGLE = "Backlinks, links, tópicos e tags";

type Vault = { notes: Record<string, string>; bookmarks: string[]; configured: boolean; conflictOnce: boolean; mergeKind?: string; noLinks?: boolean; staleMerge?: boolean; graphGate?: Promise<void>; calls: { method: string; path: string; query: URLSearchParams; body: any }[] };

function sidecar(vault: Vault): typeof fetch {
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    vault.calls.push({ method, path: url.pathname, query: url.searchParams, body });
    const route = `${method} ${url.pathname.replace("/api/brain", "")}`;
    const q = (k: string) => url.searchParams.get(k) ?? "";
    switch (route) {
      case "GET /state":
        return json(vault.configured ? { configured: true, name: "cofre" } : { configured: false });
      case "GET /tree":
        return json({ entries: Object.keys(vault.notes).map((path) => ({ path, is_folder: false, modified: 1, size: 1 })) });
      case "GET /notes":
        return json({ items: Object.keys(vault.notes).map((path) => ({ path, title: path.replace(".md", ""), aliases: [], modified: 1, link: path.replace(".md", "") })) });
      case "GET /tags":
        return json({ tags: { projeto: 1 } });
      case "GET /bookmarks":
        return json({ paths: vault.bookmarks });
      case "PUT /bookmarks":
        vault.bookmarks = body.paths;
        return json({ paths: body.paths });
      case "GET /templates":
        return json({ folder: "Templates", items: [{ path: "Templates/Reuniao.md", title: "Reuniao" }] });
      case "GET /template":
        return json({ text: `## Pauta de ${q("title")}\n` });
      case "GET /note":
        return vault.notes[q("path")] === undefined ? json({}, 404) : json({ path: q("path"), kind: "note", text: vault.notes[q("path")], read_only: null, mtime: 1 });
      case "PUT /note":
        if (vault.staleMerge && body.base === "texto que veio do disco\n") return json({}, 409);
        if (vault.conflictOnce && body.base !== undefined) {
          vault.conflictOnce = false;
          vault.notes[body.path] = "texto que veio do disco\n";
          return json({}, 409);
        }
        vault.notes[body.path] = body.text;
        return json({ mtime: 2 });
      case "GET /outgoing":
        return json({ items: [{ name: "Ana", heading: "", target: "Ana.md" }, { name: "Fantasma", heading: "", target: null }] });
      case "GET /backlinks":
        return json({ items: q("path") === "Ana.md" ? [{ path: "Inicio.md", title: "Inicio", contexts: [{ line: 2, text: "Veja [[Ana]]" }] }] : [] });
      case "GET /properties":
        return json({ has_frontmatter: false, items: [] });
      case "GET /resolve":
        return json({ path: q("name") === "Ana" ? "Ana.md" : null });
      case "POST /task": {
        const lines = vault.notes[body.path]!.split("\n");
        lines[body.line] = lines[body.line]!.replace("[ ]", "[x]");
        vault.notes[body.path] = lines.join("\n");
        return json({ text: vault.notes[body.path], mtime: 3 });
      }
      case "POST /merge":
        return json({ kind: vault.mergeKind ?? "merged", text: `${body.mine}+${body.theirs}` });
      case "POST /trash":
        delete vault.notes[body.path];
        return json({ ok: true });
      case "POST /recover":
        return json({ saved: "x" });
      case "GET /recent":
        return json({ items: Object.keys(vault.notes).map((path) => ({ path, title: path.replace(".md", ""), modified: 1 })) });
      case "GET /graph":
        await vault.graphGate;
        return json({ nodes: [], edges: [] });
      case "POST /rename/preview":
        return json({ id: "p1", from: body.from, to: body.to, is_folder: false, is_complete: true, link_count: vault.noLinks ? 0 : 2, file_count: vault.noLinks ? 0 : 1, skipped: [], drawings: [], edits: vault.noLinks ? [] : [{ path: "Inicio.md", count: 2 }] });
      case "POST /rename/apply":
        vault.notes[body.to] = vault.notes[body.from]!;
        delete vault.notes[body.from];
        return json({ ok: true, path: body.to });
      default:
        return json({ error: `unhandled ${route}` }, 404);
    }
  }) as typeof fetch;
}

let bus: FeatureBus;
const navigate = vi.fn();
const send = vi.fn();

function Harness({ vault }: { vault: Vault }) {
  const [b] = useState(() => (bus = createFeatureBus()));
  return (
    <ShellContext.Provider value={{ info, bus: b, fetchImpl: sidecar(vault), session: { send } as never, draft: "", setDraft: () => {}, focusComposer: false, navigate }}>
      <BrainTab />
    </ShellContext.Provider>
  );
}

const fresh = (over: Partial<Vault> = {}): Vault => ({
  notes: { "Inicio.md": "# Inicio\n\nVeja [[Ana]] e [[Fantasma]].\n\n- [ ] fazer\n", "Ana.md": "# Ana\n\nTexto da Ana.\n" },
  bookmarks: [],
  configured: true,
  conflictOnce: false,
  calls: [],
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  resetBrainSession();
  revealPath.mockClear();
  navigate.mockReset();
  send.mockReset();
});

/** The tab strip only shows with two tabs: opens Ana, then Inicio beside it, goes back to Ana and edits it. */
async function editAnaNextToInicio(typed: string) {
  await userEvent.click((await screen.findAllByText("Ana"))[0]!);
  await screen.findByText("Texto da Ana.");
  fireEvent.contextMenu(within(screen.getByRole("tree")).getByText("Inicio"));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Abrir em nova aba" }));
  await userEvent.click(await screen.findByRole("tab", { name: "Ana" }));
  await screen.findByText("Texto da Ana.");
  await userEvent.keyboard("{Control>}e{/Control}");
  await userEvent.type(await screen.findByRole("textbox", { name: "Texto da nota" }), typed);
}

describe("Brain tab against a fake sidecar", () => {
  it("says so when the brain is not configured", async () => {
    render(<Harness vault={fresh({ configured: false })} />);
    expect(await screen.findByText(/O brain não está configurado/)).toBeInTheDocument();
  });

  it("starts on the overview with the note count, lists recents and opens a note from the tree", async () => {
    render(<Harness vault={fresh()} />);
    expect(await screen.findByText("cofre")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Lista" }));
    expect(await screen.findByText("Recentes")).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("tree")).getByText("Inicio"));
    expect(await screen.findByRole("heading", { level: 1, name: "Inicio" })).toBeInTheDocument();
    // One open tab: the strip stays hidden, as on the Mac.
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  it("follows a wikilink, marks the missing one, and offers to create it", async () => {
    const vault = fresh();
    render(<Harness vault={vault} />);
    await userEvent.click(await screen.findByText("Inicio"));
    const missing = await screen.findByRole("link", { name: "Fantasma" });
    await waitFor(() => expect(missing).toHaveAttribute("title", "Nota que ainda não existe; clique para criar"));
    await userEvent.click(screen.getByRole("link", { name: "Ana" }));
    expect(await screen.findByText("Texto da Ana.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: SIDE_TOGGLE }));
    expect(await screen.findByText("Veja [[Ana]]")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Voltar" }));
    await userEvent.click(await screen.findByRole("link", { name: "Fantasma" }));
    expect(await screen.findByText("A nota “Fantasma” ainda não existe")).toBeInTheDocument();
  });

  it("toggles a task checkbox by writing the file through the sidecar", async () => {
    const vault = fresh();
    render(<Harness vault={vault} />);
    await userEvent.click(await screen.findByText("Inicio"));
    await userEvent.click(await screen.findByRole("checkbox"));
    await waitFor(() => expect(vault.notes["Inicio.md"]).toContain("- [x] fazer"));
    expect(vault.calls.find((c) => c.path === "/api/brain/task")?.body).toEqual({ path: "Inicio.md", line: 4, expected: "- [ ] fazer" });
  });

  it("edits with Ctrl+E and autosaves after the pause", async () => {
    const vault = fresh();
    render(<Harness vault={vault} />);
    await userEvent.click(await screen.findByText("Inicio"));
    await screen.findByRole("heading", { level: 1, name: "Inicio" });
    await userEvent.keyboard("{Control>}e{/Control}");
    const area = await screen.findByRole("textbox", { name: "Texto da nota" });
    await userEvent.type(area, " mais");
    expect(vault.notes["Inicio.md"]).not.toContain("mais");
    await waitFor(() => expect(vault.notes["Inicio.md"]).toContain("mais"), { timeout: 2500 });
    const put = vault.calls.filter((c) => c.method === "PUT").at(-1)!;
    expect(put.body.base).toBe("# Inicio\n\nVeja [[Ana]] e [[Fantasma]].\n\n- [ ] fazer\n");
  });

  it("shows the conflict banner when the disk changed, and merges", async () => {
    const vault = fresh({ conflictOnce: true });
    render(<Harness vault={vault} />);
    await userEvent.click(await screen.findByText("Inicio"));
    await screen.findByRole("heading", { level: 1, name: "Inicio" });
    await userEvent.keyboard("{Control>}e{/Control}");
    await userEvent.type(await screen.findByRole("textbox", { name: "Texto da nota" }), "!");
    expect(await screen.findByText(/Esta nota mudou no disco/, undefined, { timeout: 2500 })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Mesclar" }));
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Texto da nota" }) as HTMLTextAreaElement).value).toContain("+texto que veio do disco"));
    expect(screen.queryByText(/Esta nota mudou no disco/)).not.toBeInTheDocument();
  });

  it("reloads silently when the file changes on disk and nothing was edited", async () => {
    const vault = fresh();
    render(<Harness vault={vault} />);
    await userEvent.click(await screen.findByText("Ana"));
    await screen.findByText("Texto da Ana.");
    vault.notes["Ana.md"] = "# Ana\n\nTexto novo vindo do agente.\n";
    act(() => bus.emit({ feature: "brain", type: "changed", paths: ["Ana.md"] }));
    expect(await screen.findByText("Texto novo vindo do agente.")).toBeInTheDocument();
  });

  it("previews a rename with the link count and applies it", async () => {
    const vault = fresh();
    render(<Harness vault={vault} />);
    await userEvent.click(await screen.findByText("Ana"));
    await screen.findByText("Texto da Ana.");
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Renomear ou mover…" }));
    const field = await screen.findByRole("textbox", { name: "pasta/nome" });
    await userEvent.clear(field);
    await userEvent.type(field, "gente/Ana Maria");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(await screen.findByText(/muda 2 links em 1 nota/)).toBeInTheDocument();
    expect(screen.getByText("Para desfazer, use o histórico do git do brain.")).toBeInTheDocument();
    expect(vault.calls.find((c) => c.path === "/api/brain/rename/preview")?.body).toEqual({ from: "Ana.md", to: "gente/Ana Maria.md" });
    await userEvent.click(screen.getByRole("button", { name: "Mover e atualizar" }));
    await waitFor(() => expect(vault.notes["gente/Ana Maria.md"]).toBeDefined());
    expect(await screen.findByRole("heading", { level: 3, name: "Ana Maria" })).toBeInTheDocument();
  });

  it("applies a rename at once, without a second confirmation, when no link needs rewriting", async () => {
    const vault = fresh({ noLinks: true });
    render(<Harness vault={vault} />);
    await userEvent.click(await screen.findByText("Ana"));
    await screen.findByText("Texto da Ana.");
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Renomear ou mover…" }));
    const field = await screen.findByRole("textbox", { name: "pasta/nome" });
    await userEvent.clear(field);
    await userEvent.type(field, "Ana Maria");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(vault.notes["Ana Maria.md"]).toBeDefined());
    expect(screen.queryByRole("button", { name: "Mover" })).not.toBeInTheDocument();
  });

  it("shows how long ago each recent note changed", async () => {
    const vault = fresh();
    render(<Harness vault={vault} />);
    await userEvent.click(await screen.findByRole("button", { name: "Lista" }));
    expect((await screen.findAllByText(/^\d+ d$/)).length).toBe(2);
  });

  it("opens the note and line handed over by the Tarefas tab", async () => {
    localStorage.setItem("wisp.brain.open", JSON.stringify({ path: "Inicio.md", line: 4 }));
    render(<Harness vault={fresh()} />);
    expect(await screen.findByRole("heading", { level: 1, name: "Inicio" })).toBeInTheDocument();
    expect(localStorage.getItem("wisp.brain.open")).toBeNull();
  });

  it("follows a [[link]] handed over by the Reuniões tab: resolves it and opens the note, or offers to create it", async () => {
    localStorage.setItem("wisp.brain.open", JSON.stringify({ link: { target: "Ana", heading: "" } }));
    const { unmount } = render(<Harness vault={fresh()} />);
    expect(await screen.findByText("Texto da Ana.")).toBeInTheDocument();
    expect(localStorage.getItem("wisp.brain.open")).toBeNull();
    unmount();
    localStorage.setItem("wisp.brain.open", JSON.stringify({ link: { target: "Fantasma", heading: "" } }));
    render(<Harness vault={fresh()} />);
    expect(await screen.findByText("A nota “Fantasma” ainda não existe")).toBeInTheDocument();
  });

  it("sends the question about a note through the chat and goes to the Conversa tab", async () => {
    render(<Harness vault={fresh()} />);
    await userEvent.click(await screen.findByText("Ana"));
    await screen.findByText("Texto da Ana.");
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /Perguntar ao Wisp/ }));
    await userEvent.type(await screen.findByRole("textbox", { name: /Perguntar ao Wisp/ }), "O que ela diz?");
    await userEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toContain("O que ela diz?");
    expect(send.mock.calls[0]![0]).toContain("Nota: Ana.md");
    expect(send.mock.calls[0]![0]).toContain("Texto da Ana.");
    expect(navigate).toHaveBeenCalledWith("conversa");
  });

  it("keeps favourites on the new path after a move, saved to disk", async () => {
    const vault = fresh({ bookmarks: ["Ana.md"] });
    render(<Harness vault={vault} />);
    await userEvent.click((await screen.findAllByText("Ana"))[0]!);
    await screen.findByText("Texto da Ana.");
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Renomear ou mover…" }));
    const field = await screen.findByRole("textbox", { name: "pasta/nome" });
    await userEvent.clear(field);
    await userEvent.type(field, "gente/Ana");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Mover e atualizar" }));
    await waitFor(() => expect(vault.bookmarks).toEqual(["gente/Ana.md"]));
  });

  it("drops a bookmark when its note goes to the trash", async () => {
    const vault = fresh({ bookmarks: ["Ana.md"] });
    render(<Harness vault={vault} />);
    await userEvent.click((await screen.findAllByText("Ana"))[0]!);
    await screen.findByText("Texto da Ana.");
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Mover para o Lixo" }));
    await userEvent.click(await screen.findByRole("button", { name: "Mover para o Lixo" }));
    await waitFor(() => expect(vault.bookmarks).toEqual([]));
  });

  it("leaves a recovery copy when the tab is closed with text the disk refused", async () => {
    const vault = fresh({ conflictOnce: true, mergeKind: "conflict" });
    render(<Harness vault={vault} />);
    await editAnaNextToInicio("minha edicao");
    await userEvent.click(screen.getAllByRole("button", { name: "Fechar aba" })[0]!);
    await waitFor(() => expect(vault.calls.some((c) => c.path === "/api/brain/recover")).toBe(true));
    expect(vault.calls.find((c) => c.path === "/api/brain/recover")?.body.text).toContain("minha edicao");
  });

  it("merges a clean conflict into the disk when the tab is closed, without a recovery copy", async () => {
    const vault = fresh({ conflictOnce: true });
    render(<Harness vault={vault} />);
    await editAnaNextToInicio("minha edicao");
    await userEvent.click(screen.getAllByRole("button", { name: "Fechar aba" })[0]!);
    await waitFor(() => expect(vault.notes["Ana.md"]).toContain("+texto que veio do disco"));
    expect(vault.calls.some((c) => c.path === "/api/brain/recover")).toBe(false);
  });

  it("falls back to the recovery copy when the disk changes again during the merge on close", async () => {
    const vault = fresh({ conflictOnce: true, staleMerge: true });
    render(<Harness vault={vault} />);
    await editAnaNextToInicio("minha edicao");
    await userEvent.click(screen.getAllByRole("button", { name: "Fechar aba" })[0]!);
    await waitFor(() => expect(vault.calls.some((c) => c.path === "/api/brain/recover")).toBe(true));
    expect(vault.calls.find((c) => c.path === "/api/brain/recover")?.body.text).toContain("minha edicao");
    expect(vault.notes["Ana.md"]).toBe("texto que veio do disco\n");
  });

  it("goes back and forward inside one tab only, and disables the buttons with nowhere to go", async () => {
    render(<Harness vault={fresh()} />);
    await userEvent.click((await screen.findAllByText("Inicio"))[0]!);
    await screen.findByRole("heading", { level: 1, name: "Inicio" });
    expect(screen.getByRole("button", { name: "Voltar" })).toBeDisabled();
    await userEvent.click((await screen.findAllByText("Ana"))[0]!);
    await screen.findByText("Texto da Ana.");
    expect(screen.getByRole("button", { name: "Voltar" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Avançar" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Voltar" }));
    await screen.findByRole("heading", { level: 1, name: "Inicio" });
    expect(screen.getByRole("button", { name: "Avançar" })).toBeEnabled();
  });

  it("marks a tab with unsaved edits and clears the mark after the save", async () => {
    render(<Harness vault={fresh()} />);
    await editAnaNextToInicio("x");
    expect(await screen.findByRole("img", { name: "Não salvo" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("img", { name: "Não salvo" })).not.toBeInTheDocument(), { timeout: 2500 });
  });

  it("offers new note, drawing, canvas, folder and properties in the note menu", async () => {
    render(<Harness vault={fresh()} />);
    await userEvent.click((await screen.findAllByText("Ana"))[0]!);
    await screen.findByText("Texto da Ana.");
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    for (const name of ["Nova nota", "Novo desenho", "Novo canvas", "Nova pasta", "Adicionar propriedades à nota"])
      expect(screen.getByRole("menuitem", { name })).toBeEnabled();
  });

  it("shows the outline, links and tags of the note, and lists templates in the menu", async () => {
    render(<Harness vault={fresh()} />);
    await userEvent.click((await screen.findAllByText("Inicio"))[0]!);
    await screen.findByRole("heading", { level: 1, name: "Inicio" });
    await userEvent.click(screen.getByRole("button", { name: SIDE_TOGGLE }));
    await userEvent.click(screen.getByRole("button", { name: "Tópicos" }));
    expect(screen.getAllByText("Inicio").length).toBeGreaterThan(1);
    await userEvent.click(screen.getByRole("button", { name: "Links" }));
    expect(await screen.findByRole("button", { name: /Fantasma \(criar\)/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    expect(await screen.findByRole("menuitem", { name: "Inserir modelo: Reuniao" })).toBeInTheDocument();
  });

  it("toggles the favourite from a star in the note toolbar, saved to disk", async () => {
    const vault = fresh();
    render(<Harness vault={vault} />);
    await userEvent.click((await screen.findAllByText("Ana"))[0]!);
    await screen.findByText("Texto da Ana.");
    const star = screen.getByRole("button", { name: "Favoritar" });
    expect(star).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(star);
    await waitFor(() => expect(vault.bookmarks).toEqual(["Ana.md"]));
    expect(await screen.findByRole("button", { name: "Remover dos favoritos", pressed: true })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remover dos favoritos" }));
    await waitFor(() => expect(vault.bookmarks).toEqual([]));
    expect(screen.getByRole("button", { name: "Favoritar", pressed: false })).toBeInTheDocument();
  });

  describe("notes open in tabs that are not on screen", () => {
    const openInBackground = async (vault: Vault) => {
      render(<Harness vault={vault} />);
      await userEvent.click((await screen.findAllByText("Inicio"))[0]!);
      await screen.findByRole("heading", { level: 1, name: "Inicio" });
      fireEvent.contextMenu(within(screen.getByRole("tree")).getByText("Ana"));
      await userEvent.click(await screen.findByRole("menuitem", { name: "Abrir em nova aba" }));
      await screen.findByText("Texto da Ana.");
      expect(screen.getByRole("tab", { name: "Inicio", selected: false })).toBeInTheDocument();
    };

    it("closes a background tab whose file vanished from the disk, and says so", async () => {
      const vault = fresh();
      await openInBackground(vault);
      delete vault.notes["Inicio.md"];
      act(() => bus.emit({ feature: "brain", type: "changed", paths: ["Inicio.md"] }));
      await waitFor(() => expect(screen.queryByRole("tab", { name: "Inicio" })).not.toBeInTheDocument(), { timeout: 3000 });
      expect(screen.getByText("Inicio.md foi apagada ou movida fora do Wisp.")).toBeInTheDocument();
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 3, name: "Ana" })).toBeInTheDocument();
    });

    it("keeps a background tab whose file only changed, and shows the new text when it comes back", async () => {
      const vault = fresh();
      await openInBackground(vault);
      vault.notes["Inicio.md"] = "# Inicio\n\nTexto novo vindo do agente.\n";
      act(() => bus.emit({ feature: "brain", type: "changed", paths: ["Inicio.md"] }));
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(screen.getByRole("tab", { name: "Inicio" })).toBeInTheDocument();
      await userEvent.click(screen.getByRole("tab", { name: "Inicio" }));
      expect(await screen.findByText("Texto novo vindo do agente.")).toBeInTheDocument();
    });

    it("keeps the tab when the file is back at the second look (an editor rewriting it by delete and create)", async () => {
      const vault = fresh();
      await openInBackground(vault);
      const text = vault.notes["Inicio.md"]!;
      delete vault.notes["Inicio.md"];
      act(() => bus.emit({ feature: "brain", type: "changed", paths: ["Inicio.md"] }));
      await waitFor(() => expect(vault.calls.filter((c) => c.path === "/api/brain/note" && c.query.get("path") === "Inicio.md").length).toBeGreaterThan(1));
      vault.notes["Inicio.md"] = text;
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(screen.getByRole("tab", { name: "Inicio" })).toBeInTheDocument();
    });
  });

  describe("side panel", () => {
    it("is closed by default, opens on the backlinks, and stays open when another note is opened", async () => {
      render(<Harness vault={fresh()} />);
      await userEvent.click((await screen.findAllByText("Ana"))[0]!);
      await screen.findByText("Texto da Ana.");
      expect(screen.queryByRole("complementary", { name: "Painel da nota" })).not.toBeInTheDocument();
      expect(screen.queryByText("Nenhuma nota aponta para esta.")).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: SIDE_TOGGLE }));
      const panel = screen.getByRole("complementary", { name: "Painel da nota" });
      expect(within(panel).getByRole("button", { name: "Backlinks" })).toHaveAttribute("aria-pressed", "true");
      expect(await within(panel).findByText("Veja [[Ana]]")).toBeInTheDocument();
      await userEvent.click(within(panel).getByRole("button", { name: "Links" }));
      expect(await within(panel).findByRole("button", { name: /Fantasma \(criar\)/ })).toBeInTheDocument();
      await userEvent.click(within(screen.getByRole("tree")).getByText("Inicio"));
      await screen.findByRole("heading", { level: 1, name: "Inicio" });
      expect(screen.getByRole("button", { name: SIDE_TOGGLE })).toHaveAttribute("aria-pressed", "true");
      expect(within(screen.getByRole("complementary", { name: "Painel da nota" })).getByRole("button", { name: "Links" })).toHaveAttribute("aria-pressed", "true");
    });

    it("lists the tags of the note and closes with the same toggle", async () => {
      const vault = fresh();
      vault.notes["Ana.md"] = "# Ana\n\nTexto da Ana. #projeto\n";
      render(<Harness vault={vault} />);
      await userEvent.click((await screen.findAllByText("Ana"))[0]!);
      await screen.findByText(/Texto da Ana\./);
      await userEvent.click(screen.getByRole("button", { name: SIDE_TOGGLE }));
      await userEvent.click(screen.getByRole("button", { name: "Tags" }));
      expect(within(screen.getByRole("complementary", { name: "Painel da nota" })).getAllByRole("button", { name: /#projeto/ }).length).toBeGreaterThan(0);
      await userEvent.click(screen.getByRole("button", { name: SIDE_TOGGLE }));
      expect(screen.queryByRole("complementary", { name: "Painel da nota" })).not.toBeInTheDocument();
    });
  });

  describe("graph or list", () => {
    it("starts on the graph at each launch, even if the list was chosen before", async () => {
      localStorage.setItem("wisp.brain.graph", "list");
      render(<Harness vault={fresh()} />);
      expect(await screen.findByRole("button", { name: "Grafo", pressed: true })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Lista", pressed: false })).toBeInTheDocument();
    });

    it("remembers the choice while the app runs and writes nothing to disk for it", async () => {
      const { unmount } = render(<Harness vault={fresh()} />);
      await userEvent.click(await screen.findByRole("button", { name: "Lista" }));
      unmount();
      expect(localStorage.getItem("wisp.brain.graph")).toBeNull();
      render(<Harness vault={fresh()} />);
      expect(await screen.findByRole("button", { name: "Lista", pressed: true })).toBeInTheDocument();
    });

    it("says how many notes it is reading while the graph loads", async () => {
      let release = () => {};
      const vault = fresh({ graphGate: new Promise<void>((resolve) => (release = resolve)) });
      render(<Harness vault={vault} />);
      expect(await screen.findByText("Lendo notas… 2")).toBeInTheDocument();
      release();
      await waitFor(() => expect(screen.queryByText("Lendo notas… 2")).not.toBeInTheDocument());
    });
  });

  describe("links that leave the brain", () => {
    const linked = () =>
      fresh({
        notes: {
          "Links.md": "# Links\n\n[abrir](file:///C:/dados/a%20b.txt) [rede](file://server/share/x.txt) [ssh](ssh://host/x) [js](javascript:alert(1)) [rel](pasta/x.txt)\n",
        },
      });

    it("reveals a file: link in Explorer and never opens it", async () => {
      render(<Harness vault={linked()} />);
      await userEvent.click((await screen.findAllByText("Links"))[0]!);
      await userEvent.click(await screen.findByRole("link", { name: "abrir" }));
      expect(revealPath).toHaveBeenCalledWith("C:\\dados\\a b.txt");
      expect(screen.queryByText(/por segurança/)).not.toBeInTheDocument();
    });

    it("warns, without opening anything, on other schemes, a network share and a relative path", async () => {
      render(<Harness vault={linked()} />);
      await userEvent.click((await screen.findAllByText("Links"))[0]!);
      for (const [name, scheme] of [["ssh", "ssh"], ["js", "javascript"], ["rede", "file"], ["rel", "sem esquema"]] as const) {
        await userEvent.click(await screen.findByRole("link", { name }));
        expect(await screen.findByText(`Não abro links ${scheme}: por segurança.`)).toBeInTheDocument();
      }
      expect(revealPath).not.toHaveBeenCalled();
    });
  });

  it("switches notes with Ctrl+O", async () => {
    render(<Harness vault={fresh()} />);
    await screen.findByText("cofre");
    await userEvent.keyboard("{Control>}o{/Control}");
    const field = await screen.findByRole("textbox", { name: "Ir para uma nota" });
    await userEvent.type(field, "ana{Enter}");
    expect(await screen.findByText("Texto da Ana.")).toBeInTheDocument();
  });
});
