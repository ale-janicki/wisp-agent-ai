import { describe, expect, it } from "vitest";
import { bashScript, clearLineFor, cmdCommandLine, cmdHookScript, integrationScript, makeNonce, planLaunch, powershellScript } from "./shellIntegration";

describe("makeNonce", () => {
  it("is 128 random bits as hex, new each time", () => {
    const a = makeNonce();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(makeNonce()).not.toBe(a);
  });
});

describe("the PowerShell script", () => {
  const script = powershellScript();

  it("moves the nonce out of the environment before anything else", () => {
    const lines = script.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
    expect(lines[0]).toContain("$env:WISP_MARK_NONCE");
    expect(script).toContain("Remove-Item Env:WISP_MARK_NONCE");
  });

  it("removes the nonce from the environment before any profile line runs, and then loads every profile", () => {
    const remove = script.indexOf("Remove-Item Env:WISP_MARK_NONCE");
    expect(remove).toBeGreaterThan(-1);
    const names = ["AllUsersAllHosts", "AllUsersCurrentHost", "CurrentUserAllHosts", "CurrentUserCurrentHost"];
    for (const name of names) expect(script.indexOf(`$PROFILE.${name}`)).toBeGreaterThan(remove);
    expect(script.indexOf(". $__wispProfile")).toBeGreaterThan(remove);
    expect(script).toMatch(/try \{ \. \$__wispProfile \} catch/);
    expect(script.indexOf("function global:prompt")).toBeGreaterThan(script.indexOf(". $__wispProfile"));
    expect(script.indexOf("Set-PSReadLineKeyHandler")).toBeGreaterThan(script.indexOf(". $__wispProfile"));
  });

  it("emits Wisp's own OSC 6973 marks A, B, C, D, cwd, hist and cmd", () => {
    for (const mark of [";A", ";B", "__wispMark 'C'", ";D;", "cwd=", "hist=", "cmd=", "declined"]) expect(script).toContain(mark);
    expect(script).toContain("]6973;");
    expect(script).not.toContain("]133;");
  });

  it("wraps the user's own prompt and Enter instead of replacing them, and touches no profile file", () => {
    expect(script).toContain("__wispOrigPrompt");
    expect(script).toContain("Set-PSReadLineKeyHandler");
    expect(script).not.toMatch(/Add-Content|Set-Content|Out-File|New-Item/);
  });

  it("does not hook twice", () => {
    expect(script).toContain("__wispHooked");
  });
});

describe("planLaunch", () => {
  it("integrates PowerShell and passes the nonce", () => {
    const plan = planLaunch("pwsh", true, "n0nce");
    expect(plan).toEqual({ shell: "pwsh", integration: integrationScript("pwsh"), nonce: "n0nce", integrated: true });
  });
  it("integrates Git Bash and cmd too, with the nonce", () => {
    expect(planLaunch("bash", true, "n")).toEqual({ shell: "bash", integration: bashScript(), nonce: "n", integrated: true });
    expect(planLaunch("cmd", true, "n")).toEqual({ shell: "cmd", integration: cmdHookScript(), nonce: "n", integrated: true });
  });
  it("leaves a disabled integration plain", () => {
    for (const shell of ["pwsh", "powershell", "bash", "cmd"] as const) {
      expect(planLaunch(shell, false, "n")).toEqual({ shell, integration: null, nonce: null, integrated: false });
    }
  });
});

describe("the Git Bash script", () => {
  const script = bashScript();

  it("is a script bash can read: no carriage returns, the nonce out of the environment first", () => {
    expect(script).not.toContain("\r");
    expect(script.split("\n")[0]).toBe("__wisp_nonce=$WISP_MARK_NONCE; unset WISP_MARK_NONCE");
  });

  it("emits Wisp's own OSC 6973 marks and the Windows folder as the plain $PWD", () => {
    for (const mark of [";A", ";B", ";C", ";D;", "cwd=", "hist=", "cmd=", "declined"]) expect(script).toContain(mark);
    expect(script).toContain('"$__wisp_nonce" "$PWD"');
    expect(script).not.toContain("]133;");
  });
});

describe("the cmd hook", () => {
  const script = cmdHookScript();
  const esc = String.fromCharCode(27);

  it("writes the exit code on D, and the command and the start on C, with marks closed by ESC \\", () => {
    expect(script).toContain(`${esc}]6973;%WISP_MARK_NONCE%;D;%ERRORLEVEL%${esc}\\`);
    expect(script).toContain(`${esc}]6973;%WISP_MARK_NONCE%;cmd=%~2${esc}\\${esc}]6973;%WISP_MARK_NONCE%;C${esc}\\`);
    expect(script.split("\r\n").every((line) => !line.includes("\n"))).toBe(true);
  });

  it("wraps a command line in the hook, joins lines with & and drops the padding of the base64", () => {
    expect(cmdCommandLine("echo hi")).toBe('call "%WISP_CMD_HOOK%" C ZWNobyBoaQ & echo hi & call "%WISP_CMD_HOOK%" D');
    expect(cmdCommandLine("a\n\n  b  ")).toContain(" & a & b & ");
    expect(cmdCommandLine("é")).not.toContain("=");
  });

  it("clears the line the way each shell does", () => {
    expect(clearLineFor("bash")).toBe("\x05\x15");
    expect(clearLineFor("pwsh")).toBe("\x1b");
    expect(clearLineFor("cmd")).toBe("\x1b");
  });
});
