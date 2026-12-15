import { describe, expect, it } from "vitest";
import { addNode, carried, connect, moveNode, removeNode, resizeNode, zoomAt, MIN_HEIGHT, MIN_WIDTH } from "./canvasOps";
import { askMessage } from "./BrainTab";
import { graphColor, graphFolder, loadLayout, saveLayout } from "./graphLayout";
import { calloutIcon, prepare } from "./markdown";
import { headings, noteTags, topTags } from "./outline";
import { insertAt } from "./Editor";
import type { CanvasData, CanvasNode } from "./types";

const node = (id: string, x: number, y: number, width = 100, height = 50, type: CanvasNode["type"] = "text"): CanvasNode => ({ id, type, x, y, width, height });

describe("outline", () => {
  it("lists headings with their line, skipping frontmatter and code fences", () => {
    const text = "---\ntitle: x\n---\n# Um\ntexto\n```\n# nao\n```\n## Dois ##\n### [[Link|Tres]]\n";
    expect(headings(text)).toEqual([
      { level: 1, text: "Um", line: 3 },
      { level: 2, text: "Dois", line: 8 },
      { level: 3, text: "Tres", line: 9 },
    ]);
  });

  it("collects tags from the frontmatter (inline and list) and the body, never from headings or code", () => {
    const text = "---\ntags: [alfa, \"beta\"]\n---\n# Titulo #nao\nTexto #gama e `#codigo` (#delta)\n```\n#fence\n```\n";
    expect(noteTags(text)).toEqual(["alfa", "beta", "gama", "delta"]);
    expect(noteTags("---\ntags:\n  - um\n  - dois\n---\n#tres")).toEqual(["um", "dois", "tres"]);
  });

  it("ranks the most used tags with a limit, ties by name", () => {
    expect(topTags({ b: 2, a: 2, c: 9, d: 1 }, 3)).toEqual([["c", 9], ["a", 2], ["b", 2]]);
  });
});

describe("markdown extras", () => {
  it("turns an Obsidian callout marker into a titled link and keeps the quote body", () => {
    const out = prepare("> [!warning]+ Cuidado com [[Ana]]\n> corpo\n\n> [!tip]\n> dica");
    expect(out).toContain("> [Cuidado com Ana](wisp-callout:warning%2B)");
    expect(out).toContain("> [Tip](wisp-callout:tip)");
    expect(out.split("\n")).toHaveLength(5);
    expect(calloutIcon("warning")).toBe("⚠");
    expect(calloutIcon("desconhecido")).toBe("✎");
  });

  it("highlights ==text== but leaves a highlight that wraps a link alone", () => {
    expect(prepare("um ==destaque== aqui")).toContain("[destaque](wisp-mark:x)");
    expect(prepare("==veja [[Ana]]==")).not.toContain("wisp-mark");
  });

  it("embeds an attachment as a button target and a note embed stays an embed", () => {
    expect(prepare("![[contrato.pdf]]")).toContain("(wisp-attach:contrato.pdf)");
    expect(prepare("![[Reuniao 2.0]]")).toContain("wisp-embed:");
  });
});

describe("canvas operations", () => {
  const data: CanvasData = {
    nodes: [node("g", 0, 0, 400, 300, "group"), node("a", 20, 20), node("b", 500, 20)],
    edges: [],
  };

  it("moves a group together with what sits inside it", () => {
    expect([...carried(data, "g")].sort()).toEqual(["a", "g"]);
    const moved = moveNode(data, "g", 10, -5);
    expect(moved.nodes.map((n) => [n.id, n.x, n.y])).toEqual([["g", 10, -5], ["a", 30, 15], ["b", 500, 20]]);
  });

  it("connects two nodes once, facing each other, and never a node to itself", () => {
    const one = connect(data, "a", "b");
    expect(one.edges).toHaveLength(1);
    expect(one.edges[0]).toMatchObject({ fromNode: "a", toNode: "b", fromSide: "right", toSide: "left" });
    expect(connect(one, "a", "b").edges).toHaveLength(1);
    expect(connect(data, "a", "a").edges).toHaveLength(0);
  });

  it("removes a node with its edges, resizes within a minimum, adds and zooms around a point", () => {
    const linked = connect(data, "a", "b");
    expect(removeNode(linked, "b")).toEqual({ nodes: [data.nodes[0], data.nodes[1]], edges: [] });
    const small = resizeNode(data, "a", 5, 5).nodes[1]!;
    expect([small.width, small.height]).toEqual([MIN_WIDTH, MIN_HEIGHT]);
    expect(addNode(data, node("n", 0, 0)).nodes).toHaveLength(4);
    const view = zoomAt({ x: 10, y: 20, k: 1 }, 2, { x: 100, y: 100 });
    expect(view).toEqual({ k: 2, x: -80, y: -60 });
    expect(zoomAt({ x: 0, y: 0, k: 1 }, 100, { x: 0, y: 0 }).k).toBe(4);
  });
});

describe("graph layout memory", () => {
  it("colors by the first folder and round-trips positions through storage", () => {
    expect(graphFolder("pessoas/Ana.md")).toBe("pessoas");
    expect(graphFolder("Inicio.md")).toBe("");
    expect(graphColor("pessoas")).toBe(graphColor("pessoas"));
    const store: Record<string, string> = {};
    const nodes = [{ id: "a.md", x: 1.234, y: -5, vx: 0, vy: 0, degree: 1 }];
    saveLayout(nodes, { x: 3, y: 4, k: 2 }, { setItem: (k, v) => void (store[k] = v) });
    const back = loadLayout({ getItem: (k) => store[k] ?? null });
    expect(back).toEqual({ nodes: { "a.md": { x: 1.2, y: -5 } }, view: { x: 3, y: 4, k: 2 } });
    expect(loadLayout({ getItem: () => "not json" })).toBeNull();
  });
});

describe("small pieces", () => {
  it("inserts a template over the selection and puts the cursor after it", () => {
    expect(insertAt("abc def", 4, 7, "XYZ")).toEqual({ text: "abc XYZ", cursor: 7 });
  });
  it("builds the chat message for 'Perguntar ao Wisp' with the note path and a cut text", () => {
    const message = askMessage("Resuma", "a/b.md", "x".repeat(30000));
    expect(message.startsWith("Resuma\n\nNota: a/b.md\n\n")).toBe(true);
    expect(message.length).toBe("Resuma\n\nNota: a/b.md\n\n".length + 24000);
  });
});
