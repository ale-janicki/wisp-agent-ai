import { describe, expect, it } from "vitest";
import { segments, spans } from "./syntax";

describe("editor syntax highlighting (same patterns as the BrainSyntax of the macOS app)", () => {
  const kinds = (text: string) => spans(text).map((s) => `${s.kind}:${text.slice(s.start, s.end).trim()}`);

  it("finds headings, emphasis, links, tags and comments, and leaves code alone", () => {
    const text = "# Titulo\n**forte** e *italico* ~~riscado~~ ==realce==\n[[Ana]] [x](http://a) #tag %%oculto%%\n```\n**nao** #nao\n```\n";
    const found = kinds(text);
    expect(found).toContain("heading:# Titulo");
    expect(found).toContain("bold:**forte**");
    expect(found).toContain("italic:*italico*");
    expect(found).toContain("strike:~~riscado~~");
    expect(found).toContain("highlight:==realce==");
    expect(found).toContain("wikilink:[[Ana]]");
    expect(found).toContain("link:[x](http://a)");
    expect(found).toContain("tag:#tag");
    expect(found).toContain("comment:%%oculto%%");
    expect(found).not.toContain("bold:**nao**");
    expect(found.filter((k) => k.startsWith("tag:"))).toEqual(["tag:#tag"]);
  });

  it("marks the frontmatter block and rebuilds the same text from the segments", () => {
    const text = "---\ntags: [a]\n---\ncorpo **x**\n";
    expect(kinds(text).filter((k) => k.startsWith("frontmatter"))).toHaveLength(3);
    expect(segments(text, spans(text)).map((s) => s.text).join("")).toBe(text);
  });
});
