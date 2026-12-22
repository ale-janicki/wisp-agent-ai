const capabilities = import.meta.glob("../../src-tauri/capabilities/*.json", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const files = import.meta.glob(["../**/*.ts", "../**/*.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const read = (name: string): string => files[`../${name}`]!;
const permissions = (file: string): string[] => JSON.parse(capabilities[`../../src-tauri/capabilities/${file}`]!).permissions;

/** Every command name the app's pages invoke: invoke("name"…) and invoke<T>("name"…), tests left out. */
function invoked(): Set<string> {
  const found = new Set<string>();
  for (const [path, text] of Object.entries(files)) {
    if (/\.test\./.test(path)) continue;
    for (const match of text.matchAll(/invoke(?:<[^>(]*>)?\(\s*"([a-z_]+)"/g)) found.add(match[1]!);
  }
  return found;
}

const allow = (command: string) => `allow-${command.replaceAll("_", "-")}`;

describe("window capabilities", () => {
  it("the main window is allowed every command the app's pages invoke, so nothing breaks once commands need a permission", () => {
    const names = invoked();
    expect(names.size).toBeGreaterThan(20);
    const main = permissions("default.json");
    for (const name of names) expect(main, name).toContain(allow(name));
  });

  it("the separate pill window gets only events plus focus_window and recording_active, never apply_update or the rest", () => {
    const pill = permissions("pill.json");
    expect(pill).toEqual(["core:event:default", "allow-focus-window", "allow-recording-active"]);
    expect(pill).not.toContain("allow-apply-update");
    expect(pill.some((p) => p.startsWith("dialog:") || p.startsWith("notification:") || p.includes("terminal") || p.includes("open"))).toBe(false);
  });

  it("the pill page imports only the bridge, the pill and React: no app module is loaded for it", () => {
    const page = read("PillWindow.tsx");
    const imports = [...page.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    expect(imports.sort()).toEqual(["./components/Pill", "./shell/bridge", "react"]);
    const main = read("main.tsx");
    const staticImports = [...main.matchAll(/^import .*from "([^"]+)"|^import "([^"]+)"/gm)].map((m) => m[1] ?? m[2]);
    expect(staticImports).toEqual(["react", "react-dom/client", "./shell/bridge", "./styles/global.css"]);
    expect(main).toContain('import("./PillWindow")');
    expect(main).toContain('import("./App")');
  });
});
