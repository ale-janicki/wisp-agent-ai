import { resolveLocalPath } from "./xtermFactory";

/** What a clicked path in the output needs from the app; the terminal view supplies the real ones. */
export type PathDeps = {
  /** The folder of the notes (the brain), or null when none is set. */
  brainRoot: () => Promise<string | null>;
  noteExists: (relative: string) => Promise<boolean>;
  /** Opens a note of the vault in the Brain tab, at a line when the link had one. */
  openNote: (relative: string, line: number | null) => void;
  /** Hands a file to the system's opener; rejects when it does not exist or may not be opened. */
  openFile: (path: string) => Promise<void>;
};

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The vault path (with /) of a file inside the brain folder, or null when it is elsewhere. */
function insideBrain(path: string, root: string): string | null {
  const base = root.replace(/[\\/]+$/, "");
  if (path.length <= base.length + 1 || !same(path.slice(0, base.length), base) || !/[\\/]/.test(path[base.length]!)) return null;
  return path.slice(base.length + 1).replace(/\\/g, "/");
}

/**
 * As on the Mac: the path is read against the shell's folder (or as it is when absolute) and then against the brain
 * folder; the first that exists opens. A note of the vault opens in the Brain tab, anything else in the system's app.
 * Returns the sentence to show when none could be opened, or null when one was.
 */
export async function openLocalLink(link: string, directory: string, deps: PathDeps): Promise<string | null> {
  const line = /:(\d+)(?::\d+)?$/.exec(link)?.[1];
  const root = await deps.brainRoot().catch(() => null);
  const candidates: string[] = [];
  const here = resolveLocalPath(link, directory);
  if (here) candidates.push(here);
  if (root && !/^[A-Za-z]:[\\/]/.test(link)) {
    const inVault = resolveLocalPath(link.replace(/^[\\/]+/, ""), root);
    if (inVault && !candidates.some((c) => same(c, inVault))) candidates.push(inVault);
  }
  for (const path of candidates) {
    const relative = root && /\.md$/i.test(path) ? insideBrain(path, root) : null;
    if (relative !== null && (await deps.noteExists(relative).catch(() => false))) {
      deps.openNote(relative, line === undefined ? null : Number(line));
      return null;
    }
    try {
      await deps.openFile(path);
      return null;
    } catch {
      // not there (or not openable): try the next place
    }
  }
  return `Não achei ${link.replace(/(:\d+){1,2}$/, "")}.`;
}
