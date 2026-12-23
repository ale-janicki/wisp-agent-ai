import { describe, expect, it } from "vitest";
import { clampZoom, floorRadius, hitNode, MIN_SCREEN_RADIUS, nodeRadius, placeLabels, selectLabels, wheelFactor, zoomShown, ZOOM_MAX, ZOOM_MIN } from "./graphInteraction";
import { labelZoom } from "./graphLayout";

describe("wheelFactor", () => {
  it("one mouse notch is 15-20%, in both directions", () => {
    const up = wheelFactor({ deltaY: -100 });
    expect(up).toBeGreaterThan(1.15);
    expect(up).toBeLessThan(1.2);
    expect(wheelFactor({ deltaY: 100 })).toBeCloseTo(1 / up, 6);
  });
  it("many small touchpad events add up to what one notch does", () => {
    let k = 1;
    for (let i = 0; i < 20; i++) k *= wheelFactor({ deltaY: -5 });
    expect(k).toBeCloseTo(wheelFactor({ deltaY: -100 }), 6);
  });
  it("normalises lines and pages to pixels", () => {
    expect(wheelFactor({ deltaY: -3, deltaMode: 1 })).toBeCloseTo(wheelFactor({ deltaY: -48 }), 9);
    expect(wheelFactor({ deltaY: -1, deltaMode: 2 })).toBeCloseTo(wheelFactor({ deltaY: -400 }), 9);
  });
  it("caps a single event and gives the pinch its own, stronger, coefficient", () => {
    expect(wheelFactor({ deltaY: -100000 })).toBe(wheelFactor({ deltaY: -400 }));
    expect(wheelFactor({ deltaY: -5, ctrlKey: true })).toBeGreaterThan(wheelFactor({ deltaY: -5 }));
  });
  it("keeps the zoom in range", () => {
    expect(clampZoom(1e-9)).toBe(ZOOM_MIN);
    expect(clampZoom(1e9)).toBe(ZOOM_MAX);
    expect(clampZoom(1)).toBe(1);
  });
});

describe("hitNode", () => {
  const view = { x: 0, y: 0, k: 1 };
  const radius = () => 5;
  it("picks the nearest node inside the reach (radius + 4px)", () => {
    const nodes = [
      { x: 100, y: 100 },
      { x: 106, y: 100 },
    ];
    expect(hitNode(nodes, radius, view, 104, 100)).toBe(1);
    expect(hitNode(nodes, radius, view, 101, 100)).toBe(0);
    expect(hitNode(nodes, radius, view, 100, 108)).toBe(0);
    expect(hitNode(nodes, radius, view, 100, 111)).toBe(-1);
  });
  it("floors tiny nodes zoomed out so they stay pointable", () => {
    const nodes = [{ x: 10, y: 10 }];
    const far = { x: 0, y: 0, k: 0.01 };
    expect(floorRadius(2.5, 0.01) * 0.01).toBeCloseTo(MIN_SCREEN_RADIUS, 9);
    expect(hitNode(nodes, () => 2.5, far, 0.1 + 5, 0.1)).toBe(0);
    expect(hitNode(nodes, () => 2.5, far, 0.1 + 6, 0.1)).toBe(-1);
  });
  it("sizes grow with the degree", () => {
    expect(nodeRadius(9, 1)).toBeGreaterThan(nodeRadius(0, 1));
    expect(nodeRadius(0, 2)).toBe(nodeRadius(0, 1) * 2);
  });
});

describe("zoomShown", () => {
  it("is 1 at the label threshold, fades to 0 one stop below, follows textFade", () => {
    expect(zoomShown(labelZoom(0), labelZoom(0))).toBe(1);
    expect(zoomShown(labelZoom(0) / 2, labelZoom(0))).toBe(0);
    expect(zoomShown(labelZoom(0) * 0.75, labelZoom(0))).toBeGreaterThan(0);
    expect(zoomShown(labelZoom(0) * 0.75, labelZoom(0))).toBeLessThan(1);
    expect(zoomShown(1, labelZoom(1))).toBeGreaterThan(zoomShown(1, labelZoom(0)));
  });
});

describe("selectLabels / placeLabels", () => {
  const screen = (i: number) => ({ x: i * 10, y: 50 });
  const base = { best: -1, focus: new Set<number>(), shown: 1, order: [0, 1, 2, 3, 4, 5], screen, width: 1000, height: 100 };
  it("orders hovered, best match, focus, then the rest by degree, once each", () => {
    const picks = selectLabels({ ...base, hovered: 3, best: 2, focus: new Set([3, 5]) });
    expect(picks.map((p) => p.index)).toEqual([3, 2, 5, 0, 1, 4]);
    expect(picks[0]!.primary).toBe(true);
    expect(picks[1]!.primary).toBe(false);
  });
  it("shows no unfocused label when the zoom is below the threshold, and skips what is out of the viewport", () => {
    expect(selectLabels({ ...base, hovered: -1, shown: 0 })).toEqual([]);
    expect(selectLabels({ ...base, hovered: -1, width: 15 }).map((p) => p.index)).toEqual([0, 1, 2, 3, 4, 5].filter((i) => i * 10 <= 55));
  });
  it("respects the limit", () => {
    expect(selectLabels({ ...base, hovered: -1, limit: 2 })).toHaveLength(2);
  });
  it("drops a label whose padded box touches one already kept", () => {
    const boxes = [
      { name: "a", box: { x: 0, y: 0, w: 50, h: 15 } },
      { name: "b", box: { x: 53, y: 0, w: 50, h: 15 } },
      { name: "c", box: { x: 80, y: 0, w: 50, h: 15 } },
      { name: "d", box: { x: 0, y: 40, w: 50, h: 15 } },
    ];
    expect(placeLabels(boxes).map((b) => b.name)).toEqual(["a", "c", "d"]);
  });
});
