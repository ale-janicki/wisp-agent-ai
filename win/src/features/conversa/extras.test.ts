import { describe, expect, it } from "vitest";
import { filePaths } from "./FileCards";
import { relativeDate } from "./format";
import { typingLabel } from "./Transcript";

describe("conversa extras", () => {
  it("shows seconds on the typing line only after 5 s", () => {
    expect(typingLabel("Wisp pensando…", 4.9)).toBe("Wisp pensando…");
    expect(typingLabel("Wisp pensando…", 12.3)).toBe("Wisp pensando… 12 s");
  });

  it("reads file:/// links into local paths without repeats", () => {
    expect(filePaths("veja [x](file:///C:/a/b%20c.png) e file:///C:/a/b%20c.png")).toEqual(["C:/a/b c.png"]);
  });

  it("writes today and yesterday relatively", () => {
    const now = new Date(2026, 11, 14, 15, 0);
    expect(relativeDate(new Date(2026, 11, 14, 9, 5), now)).toBe("hoje, 09:05");
    expect(relativeDate(new Date(2026, 11, 13, 9, 5), now)).toBe("ontem, 09:05");
    expect(relativeDate(null, now)).toBe("");
  });
});
