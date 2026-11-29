import type { ServerEvent } from "../api/types";
import { chatReducer, initialChat, movePinned, togglePinned } from "./chat";

describe("pins", () => {
  it("toggles, moves inside the pinned block and forgets a deleted conversation", () => {
    expect(togglePinned(["a"], "b")).toEqual(["a", "b"]);
    expect(togglePinned(["a", "b"], "a")).toEqual(["b"]);
    expect(movePinned(["a", "b", "c"], "c", -2)).toEqual(["c", "a", "b"]);
    expect(movePinned(["a", "b", "c"], "a", 9)).toEqual(["b", "c", "a"]);
    expect(movePinned(["a", "b"], "z", 1)).toEqual(["a", "b"]);
    const state = chatReducer(initialChat, { type: "pins", pins: ["a", "b"] });
    expect(chatReducer(state, { type: "removed", id: "a" }).pins).toEqual(["b"]);
  });

  it("Retomar clears the failure and the stuck status of the open conversation", () => {
    const opened = chatReducer(initialChat, { type: "opened", conversation: { id: "c1", title: "c1", messages: [] } });
    const event: ServerEvent = { conversation_id: "c1", type: "error", message: "caiu" };
    const failed = chatReducer(opened, { type: "event", event });
    expect(failed.error).toBe("caiu");
    expect(failed.status.c1).toBe("error");
    const back = chatReducer(failed, { type: "retried" });
    expect(back.error).toBeNull();
    expect(back.status.c1).toBe("idle");
  });
});
