import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { SECTION_KEY } from "../settings/SettingsTab";
import { FakeEventSource, fakeFetch } from "../../test/fakes";
import { WispSession } from "../../WispSession";
import { ShellContext } from "../../shell/context";
import { ConversaTab } from "./ConversaTab";

const info = { port: 4242, token: "tok" };
const sources = { createSource: (u: string) => new FakeEventSource(u) as unknown as EventSource };
const blockedReadiness = { state: "claudeMissing", title: "O Claude Code não está instalado", detail: "Instale o Claude Code para conversar.", action: "settings", blocks: true };
const history = { id: "c1", title: "Primeira", messages: [{ role: "user", blocks: [{ type: "text", text: "oi de antes" }] }] };

function Harness({ deps, navigate }: { deps: Parameters<typeof WispSession>[0]["deps"]; navigate: (id: string) => void }) {
  const [draft, setDraft] = useState("");
  return (
    <WispSession info={info} deps={deps} onSummary={() => {}}>
      {(session, bus) => (
        <ShellContext.Provider value={{ info, bus, session, draft, setDraft, focusComposer: false, navigate }}>
          <button type="button" onClick={() => void session.recheck()}>rechecar</button>
          <ConversaTab />
        </ShellContext.Provider>
      )}
    </WispSession>
  );
}

beforeEach(() => {
  FakeEventSource.reset();
  localStorage.clear();
});

describe("Conversa when the engine cannot run", () => {
  it("an empty chat gets the full screen, and its button opens Ajustes on the Modelo section", async () => {
    const navigate = vi.fn();
    localStorage.setItem(SECTION_KEY, "about");
    const { impl } = fakeFetch({ "GET /conversations": () => ({ items: [] }), "GET /readiness": () => blockedReadiness });
    render(<Harness deps={{ fetchImpl: impl, ...sources }} navigate={navigate} />);
    act(() => FakeEventSource.last().open());
    await userEvent.click(await screen.findByRole("button", { name: "Abrir Ajustes > Modelo" }));
    expect(navigate).toHaveBeenCalledWith("settings");
    expect(localStorage.getItem(SECTION_KEY)).toBe("model");
  });

  it("a chat that is open when the engine stops working stays readable and shows the setup band with the same button in place of the composer", async () => {
    const navigate = vi.fn();
    let answer: object = { state: "ready", title: "", detail: "", action: null, blocks: false };
    const { impl } = fakeFetch({
      "GET /conversations": () => ({ items: [{ id: "c1", title: "Primeira", updated_at: "x", engine: "claude" }] }),
      "GET /conversations/c1": () => history,
      "GET /readiness": () => answer,
    });
    render(<Harness deps={{ fetchImpl: impl, ...sources }} navigate={navigate} />);
    act(() => FakeEventSource.last().open());
    await userEvent.click(await screen.findByRole("button", { name: "Primeira" }));
    expect(await screen.findByText("oi de antes")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Pergunte ao Wisp…")).toBeInTheDocument();
    answer = blockedReadiness;
    await userEvent.click(screen.getByRole("button", { name: "rechecar" }));
    const band = await screen.findByRole("status", { name: "Configuração pendente" });
    expect(band).toHaveTextContent("Instale o Claude Code para conversar.");
    expect(screen.queryByPlaceholderText("Pergunte ao Wisp…")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Abrir Ajustes > Modelo" }));
    expect(navigate).toHaveBeenCalledWith("settings");
    expect(localStorage.getItem(SECTION_KEY)).toBe("model");
  });
});

describe("Telegram share", () => {
  it("shows a spinner in place of the button while the conversation is being shared", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const base = fakeFetch({
      "GET /conversations": () => ({ items: [{ id: "c1", title: "Primeira", updated_at: "x", engine: "claude", has_session: true }] }),
      "GET /conversations/c1": () => history,
      "GET /telegram": () => ({ enabled: true, status: { state: "up" }, topics: [], error: null }),
    });
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/telegram/share")) {
        await gate;
        return new Response(JSON.stringify({ thread: 7 }));
      }
      return base.impl(input, init);
    }) as typeof fetch;
    render(<Harness deps={{ fetchImpl: impl, ...sources }} navigate={() => {}} />);
    act(() => FakeEventSource.last().open());
    await userEvent.click(await screen.findByRole("button", { name: "Primeira" }));
    const share = await screen.findByRole("button", { name: "Compartilhar no Telegram" });
    await waitFor(() => expect(share).toBeEnabled());
    await userEvent.click(share);
    expect(await screen.findByRole("img", { name: "Compartilhando no Telegram…" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Compartilhar no Telegram" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Continuar no celular" })).toBeNull();
    await act(async () => release());
    await waitFor(() => expect(screen.queryByRole("img", { name: "Compartilhando no Telegram…" })).toBeNull());
  });
});
