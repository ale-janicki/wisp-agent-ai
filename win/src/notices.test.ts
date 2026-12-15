import type { ServerEvent } from "./api/types";
import {
  AFTER_HOVER_MS,
  SHOW_MS,
  allows,
  badge,
  deadline,
  dismiss,
  emptyQueue,
  expire,
  hover,
  loudest,
  noticeFor,
  offer,
  preview,
  prune,
  remove,
  take,
  type Notice,
  type NoticeQueue,
  type NoticeSettings,
} from "./notices";

const all: NoticeSettings = { reply: true, telegram: true, reminder: true, update: true, approval: true, meeting: true, invite: true, doNotDisturb: false };
const notice = (id: string, extra: Partial<Notice> = {}): Notice => ({
  sourceId: id,
  kind: "reply",
  title: "Ada",
  preview: id,
  time: 0,
  target: { type: "conversation", id },
  tone: "normal",
  ...extra,
});
const post = (queue: NoticeQueue, n: Notice, now = 0) => offer(queue, n, all, [], now).queue;
const ids = (q: NoticeQueue) => [q.current?.sourceId, ...q.pending.map((n) => n.sourceId)];

describe("notice settings", () => {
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
});

describe("notice queue (the Mac's NoticeQueue)", () => {
  it("shows the first, queues the next and replaces one from the same source", () => {
    const first = offer(emptyQueue, notice("a"), all, [], 0);
    expect(first.outcome).toBe("shown");
    expect(deadline(first.queue)).toBe(SHOW_MS);
    const second = offer(first.queue, notice("b"), all, [], 100);
    expect(second.outcome).toBe("queued");
    const again = offer(second.queue, { ...notice("b"), preview: "novo" }, all, [], 200);
    expect(again.outcome).toBe("updated");
    expect(again.queue.pending[0]!.preview).toBe("novo");
    const same = offer(again.queue, { ...notice("a"), preview: "outro" }, all, [], 300);
    expect(same.outcome).toBe("updated");
    expect(same.queue.current!.preview).toBe("outro");
    expect(deadline(same.queue)).toBe(300 + SHOW_MS);
  });

  it("keeps at most three waiting, dropping the oldest", () => {
    const queue = ["a", "b", "c", "d", "e"].reduce((q, id) => post(q, notice(id)), emptyQueue);
    expect(ids(queue)).toEqual(["a", "c", "d", "e"]);
    expect(badge(queue)).toBe(3);
  });

  it("suppresses what settings forbid and what the screen already shows", () => {
    expect(offer(emptyQueue, notice("a"), { ...all, reply: false }, [], 0).outcome).toBe("suppressed");
    expect(offer(emptyQueue, notice("a"), all, [{ type: "conversation", id: "a" }], 0).outcome).toBe("suppressed");
    expect(offer(emptyQueue, notice("a"), all, [{ type: "conversation", id: "z" }], 0).outcome).toBe("shown");
  });

  it("lets the near-start meeting notice cut the line and never be dropped", () => {
    const meeting = notice("m", { kind: "meeting", tone: "warning", target: { type: "event", id: "m" } });
    const queue = post(post(post(emptyQueue, notice("a")), notice("b")), meeting);
    expect(ids(queue)).toEqual(["m", "a", "b"]);
    const crowded = ["c", "d", "e"].reduce((q, id) => post(q, notice(id)), queue);
    expect(crowded.current!.sourceId).toBe("m");
    expect(crowded.pending).toHaveLength(3);
  });

  it("expires on time and advances to the next", () => {
    const queue = post(post(emptyQueue, notice("a")), notice("b"));
    expect(expire(queue, SHOW_MS - 1)).toBe(queue);
    const next = expire(queue, SHOW_MS);
    expect(ids(next)).toEqual(["b"]);
    expect(deadline(next)).toBe(SHOW_MS * 2);
    expect(expire(next, SHOW_MS * 2).current).toBeNull();
  });

  it("stops the clock while hovering and gives two more seconds after", () => {
    const queue = post(emptyQueue, notice("a"));
    const held = hover(queue, true, 5000);
    expect(deadline(held)).toBeNull();
    expect(expire(held, 99999)).toBe(held);
    const freed = hover(held, false, 20000);
    expect(deadline(freed)).toBe(20000 + AFTER_HOVER_MS);
    const late = hover(post(emptyQueue, notice("a")), true, 100);
    expect(deadline(hover(late, false, 200))).toBe(6100);
    expect(hover(emptyQueue, true, 0)).toBe(emptyQueue);
  });

  it("dismisses, removes wherever it is, and takes the one on screen", () => {
    const queue = ["a", "b", "c"].reduce((q, id) => post(q, notice(id)), emptyQueue);
    expect(ids(dismiss(queue, 1))).toEqual(["b", "c"]);
    expect(ids(remove(queue, "b", 1))).toEqual(["a", "c"]);
    expect(ids(remove(queue, "a", 1))).toEqual(["b", "c"]);
    const taken = take(queue, 1);
    expect(taken.taken?.sourceId).toBe("a");
    expect(ids(taken.queue)).toEqual(["b", "c"]);
    expect(take(emptyQueue, 1).taken).toBeNull();
  });

  it("prunes what is no longer allowed or is now on screen", () => {
    const queue = ["a", "b", "c"].reduce((q, id) => post(q, notice(id)), emptyQueue);
    expect(ids(prune(queue, all, [{ type: "conversation", id: "a" }, { type: "conversation", id: "c" }], 1))).toEqual(["b"]);
    expect(prune(queue, { ...all, doNotDisturb: true }, [], 1).current).toBeNull();
    expect(prune(queue, all, [], 1)).toBe(queue);
  });

  it("reports the loudest tone still queued", () => {
    expect(loudest(emptyQueue)).toBeNull();
    const queue = post(post(emptyQueue, notice("a")), notice("b", { tone: "alert" }));
    expect(loudest(queue)).toBe("alert");
    expect(loudest(dismiss(queue, 1))).toBe("alert");
    expect(loudest(dismiss(dismiss(queue, 1), 2))).toBeNull();
  });
});

describe("chat events as notices", () => {
  it("turns replies and approvals into notices and ignores the rest", () => {
    const titleOf = (id: string) => (id === "c1" ? "Receita" : undefined);
    const result: ServerEvent = { conversation_id: "c1", type: "result", usage: {}, text: "feito", is_error: false };
    expect(noticeFor(result, titleOf, 7)).toMatchObject({ kind: "reply", title: "Receita", preview: "feito", time: 7, target: { type: "conversation", id: "c1" }, tone: "normal" });
    expect(noticeFor({ ...result, conversation_id: "c9" }, titleOf)?.title).toBe("Wisp");
    expect(noticeFor({ ...result, is_error: true }, titleOf)).toBeNull();
    expect(noticeFor({ ...result, text: " " }, titleOf)).toBeNull();
    const ask: ServerEvent = { conversation_id: "c1", type: "permission_request", request_id: "r", tool_name: "Bash", input: {}, summary: "rodar ls", asker: "Codex" };
    expect(noticeFor(ask, titleOf)).toMatchObject({ kind: "approval", title: "O Codex precisa da tua aprovação", preview: "Quer rodar ls", tone: "warning" });
    expect(noticeFor({ conversation_id: "c1", type: "title", title: "x" }, titleOf)).toBeNull();
  });
});
