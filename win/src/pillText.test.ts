import { bandText, resultText, toolStep } from "./pillText";

describe("pill band text", () => {
  it("names the tool and its first text field", () => {
    expect(toolStep("Bash", { description: "x", command: "ls -la" })).toBe("Bash: ls -la");
    expect(toolStep("Read", { limit: 3, file_path: "C:\\a.txt" })).toBe("Read: C:\\a.txt");
    expect(toolStep("TodoWrite", { todos: [1] })).toBe("TodoWrite");
    expect(toolStep("X", null)).toBe("X");
    expect(toolStep("Y", { a: "z".repeat(200) })).toHaveLength(3 + 80);
  });

  it("shows the status line of a result, else the first 60 characters of the answer", () => {
    expect(resultText("Feito em 3 s", "texto")).toBe("Feito em 3 s");
    expect(resultText(null, "  " + "a".repeat(100))).toBe("a".repeat(60));
    expect(resultText("", "   ")).toBeNull();
    expect(resultText(undefined, undefined)).toBeNull();
  });

  it("picks failure, then the running step, then the transient result", () => {
    const base = { failed: null, step: null, thinking: false, transient: null, persona: "Wisp" };
    expect(bandText(base)).toBeNull();
    expect(bandText({ ...base, transient: "pronto" })).toBe("pronto");
    expect(bandText({ ...base, thinking: true })).toBe("Wisp pensando…");
    expect(bandText({ ...base, thinking: true, step: "Bash: ls", transient: "pronto" })).toBe("Bash: ls");
    expect(bandText({ ...base, thinking: true, failed: "erro — retomar" })).toBe("erro — retomar");
  });
});
