import type { ServerEvent } from "./api/types";
import { allows, offer, noticeFor, preview, type Notice, type NoticeSettings } from "./notices";

const all: NoticeSettings = { reply: true, telegram: true, reminder: true, update: true, approval: true, meeting: true, invite: true, doNotDisturb: false };
const notice = (id: string): Notice => ({ sourceId: id, kind: "reply", title: "Ada", preview: id, conversationId: null });

describe("notices", () => {
  it("respects the kind switch and do-not-disturb", () => {
    expect(allows(all, "reply")).toBe(true);
    expect(allows({ ...all, reply: false }, "reply")).toBe(false);
    expect(allows({ ...all, doNotDisturb: true }, "approval")).toBe(false);
  });

  it("flattens and truncates the preview", () => {
    expect(preview("a\n\n  b   c")).toBe("a b c");
    expect(preview("x".repeat(200))).toHaveLength(140);
    expect(preview("x".repeat(200)).endsWith("…")).toBe(true);
  });

  it("replaces a notice from the same source and keeps at most three waiting", () => {
    expect(offer([notice("a")], { ...notice("a"), preview: "novo" })).toEqual([{ ...notice("a"), preview: "novo" }]);
    const queue = ["a", "b", "c", "d", "e"].reduce((q, id) => offer(q, notice(id)), [] as Notice[]);
    expect(queue.map((n) => n.sourceId)).toEqual(["a", "c", "d", "e"]);
  });

  it("turns replies and approvals into notices and ignores the rest", () => {
    const titleOf = (id: string) => (id === "c1" ? "Receita" : undefined);
    const result: ServerEvent = { conversation_id: "c1", type: "result", usage: {}, text: "feito", is_error: false };
    expect(noticeFor(result, titleOf)).toMatchObject({ kind: "reply", title: "Receita", preview: "feito", conversationId: "c1" });
    expect(noticeFor({ ...result, conversation_id: "c9" }, titleOf)?.title).toBe("Wisp");
    expect(noticeFor({ ...result, is_error: true }, titleOf)).toBeNull();
    expect(noticeFor({ ...result, text: " " }, titleOf)).toBeNull();
    const ask: ServerEvent = { conversation_id: "c1", type: "permission_request", request_id: "r", tool_name: "Bash", input: {}, summary: "rodar ls", asker: "Codex" };
    expect(noticeFor(ask, titleOf)).toMatchObject({ kind: "approval", title: "O Codex precisa da tua aprovação", preview: "Quer rodar ls" });
    expect(noticeFor({ conversation_id: "c1", type: "title", title: "x" }, titleOf)).toBeNull();
  });
});
