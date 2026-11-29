import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { FakeEventSource, fakeFetch } from "../../test/fakes";
import { WispSession } from "../../WispSession";
import { ShellContext } from "../../shell/context";
import { ConversaTab } from "./ConversaTab";
import { buildRows } from "./rows";
import type { Message } from "../../api/types";

const bridge = vi.hoisted(() => ({
  openTarget: vi.fn(async () => {}),
  revealPath: vi.fn(async () => {}),
}));
vi.mock("../../shell/bridge", () => bridge);

const info = { port: 4242, token: "tok" };
const sources = { createSource: (u: string) => new FakeEventSource(u) as unknown as EventSource };

function Harness({ deps }: { deps: Parameters<typeof WispSession>[0]["deps"] }) {
  const [draft, setDraft] = useState("");
  return (
    <WispSession info={info} deps={deps} onSummary={() => {}}>
      {(session, bus) => (
        <ShellContext.Provider value={{ info, bus, session, draft, setDraft, focusComposer: true, navigate: () => {} }}>
          <ConversaTab />
        </ShellContext.Provider>
      )}
    </WispSession>
  );
}

const list = {
  "GET /conversations": () => ({
    items: [
      { id: "c1", title: "Ada", updated_at: "x", engine: "claude" },
      { id: "c2", title: "Ana", updated_at: "x", engine: "claude" },
      { id: "c3", title: "Beto", updated_at: "x", engine: "claude" },
    ],
  }),
  "GET /api/settings/pins": () => ({ pins: [] }),
};

const titles = () => screen.getAllByRole("button", { name: /^(Ada|Ana|Beto)/ }).map((b) => b.getAttribute("title"));

beforeEach(() => {
  FakeEventSource.reset();
  Object.values(bridge).forEach((fn) => fn.mockClear());
});

describe("pinning and the row context menu", () => {
  it("pins from the right-click menu, saves the order and moves a pinned row", async () => {
    const saved: string[][] = [];
    const { impl } = fakeFetch({
      ...list,
      "PUT /api/settings/pins": (body) => {
        saved.push((body as { pins: string[] }).pins);
        return { pins: saved.at(-1) };
      },
    });
    render(<Harness deps={{ fetchImpl: impl, ...sources }} />);
    act(() => FakeEventSource.last().open());
    await screen.findByRole("button", { name: /^Ada/ });

    await userEvent.pointer({ target: screen.getByRole("button", { name: /^Beto/ }), keys: "[MouseRight]" });
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Fixar", "Renomear", "Apagar conversa"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Fixar" }));
    await waitFor(() => expect(saved).toEqual([["c3"]]));
    expect(titles()).toEqual(["Beto", "Ada", "Ana"]);
    expect(screen.getByRole("img", { name: "Fixada" })).toBeInTheDocument();

    await userEvent.pointer({ target: screen.getByRole("button", { name: /^Ana/ }), keys: "[MouseRight]" });
    await userEvent.click(screen.getByRole("menuitem", { name: "Fixar" }));
    await waitFor(() => expect(saved.at(-1)).toEqual(["c3", "c2"]));
    expect(titles()).toEqual(["Beto", "Ana", "Ada"]);

    await userEvent.pointer({ target: screen.getByRole("button", { name: /^Ana/ }), keys: "[MouseRight]" });
    expect(screen.getByRole("menuitem", { name: "Mover para baixo" })).toBeDisabled();
    await userEvent.click(screen.getByRole("menuitem", { name: "Mover para cima" }));
    await waitFor(() => expect(saved.at(-1)).toEqual(["c2", "c3"]));
    expect(titles()).toEqual(["Ana", "Beto", "Ada"]);

    await userEvent.pointer({ target: screen.getByRole("button", { name: /^Ana/ }), keys: "[MouseRight]" });
    await userEvent.click(screen.getByRole("menuitem", { name: "Desafixar" }));
    await waitFor(() => expect(saved.at(-1)).toEqual(["c3"]));
  });

  it("loads the saved pins and asks before deleting from the menu", async () => {
    const { impl, calls } = fakeFetch({
      ...list,
      "GET /api/settings/pins": () => ({ pins: ["c2", "c1"] }),
      "DELETE /conversations/c3": () => ({ ok: true }),
    });
    render(<Harness deps={{ fetchImpl: impl, ...sources }} />);
    act(() => FakeEventSource.last().open());
    await waitFor(() => expect(titles()).toEqual(["Ana", "Ada", "Beto"]));

    await userEvent.pointer({ target: screen.getByRole("button", { name: /^Beto/ }), keys: "[MouseRight]" });
    await userEvent.click(screen.getByRole("menuitem", { name: "Apagar conversa" }));
    expect(screen.getByText("Apagar «Beto»?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);

    await userEvent.pointer({ target: screen.getByRole("button", { name: /^Beto/ }), keys: "[MouseRight]" });
    await userEvent.click(screen.getByRole("menuitem", { name: "Apagar conversa" }));
    await userEvent.click(screen.getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/conversations/c3")).toBe(true));
  });
});

describe("Retomar", () => {
  it("shows the failure with a Retomar button that clears it", async () => {
    const { impl } = fakeFetch({
      ...list,
      "GET /conversations/c1": () => ({ id: "c1", title: "Ada", messages: [] }),
    });
    render(<Harness deps={{ fetchImpl: impl, ...sources }} />);
    const es = FakeEventSource.last();
    act(() => es.open());
    await userEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    act(() => es.emit({ conversation_id: "c1", type: "error", message: "a conexão caiu" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("a conexão caiu");
    await userEvent.click(within(alert).getByRole("button", { name: "Retomar" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });
});

describe("links and files in messages", () => {
  const conversation = (text: string) => ({
    ...list,
    "GET /conversations/c1": () => ({
      id: "c1",
      title: "Ada",
      messages: [
        { role: "assistant", blocks: [{ type: "text", text }] },
        {
          role: "user",
          blocks: [
            {
              type: "text",
              text: "[o Ana enviou 1 arquivo(s) pelo Wisp, ja salvos nesta maquina:\n- C:\\wisp\\anexos\\wisp-ab12cd34-nota.txt (wisp-ab12cd34-nota.txt, 1500 bytes)]\n\nleia",
            },
          ],
        },
      ],
    }),
  });

  it("opens web and local links through the shell and ignores other schemes", async () => {
    const { impl } = fakeFetch(conversation("[site](https://example.com/x) e [pasta](C:\\wisp\\docs\\a.pdf) e [ruim](javascript:alert(1))"));
    render(<Harness deps={{ fetchImpl: impl, ...sources }} />);
    act(() => FakeEventSource.last().open());
    await userEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    await userEvent.click(await screen.findByText("site"));
    expect(bridge.openTarget).toHaveBeenCalledWith("https://example.com/x");
    await userEvent.click(screen.getByText("pasta"));
    expect(bridge.openTarget).toHaveBeenLastCalledWith("C:\\wisp\\docs\\a.pdf");
    bridge.openTarget.mockClear();
    await userEvent.click(screen.getByText("ruim"));
    expect(bridge.openTarget).not.toHaveBeenCalled();
  });

  it("opens a file card on click and reveals it from the menu", async () => {
    const { impl } = fakeFetch(conversation("oi"));
    render(<Harness deps={{ fetchImpl: impl, ...sources }} />);
    act(() => FakeEventSource.last().open());
    await userEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    const card = await screen.findByRole("button", { name: /nota\.txt/ });
    await userEvent.click(card);
    expect(bridge.openTarget).toHaveBeenCalledWith("C:\\wisp\\anexos\\wisp-ab12cd34-nota.txt");
    await userEvent.pointer({ target: card, keys: "[MouseRight]" });
    await userEvent.click(screen.getByRole("menuitem", { name: "Mostrar no Explorer" }));
    expect(bridge.revealPath).toHaveBeenCalledWith("C:\\wisp\\anexos\\wisp-ab12cd34-nota.txt");
  });
});

describe("tool calls grouped in one line", () => {
  const user = (blocks: Message["blocks"]): Message => ({ role: "user", blocks });
  const use = (id: string): Message["blocks"][number] => ({ type: "tool_use", id, name: "Bash", input: {} });
  const result = (id: string): Message["blocks"][number] => ({ type: "tool_result", tool_use_id: id, content: "ok" });

  it("merges runs across turns and result messages, and breaks them at visible text", () => {
    const messages: Message[] = [
      user([{ type: "text", text: "faça" }]),
      { role: "assistant", blocks: [{ type: "text", text: "vou" }, use("a")] },
      user([result("a")]),
      { role: "assistant", blocks: [use("b")] },
      user([result("b")]),
      { role: "assistant", blocks: [{ type: "text", text: "pronto" }, use("c")] },
    ];
    const rows = buildRows(messages, [use("d")]);
    expect(rows.map((r) => (r.kind === "tools" ? `tools:${r.entries.map((e) => e.use.id).join("")}` : r.kind))).toEqual([
      "user",
      "text",
      "tools:ab",
      "text",
      "tools:cd",
    ]);
  });
});
