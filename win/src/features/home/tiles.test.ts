import { moveTo, normalizeOrder, slotAt } from "./tiles";

describe("tile order", () => {
  it("keeps known tiles once in the saved order and appends the missing ones", () => {
    expect(normalizeOrder(null)).toEqual(["music", "usage", "alerts", "conversation"]);
    expect(normalizeOrder(["conversation", "bogus", "music", "conversation"])).toEqual(["conversation", "music", "usage", "alerts"]);
    expect(normalizeOrder("x")).toEqual(["music", "usage", "alerts", "conversation"]);
  });

  it("moves a tile so it ends at the target slot", () => {
    expect(moveTo(["a", "b", "c", "d"], "a", 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveTo(["a", "b", "c", "d"], "d", 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveTo(["a", "b"], "a", 9)).toEqual(["b", "a"]);
    expect(moveTo(["a", "b"], "z", 0)).toEqual(["a", "b"]);
  });

  it("picks the slot under the point, else the nearest one", () => {
    const slots = [
      { left: 0, top: 0, width: 100, height: 100 },
      { left: 110, top: 0, width: 100, height: 100 },
    ];
    expect(slotAt(150, 50, slots)).toBe(1);
    expect(slotAt(109, 50, slots)).toBe(1);
    expect(slotAt(-40, 50, slots)).toBe(0);
    expect(slotAt(0, 0, [])).toBeNull();
  });
});
