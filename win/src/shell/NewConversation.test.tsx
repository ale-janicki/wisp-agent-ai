import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { FakeEventSource, fakeFetch } from "../test/fakes";
import { WispSession } from "../WispSession";
import { PanelShell } from "./PanelShell";
import { SELECTED_KEY } from "./useSelectedFeature";

const info = { port: 4242, token: "tok" };

function Shell() {
  const [draft, setDraft] = useState("");
  const { impl } = fakeFetch({
    "GET /conversations": () => ({ items: [{ id: "c1", title: "Ada", updated_at: "x", engine: "claude" }] }),
    "GET /conversations/c1": () => ({ id: "c1", title: "Ada", messages: [{ role: "user", blocks: [{ type: "text", text: "oi Ana" }] }] }),
  });
  const deps = { fetchImpl: impl, createSource: (u: string) => new FakeEventSource(u) as unknown as EventSource };
  return (
    <WispSession info={info} deps={deps} onSummary={() => {}}>
      {(session, bus) => (
        <PanelShell
          value={{ info, bus, session, draft, setDraft, focusComposer: false }}
          windowed={false}
          onToggleWindow={() => {}}
          status={{ label: "Pronto", tone: "ok" }}
        />
      )}
    </WispSession>
  );
}

beforeEach(() => {
  FakeEventSource.reset();
  localStorage.clear();
});

describe("Ctrl+N", () => {
  it("starts a new conversation and goes to Conversa from any tab", async () => {
    localStorage.setItem(SELECTED_KEY, "conversa");
    render(<Shell />);
    act(() => FakeEventSource.last().open());
    await userEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    expect(await screen.findByText("oi Ana")).toBeInTheDocument();

    await userEvent.keyboard("{Control>}n{/Control}");
    await waitFor(() => expect(screen.queryByText("oi Ana")).not.toBeInTheDocument());
    expect(screen.getByText("Pergunte qualquer coisa ao Wisp")).toBeInTheDocument();
  });
});
