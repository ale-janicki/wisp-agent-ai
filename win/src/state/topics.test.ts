import { describe, expect, it } from "vitest";
import type { ConversationSummary, TelegramTopic } from "../api/types";
import { applyDrag, matches, search, sections, topicPinKey } from "./topics";

const conv = (id: string, extra: Partial<ConversationSummary> = {}): ConversationSummary =>
  ({ id, title: id, ...extra }) as ConversationSummary;
const topic = (thread: number, extra: Partial<TelegramTopic> = {}): TelegramTopic =>
  ({ thread, name: `t${thread}`, turns: 1, fixed: false, conversation_id: null, ...extra }) as TelegramTopic;

describe("topics", () => {
  it("pins a topic by its thread", () => {
    expect(topicPinKey(7)).toBe("tg:7");
  });

  it("links topics to conversations and keeps the rest local, pinned first", () => {
    const out = sections([conv("a"), conv("b"), conv("c", { closed: true })], [topic(1, { conversation_id: "b" })], ["a"]);
    expect(out.local.map((c) => c.id)).toEqual(["a"]);
    expect(out.telegram[0]?.record?.id).toBe("b");
  });

  it("drags inside the unpinned block into a new saved order", () => {
    expect(applyDrag([1, 2, 3], [3, 1, 2], 0, [], [])).toEqual({ order: [3, 1, 2], pins: [] });
  });

  it("drags inside the pinned block into a new pin order", () => {
    expect(applyDrag([1, 2, 3], [2, 1, 3], 2, [], ["tg:1", "tg:2"])).toEqual({ order: [], pins: ["tg:2", "tg:1"] });
  });

  it("ignores a drop across the pinned boundary", () => {
    expect(applyDrag([1, 2, 3], [2, 3, 1], 1, [], ["tg:1"])).toBeNull();
  });

  it("searches ignoring accents and finds closed conversations last", () => {
    expect(matches("Reunião", "reuniao")).toBe(true);
    const all = [conv("a", { title: "Reunião" }), conv("b", { title: "reunião velha", closed: true })];
    const hits = search("reuniao", sections(all, null, []), all);
    expect(hits.map((h) => h.kind)).toEqual(["local", "closed"]);
  });
});
