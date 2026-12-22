import { describe, expect, it } from "vitest";
import { CommandHistory } from "./history";
import { MAX_OUTPUT_LINES, PLAIN_SCROLLBACK, TerminalSession, LIVE_ROWS } from "./session";
import { b64, headlessEngine as engine, ScriptedBackend } from "./testSupport";

async function started(shell: "pwsh" | "cmd" | "bash" = "pwsh") {
  const backend = new ScriptedBackend();
  const history = new CommandHistory();
  const session = new TerminalSession({
    shell,
    directory: "C:\\work",
    home: "C:\\Users\\dev",
    backend,
    history,
    createEngine: (size) => engine({ cols: Math.min(size.cols, 40), rows: 8 }),
    now: () => 1000,
  });
  session.start({ cols: 40, rows: 8 });
  await new Promise((r) => setTimeout(r, 0));
  return { backend, history, session };
}

const prompt = (b: ScriptedBackend, cwd = "file:///C:/work") =>
  b.mark(`cwd=${cwd}`) + b.mark("A") + "PS C:\\work> " + b.mark("B");
const runs = (b: ScriptedBackend, command: string, output: string) =>
  b.mark(`cmd=${b64(command)}`) + b.mark("C") + "\r\n" + output;

describe("TerminalSession (native blocks)", () => {
  it("starts PowerShell with the marks, the nonce and the folder", async () => {
    const { backend, session } = await started();
    expect(backend.request).toMatchObject({ shell: "pwsh", cwd: "C:\\work", cols: 40, rows: 8 });
    expect(backend.request!.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(backend.request!.integration).toContain("6973");
    expect(session.phase).toEqual({ kind: "running" });
    expect(session.isNative).toBe(true);
    expect(session.mode).toEqual({ kind: "blocks" });
  });

  it("refuses a line before the first prompt, takes it at the prompt, and types it into the shell", async () => {
    const { backend, session, history } = await started();
    expect(session.submit("dir")).toBe(false);
    backend.output(prompt(backend));
    await session.whenIdle();
    expect(session.canSubmit).toBe(true);
    expect(session.submit("dir")).toBe(true);
    expect(backend.writes).toEqual(["\x1bdir\r"]);
    expect(history.entries).toEqual(["dir"]);
  });

  it("makes a block of a command, with its output read off the screen, and goes back to the prompt", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    session.submit("echo hi");
    backend.output(runs(backend, "echo hi", "hi\r\n"));
    await session.whenIdle();
    expect(session.blocks.running?.command).toBe("echo hi");
    expect(session.activity).toEqual({ state: "running", command: "echo hi" });

    backend.output(backend.mark("D;0") + prompt(backend, "file:///C:/work/sub"));
    await session.whenIdle();
    const [block] = session.blocks.blocks;
    expect(block!.status).toEqual({ kind: "finished", code: 0 });
    expect(block!.output!.map((l) => l.text)).toEqual(["hi"]);
    expect(session.activity).toEqual({ state: "succeeded", command: "echo hi" });
    expect(session.directory).toBe("C:\\work\\sub");
    expect(session.canSubmit).toBe(true);
  });

  it("keeps all the rows of an output longer than the screen", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "seq", Array.from({ length: 30 }, (_, i) => `n${i + 1}\r\n`).join("")));
    backend.output(backend.mark("D;0") + prompt(backend));
    await session.whenIdle();
    const lines = session.blocks.blocks[0]!.output!.map((l) => l.text);
    expect(lines).toHaveLength(30);
    expect(lines[0]).toBe("n1");
    expect(lines[29]).toBe("n30");
  });

  it("an output with no line break at the end still has its last row", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "x", "a\r\nb"));
    backend.output(backend.mark("D;1") + prompt(backend));
    await session.whenIdle();
    expect(session.blocks.blocks[0]!.output!.map((l) => l.text)).toEqual(["a", "b"]);
    expect(session.activity.state).toBe("failed");
  });

  it("shows the shell's own screen for a program on the alternate screen, then the blocks again", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "mytool", "") + "\x1b[?1049h");
    await session.whenIdle();
    expect(session.mode).toEqual({ kind: "grid", reason: "alternateScreen" });
    backend.output("\x1b[?1049l" + backend.mark("D;0") + prompt(backend));
    await session.whenIdle();
    expect(session.mode).toEqual({ kind: "blocks" });
    expect(session.blocks.blocks[0]!.output).toEqual([]);
  });

  it("an allowlisted command shows the grid from its start", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "vim a.txt", ""));
    await session.whenIdle();
    expect(session.mode).toEqual({ kind: "grid", reason: "allowlisted" });
  });

  it("the person can switch to the grid and back", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    await session.whenIdle();
    session.toggleGrid();
    expect(session.mode).toEqual({ kind: "grid", reason: "manual" });
    session.toggleGrid();
    expect(session.mode).toEqual({ kind: "blocks" });
  });

  it("clear drops the blocks", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "a", "x\r\n") + backend.mark("D;0") + prompt(backend));
    backend.output(runs(backend, "cls", "") + backend.mark("D;0") + prompt(backend));
    await session.whenIdle();
    expect(session.blocks.blocks).toEqual([]);
  });

  it("a command whose Control-C is sent shows as interrupted", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "ping -t x", ""));
    await session.whenIdle();
    session.write("\x03");
    expect(session.blocks.running?.interrupted).toBe(true);
    expect(backend.writes).toEqual(["\x03"]);
  });

  it("runs a block again by typing its command, only at a prompt", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "dir", "") + backend.mark("D;0") + prompt(backend));
    await session.whenIdle();
    expect(session.rerun(1)).toEqual({ ok: true, action: { kind: "type", text: "\x1bdir\r" } });
    expect(backend.writes).toEqual(["\x1bdir\r"]);
    backend.output(runs(backend, "dir", ""));
    await session.whenIdle();
    expect(session.rerun(1)).toMatchObject({ ok: false });
  });

  it("reports the shell's end and the exit code", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.exit(3);
    await session.whenIdle();
    expect(session.phase).toEqual({ kind: "ended", code: 3 });
  });

  it("a shell that declines the marks is a plain terminal with the grid", async () => {
    const { backend, session } = await started();
    backend.output(backend.mark("declined"));
    await session.whenIdle();
    expect(session.isNative).toBe(false);
    expect(session.mode).toEqual({ kind: "grid", reason: "plainShell" });
  });

  it("look-alike marks from a program make no block", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "cat evil", "\x1b]6973;wrong;C\x07\x1b]133;C\x07"));
    backend.output(backend.mark("D;0") + prompt(backend));
    await session.whenIdle();
    expect(session.blocks.blocks).toHaveLength(1);
  });

  it("passes the pane's size to the pty once it runs", async () => {
    const { backend, session } = await started();
    session.resize({ cols: 90, rows: 20 });
    expect(backend.resizes).toEqual([[90, 20]]);
  });

  it("a failed launch says why and can be reopened", async () => {
    const backend = new ScriptedBackend();
    backend.failSpawn = "sem pwsh";
    const session = new TerminalSession({
      shell: "pwsh", directory: "C:\\", home: "C:\\Users\\dev", backend, history: new CommandHistory(), createEngine: engine,
    });
    session.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(session.phase).toEqual({ kind: "failed", message: "Não abriu o shell: sem pwsh" });
    backend.failSpawn = null;
    session.reopen();
    await new Promise((r) => setTimeout(r, 0));
    expect(session.phase).toEqual({ kind: "running" });
  });
});

describe("TerminalSession (cmd)", () => {
  const cmdPrompt = (b: ScriptedBackend, cwd = "C:\\work") => b.mark(`cwd=${cwd}`) + b.mark("A") + `${cwd}>` + b.mark("B");

  it("gets the hook script and the nonce, and has blocks", async () => {
    const { backend, session } = await started("cmd");
    expect(backend.request).toMatchObject({ shell: "cmd", nonce: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(backend.request!.integration).toContain("6973");
    expect(session.isNative).toBe(true);
    expect(session.mode).toEqual({ kind: "blocks" });
  });

  it("runs a command through the hook, which brings the command, the start and the exit code", async () => {
    const { backend, session } = await started("cmd");
    backend.output(cmdPrompt(backend));
    await session.whenIdle();
    expect(session.submit("dir /b\nver")).toBe(true);
    expect(backend.writes[0]).toBe('\x1bcall "%WISP_CMD_HOOK%" C ' + btoa("dir /b\nver").replace(/=+$/, "") + ' & dir /b & ver & call "%WISP_CMD_HOOK%" D\r');
    backend.output(backend.mark(`cmd=${btoa("dir /b\nver").replace(/=+$/, "")}`) + backend.mark("C") + "\r\nfile.txt\r\n");
    await session.whenIdle();
    expect(session.blocks.running?.command).toBe("dir /b\nver");
    backend.output(backend.mark("D;1") + cmdPrompt(backend, "C:\\work\\sub"));
    await session.whenIdle();
    expect(session.blocks.blocks[0]!.status).toEqual({ kind: "finished", code: 1 });
    expect(session.blocks.blocks[0]!.output!.map((l) => l.text)).toEqual(["file.txt"]);
    expect(session.directory).toBe("C:\\work\\sub");
  });

  it("when the command swallowed the end mark the prompt asks the hook for the exit code, and the block closes with it", async () => {
    const { backend, session } = await started("cmd");
    backend.output(cmdPrompt(backend));
    await session.whenIdle();
    session.submit("echo x & :: y");
    backend.output(backend.mark(`cmd=${btoa("echo x & :: y").replace(/=+$/, "")}`) + backend.mark("C") + "\r\nx\r\n");
    await session.whenIdle();
    backend.writes.length = 0;
    // The prompt is back and no D came.
    backend.output(backend.mark("cwd=C:\\work") + backend.mark("A") + "C:\\work>" + backend.mark("B"));
    await session.whenIdle();
    expect(session.blocks.running?.command).toBe("echo x & :: y");
    expect(session.blocks.blocks[0]!.output!.map((l) => l.text)).toEqual(["x"]);
    expect(backend.writes).toEqual(['call "%WISP_CMD_HOOK%" D\r']);
    backend.output(backend.mark("D;4") + backend.mark("cwd=C:\\work") + backend.mark("A") + "C:\\work>" + backend.mark("B"));
    await session.whenIdle();
    expect(session.blocks.blocks[0]!.status).toEqual({ kind: "finished", code: 4 });
    expect(session.blocks.blocks[0]!.output!.map((l) => l.text)).toEqual(["x"]);
    expect(session.mode).toEqual({ kind: "blocks" });
    expect(session.submit("dir")).toBe(true);
  });

  async function swallowed() {
    const { backend, session } = await started("cmd");
    backend.output(cmdPrompt(backend));
    await session.whenIdle();
    session.submit("echo x & :: y");
    backend.output(backend.mark(`cmd=${btoa("echo x & :: y").replace(/=+$/, "")}`) + backend.mark("C") + "\r\nx\r\n");
    await session.whenIdle();
    backend.writes.length = 0;
    return { backend, session };
  }
  const back = (b: ScriptedBackend) => b.mark("cwd=C:\\work") + b.mark("A") + "C:\\work>" + b.mark("B");

  it("asks for the exit code once per block: when the hook does not answer, the next prompt closes the block as lost", async () => {
    const { backend, session } = await swallowed();
    backend.output(back(backend));
    await session.whenIdle();
    expect(backend.writes).toEqual(['call "%WISP_CMD_HOOK%" D\r']);
    // The hook is unset: cmd complains and shows the prompt again, with no D mark.
    backend.output("'call' is not recognized\r\n" + back(backend));
    await session.whenIdle();
    expect(backend.writes).toHaveLength(1);
    expect(session.blocks.running).toBeUndefined();
    expect(session.blocks.blocks[0]!.status).toEqual({ kind: "lost" });
    expect(session.blocks.blocks[0]!.output!.map((l) => l.text)).toEqual(["x"]);
    backend.output(back(backend));
    await session.whenIdle();
    expect(backend.writes).toHaveLength(1);
    expect(session.submit("dir")).toBe(true);
  });

  it("does not ask when the user already typed at that prompt: the block closes as lost", async () => {
    const { backend, session } = await swallowed();
    backend.output(backend.mark("cwd=C:\\work") + backend.mark("A"));
    await session.whenIdle();
    session.write("d");
    backend.writes.length = 0;
    backend.output("C:\\work>" + backend.mark("B"));
    await session.whenIdle();
    expect(backend.writes).toEqual([]);
    expect(session.blocks.blocks[0]!.status).toEqual({ kind: "lost" });
    expect(session.blocks.running).toBeUndefined();
  });

  it("closing kills the shell", async () => {
    const { backend, session } = await started("cmd");
    session.close();
    expect(backend.killed).toBe(true);
    expect(session.isRunning).toBe(false);
  });
});

describe("TerminalSession (Git Bash)", () => {
  it("gets the rc script, clears the line with Ctrl+E Ctrl+U and reads the MSYS folder and history file", async () => {
    const { backend, session } = await started("bash");
    expect(backend.request!.integration).toContain("__wisp_debug");
    const seen: string[] = [];
    session.onHistoryFile = (path) => seen.push(path);
    backend.output(backend.mark("cwd=/c/Users/dev/proj") + backend.mark("A") + "$ " + backend.mark("B") + backend.mark(`hist=${b64("/c/Users/dev/.bash_history")}`));
    await session.whenIdle();
    expect(session.directory).toBe("C:\\Users\\dev\\proj");
    expect(seen).toEqual(["C:\\Users\\dev\\.bash_history"]);
    expect(session.submit("ls")).toBe(true);
    expect(backend.writes).toEqual(["\x05\x15ls\r"]);
  });
});

describe("TerminalSession (plain terminal)", () => {
  it("a shell that does not take the integration is a plain terminal", async () => {
    const backend = new ScriptedBackend();
    const session = new TerminalSession({
      shell: "pwsh", directory: "C:\\", home: "C:\\Users\\dev", backend, history: new CommandHistory(), createEngine: engine, integrationEnabled: () => false,
    });
    session.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(session.isNative).toBe(false);
    expect(session.mode).toEqual({ kind: "grid", reason: "plainShell" });
    expect(session.submit("dir")).toBe(false);
  });
});

describe("TerminalSession (start-up)", () => {
  it("keeps what is typed while the shell starts, in order, and sends it once it exists", async () => {
    const backend = new ScriptedBackend();
    let open!: () => void;
    backend.gate = new Promise<void>((resolve) => (open = resolve));
    const session = new TerminalSession({
      shell: "pwsh", directory: "C:\\work", home: "C:\\Users\\dev", backend, history: new CommandHistory(), createEngine: (s) => engine(s), now: () => 1000,
    });
    session.start({ cols: 40, rows: 8 });
    await new Promise((r) => setTimeout(r, 0));
    session.write("d");
    session.write("i");
    session.write("r");
    session.resize({ cols: 50, rows: 10 });
    expect(backend.writes).toEqual([]);
    expect(backend.resizes).toEqual([]);
    open();
    await new Promise((r) => setTimeout(r, 0));
    expect(backend.writes).toEqual(["dir"]);
    expect(backend.resizes).toEqual([[50, 10]]);
    session.write("\r");
    expect(backend.writes).toEqual(["dir", "\r"]);
  });

  it("shows the raw terminal when no prompt comes within the grace, and the blocks again at the first prompt", async () => {
    const backend = new ScriptedBackend();
    const session = new TerminalSession({
      shell: "pwsh", directory: "C:\\work", home: "C:\\Users\\dev", backend, history: new CommandHistory(), createEngine: (s) => engine(s), startupGrace: 20,
    });
    session.start({ cols: 40, rows: 8 });
    await new Promise((r) => setTimeout(r, 0));
    expect(session.mode).toEqual({ kind: "blocks" });
    backend.output("Update? [Y/n] ");
    await new Promise((r) => setTimeout(r, 60));
    expect(session.mode).toEqual({ kind: "grid", reason: "startup" });
    backend.output(prompt(backend));
    await session.whenIdle();
    expect(session.mode).toEqual({ kind: "blocks" });
  });

  it("does not show the raw terminal when the prompt arrives in time", async () => {
    const backend = new ScriptedBackend();
    const session = new TerminalSession({
      shell: "pwsh", directory: "C:\\work", home: "C:\\Users\\dev", backend, history: new CommandHistory(), createEngine: (s) => engine(s), startupGrace: 20,
    });
    session.start({ cols: 40, rows: 8 });
    await new Promise((r) => setTimeout(r, 0));
    backend.output(prompt(backend));
    await new Promise((r) => setTimeout(r, 60));
    expect(session.mode).toEqual({ kind: "blocks" });
  });

  it("tells the workspace when the shell ends on its own, but not when the pane is closed", async () => {
    const { backend, session } = await started();
    let exits = 0;
    session.onExit = () => (exits += 1);
    backend.exit(0);
    await session.whenIdle();
    expect(exits).toBe(1);
    const second = await started();
    let more = 0;
    second.session.onExit = () => (more += 1);
    second.session.close();
    second.backend.exit(0);
    await second.session.whenIdle();
    expect(more).toBe(0);
  });
});

describe("TerminalSession (long output)", () => {
  it("a running command shows all its rows while it is short", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "seq", Array.from({ length: 300 }, (_, i) => `n${i + 1}\r\n`).join("")));
    await session.whenIdle();
    await new Promise((r) => setTimeout(r, 120));
    expect(session.live!.hidden).toBe(0);
    expect(session.live!.lines).toHaveLength(300);
    expect(session.live!.lines[0]!.text).toBe("n1");
    expect(session.live!.lines[299]!.text).toBe("n300");
  });

  it("a long running output shows only the last LIVE_ROWS rows and counts the rest, however long it grows", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "seq", Array.from({ length: 3000 }, (_, i) => `n${i + 1}\r\n`).join("")));
    await session.whenIdle();
    await new Promise((r) => setTimeout(r, 120));
    const live = session.live!;
    expect(live.lines.length).toBeLessThanOrEqual(LIVE_ROWS);
    expect(live.lines.at(-1)!.text).toBe("n3000");
    expect(live.hidden + live.lines.length).toBeGreaterThanOrEqual(3000);
    expect(live.hidden).toBeGreaterThan(2000);
  });

  it("the finished block keeps every line up to 100 000 and says how many were cut", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "seq", Array.from({ length: 2500 }, (_, i) => `n${i + 1}\r\n`).join("")));
    backend.output(backend.mark("D;0") + prompt(backend));
    await session.whenIdle();
    const [block] = session.blocks.blocks;
    expect(block!.output).toHaveLength(2500);
    expect(block!.dropped).toBe(0);
  });
});

describe("TerminalSession (the prompt of a block)", () => {
  it("keeps the prompt line the shell drew before each command", async () => {
    const { backend, session } = await started();
    backend.output(prompt(backend));
    backend.output(runs(backend, "dir", "a\r\n") + backend.mark("D;0") + prompt(backend, "file:///C:/work/sub"));
    backend.output(runs(backend, "ls", "b\r\n"));
    await session.whenIdle();
    const [first, second] = session.blocks.blocks;
    expect(first!.prompt.map((l) => l.text)).toEqual(["PS C:\\work>"]);
    expect(second!.prompt.map((l) => l.text)).toEqual(["PS C:\\work>"]);
  });

  it("a prompt of two lines is kept as two", async () => {
    const { backend, session } = await started();
    backend.output(backend.mark("A") + "C:\\work main\r\n$ " + backend.mark("B"));
    backend.output(runs(backend, "dir", ""));
    await session.whenIdle();
    expect(session.blocks.blocks[0]!.prompt.map((l) => l.text)).toEqual(["C:\\work main", "$"]);
  });
});

describe("TerminalSession (the folder of the engine)", () => {
  it("tells the engine where the shell is, so a relative path in the output can be resolved", async () => {
    const seen: string[] = [];
    const session = new TerminalSession({
      shell: "pwsh", directory: "C:\\work", home: "C:\\Users\\dev", backend: new ScriptedBackend(), history: new CommandHistory(),
      createEngine: (size) => ({ ...engine({ cols: size.cols, rows: 8 }), setDirectory: (path: string) => void seen.push(path) }),
    });
    session.setDirectoryFromReport("file:///C:/work/sub");
    expect(seen).toEqual(["C:\\work", "C:\\work\\sub"]);
  });
});

describe("TerminalSession (history size)", () => {
  const withEngine = async (integrationEnabled: boolean) => {
    const set: number[] = [];
    const session = new TerminalSession({
      shell: "pwsh", directory: "C:\\", home: "C:\Users\dev", backend: new ScriptedBackend(), history: new CommandHistory(),
      integrationEnabled: () => integrationEnabled,
      createEngine: (size) => ({ ...engine({ cols: size.cols, rows: 8 }), setScrollback: (rows: number) => void set.push(rows) }),
    });
    session.start({ cols: 40, rows: 8 });
    await new Promise((r) => setTimeout(r, 0));
    return set;
  };

  it("a shell that runs blocks keeps 100 000 rows (its output is read from there), a plain terminal 500 as on the Mac", async () => {
    expect(await withEngine(true)).toEqual([MAX_OUTPUT_LINES]);
    expect(await withEngine(false)).toEqual([PLAIN_SCROLLBACK]);
  });
});

describe("TerminalSession (following the folder without shell marks)", () => {
  const plain = async (integrated: boolean) => {
    let report: ((text: string) => void) | null = null;
    const backend = new ScriptedBackend();
    const session = new TerminalSession({
      shell: "cmd", directory: "C:\\work", home: "C:\\Users\\dev", backend, history: new CommandHistory(),
      integrationEnabled: () => integrated,
      createEngine: (size) => ({ ...engine({ cols: size.cols, rows: 8 }), onDirectoryReport: (listener: (text: string) => void) => void (report = listener) }),
    });
    const seen: string[] = [];
    session.onDirectory = (path) => void seen.push(path);
    session.start({ cols: 40, rows: 8 });
    await new Promise((r) => setTimeout(r, 0));
    return { backend, session, seen, report: (text: string) => report!(text) };
  };

  it("the host's reading of the shell's folder moves the folder and the tab's name when integration is off", async () => {
    const { backend, session, seen } = await plain(false);
    expect(session.name).toBe("work");
    backend.emit({ event: "directory", path: "C:\\work\\api" });
    await session.whenIdle();
    expect(session.directory).toBe("C:\\work\\api");
    expect(session.name).toBe("api");
    expect(seen).toEqual(["C:\\work\\api"]);
  });

  it("an OSC 7 or OSC 9;9 report from the shell does the same", async () => {
    const { session, report } = await plain(false);
    report("file:///C:/work/web");
    expect(session.directory).toBe("C:\\work\\web");
    report("C:\\Users\\dev");
    expect(session.name).toBe("~");
  });

  it("with the marks on, the marks decide and the host's reading is ignored", async () => {
    const { backend, session, report } = await plain(true);
    backend.emit({ event: "directory", path: "C:\\elsewhere" });
    await session.whenIdle();
    report("C:\\elsewhere");
    expect(session.directory).toBe("C:\\work");
  });
});
