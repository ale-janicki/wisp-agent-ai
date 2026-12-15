import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CONTEXT_LIMIT } from "./Backlinks";
import { hasFrontmatter } from "./NotePane";
import { Reader } from "./Reader";
import { noteAge, countLabel } from "./Home";
import { SUGGESTED_KEYS, splitList } from "./Properties";
import { canStep, fresh, prune, rewrite, step, visit } from "./tabHistory";
import type { BrainApi } from "./api";

const api = { outgoing: async () => [], resolve: async () => null, note: async () => ({ kind: "note" }) } as unknown as BrainApi;
const mount = (text: string) =>
  render(<Reader api={api} path="a.md" text={text} onLink={vi.fn()} onTag={vi.fn()} onOpenDrawing={vi.fn()} />);

describe("foldable callouts", () => {
  it("starts folded with a minus sign and opens on click", async () => {
    mount("> [!tip]- Dica\n> corpo escondido\n");
    expect(screen.getByText("Dica")).toBeInTheDocument();
    expect(screen.queryByText("corpo escondido")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByText("corpo escondido")).toBeInTheDocument();
  });

  it("starts open with a plus sign and folds on click", async () => {
    mount("> [!note]+ Nota\n> corpo visivel\n");
    expect(screen.getByText("corpo visivel")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { expanded: true }));
    expect(screen.queryByText("corpo visivel")).not.toBeInTheDocument();
  });

  it("never folds a callout without a fold sign", () => {
    mount("> [!tip] Dica\n> corpo\n");
    expect(screen.getByText("corpo")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("history of one tab", () => {
  it("steps back and forward and drops what a later visit overwrote", () => {
    let h = visit(visit(fresh("a"), "b"), "c");
    expect(canStep(h, 1)).toBe(false);
    const back = step(h, -1)!;
    expect(back.path).toBe("b");
    h = visit(back.history, "d");
    expect(h.stack).toEqual(["a", "b", "d"]);
    expect(step(h, 1)).toBeNull();
  });

  it("follows a rename and prunes a deleted folder", () => {
    const h = visit(visit(fresh("x/a"), "y/b"), "x/c");
    expect(rewrite(h, (p) => p.replace("x/", "z/")).stack).toEqual(["z/a", "y/b", "z/c"]);
    const kept = prune(h, (p) => p.startsWith("x/"));
    expect(kept).toEqual({ stack: ["y/b"], pos: 0 });
  });
});

describe("small Mac-parity rules", () => {
  it("formats the recent age like the Mac", () => {
    const now = 1_000_000_000;
    expect(noteAge(now / 1000 - 10, now)).toBe("agora");
    expect(noteAge(now / 1000 - 300, now)).toBe("5 min");
    expect(noteAge(now / 1000 - 7200, now)).toBe("2 h");
    expect(noteAge(now / 1000 - 3 * 86_400, now)).toBe("3 d");
    expect(countLabel(1)).toBe("1 nota");
    expect(countLabel(12)).toBe("12 notas");
  });

  it("detects frontmatter, splits comma lists and suggests the Mac's four keys", () => {
    expect(hasFrontmatter("---\ntags: []\n---\n# x")).toBe(true);
    expect(hasFrontmatter("---\n---\n")).toBe(true);
    expect(hasFrontmatter("# x\n---\n")).toBe(false);
    expect(splitList(" a, b ,, c ")).toEqual(["a", "b", "c"]);
    expect([...SUGGESTED_KEYS]).toEqual(["aliases", "tags", "status", "date"]);
    expect(CONTEXT_LIMIT).toBe(3);
  });
});
