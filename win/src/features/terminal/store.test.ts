import { describe, expect, it } from "vitest";
import { buildStore, parseCommandList, type Preferences } from "./store";
import { b64, headlessEngine, ScriptedBackend } from "./testSupport";

const prefs = (extra: string[]): Preferences => ({
  shell: () => "pwsh",
  setShell: () => {},
  hooks: () => true,
  nativeBlocks: () => true,
  interactiveCommands: () => extra,
  tabsCollapsed: () => false,
  setTabsCollapsed: () => {},
});

async function running(extra: string[], command: string) {
  const backend = new ScriptedBackend();
  const store = buildStore({
    backend,
    createEngine: (size) => headlessEngine({ cols: Math.min(size.cols, 40), rows: 8 }),
    prefs: prefs(extra),
    home: "C:\\Users\\dev",
    shells: [{ id: "pwsh", label: "PowerShell 7" }],
    storage: { load: () => "C:\\work", save: () => {} },
  });
  store.workspace.openFirstIfNeeded();
  await new Promise((r) => setTimeout(r, 0));
  const session = store.workspace.selected!;
  backend.output(backend.mark("A") + "PS C:\\work> " + backend.mark("B"));
  backend.output(backend.mark(`cmd=${b64(command)}`) + backend.mark("C") + "\r\n");
  await session.whenIdle();
  return session;
}

describe("the user's interactive programs (terminalInteractiveCommands)", () => {
  it("a program the person added takes the whole screen like the built-in ones", async () => {
    const session = await running(["mytool"], "mytool --go");
    expect(session.mode).toEqual({ kind: "grid", reason: "allowlisted" });
  });

  it("without it the same program stays in the block list, and the built-in ones still take the screen", async () => {
    expect((await running([], "mytool --go")).mode).toEqual({ kind: "blocks" });
    expect((await running([], "vim a.txt")).mode).toEqual({ kind: "grid", reason: "allowlisted" });
  });

  it("reads the stored list as JSON and ignores anything that is not a list of names", () => {
    expect(parseCommandList('["a", " b ", "", 3]')).toEqual(["a", "b"]);
    expect(parseCommandList("not json")).toEqual([]);
    expect(parseCommandList('{"a":1}')).toEqual([]);
    expect(parseCommandList(null)).toEqual([]);
  });
});
