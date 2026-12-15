import type { TaskItem } from "./features/tasks/filter";
import type { Message, TelegramTopic } from "./api/types";
import { alertNotice, lastWords, newAlerts, newTopics, topicNotice, updateNotice } from "./useNoticeSources";

const task = (line: string, extra: Partial<TaskItem> = {}): TaskItem => ({ line, occurrence: 1, index: 0, owner: null, front: null, title: line, detail: "", urgent: true, alert_id: null, ...extra });

describe("task alerts and update notices", () => {
  it("announces only urgent lines that were not there before, and nothing on the first read", () => {
    expect(newAlerts(null, [task("a")])).toEqual([]);
    expect(newAlerts([task("a")], [task("a"), task("b")]).map((t) => t.line)).toEqual(["b"]);
    expect(newAlerts([task("a", { alert_id: "k" })], [task("outra linha", { alert_id: "k" })])).toEqual([]);
  });

  it("builds an Alerta card that opens the tasks and a card for the new release", () => {
    expect(alertNotice(task("Renovar certificado"), 5)).toMatchObject({ sourceId: "alert:Renovar certificado", kind: "reminder", title: "Alerta", tone: "alert", target: { type: "reminders" }, time: 5 });
    expect(updateNotice("0.3.0", 9)).toMatchObject({ kind: "update", target: { type: "update" }, preview: "O Wisp 0.3.0 já pode ser instalado." });
  });
});

describe("Telegram topic notices", () => {
  const topic = (thread: number, extra: Partial<TelegramTopic> = {}): TelegramTopic => ({
    thread,
    name: `Tópico ${thread}`,
    session_id: `s${thread}`,
    cwd: "C:\wisp",
    turns: 2,
    last_used: 100,
    host: null,
    fixed: false,
    conversation: null,
    conversation_id: null,
    ...extra,
  });

  it("learns the list on the first read and announces nothing", () => {
    expect(newTopics(null, [topic(1), topic(2)], null)).toEqual([]);
  });

  it("announces a topic with more turns or a later use, and a new topic that no conversation here owns", () => {
    const before = [topic(1), topic(2), topic(3)];
    const now = [topic(1), topic(2, { turns: 3 }), topic(3, { last_used: 200 }), topic(4), topic(5, { conversation_id: "c9" })];
    expect(newTopics(before, now, null).map((t) => t.thread)).toEqual([2, 3, 4]);
  });

  it("never announces the topic being followed on screen", () => {
    expect(newTopics([topic(1)], [topic(1, { turns: 9 })], 1)).toEqual([]);
  });

  it("reads the last words of a topic from the last message that has text", () => {
    const text = (t: string): Message => ({ role: "assistant", blocks: [{ type: "text", text: t }] });
    const tools: Message = { role: "assistant", blocks: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] };
    expect(lastWords([text("primeira"), text("  a   última\nlinha "), tools])).toBe("a última linha");
    expect(lastWords([tools])).toBeNull();
    expect(lastWords([])).toBeNull();
  });

  it("makes a Telegram card for a topic with no conversation here and a reply card for one with a conversation", () => {
    expect(topicNotice(topic(7), undefined, "oi do celular", 5)).toMatchObject({
      sourceId: "topic:7",
      kind: "telegram",
      title: "Tópico 7",
      preview: "oi do celular",
      target: { type: "topic", thread: 7 },
      time: 5,
    });
    expect(topicNotice(topic(8, { conversation_id: "c1" }), "Título", null, 6)).toMatchObject({ kind: "reply", title: "Título", preview: "Nova mensagem no tópico" });
  });
});
