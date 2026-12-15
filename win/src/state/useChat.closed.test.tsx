import { act, renderHook, waitFor } from "@testing-library/react";
import { FakeEventSource, fakeFetch } from "../test/fakes";
import { useChat } from "./useChat";

const info = { port: 4242, token: "tok" };

beforeEach(() => FakeEventSource.reset());

describe("a message right after a new conversation was asked for", () => {
  it("goes to a new conversation, not to the closed one that was open a moment before", async () => {
    const { impl, calls } = fakeFetch({
      "GET /conversations": () => ({ items: [{ id: "old", title: "Velha", updated_at: "x", engine: "claude", closed: true }] }),
      "GET /conversations/old": () => ({ id: "old", title: "Velha", messages: [], closed: true }),
      "POST /conversations": () => ({ id: "fresh" }),
      "GET /conversations/fresh": () => ({ id: "fresh", title: "", messages: [] }),
      "POST /conversations/fresh/messages": () => undefined,
    });
    const { result } = renderHook(() => useChat(info, { fetchImpl: impl, createSource: (u) => new FakeEventSource(u) as unknown as EventSource }));
    await act(async () => void (await result.current.open("old")));
    expect(result.current.state.closed).toBe(true);

    await act(async () => {
      result.current.newConversation();
      await result.current.send("oi");
    });

    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/conversations/fresh/messages")).toBe(true));
    expect(calls.some((c) => c.path === "/conversations/old/messages")).toBe(false);
    expect(result.current.state.currentId).toBe("fresh");
  });
});
