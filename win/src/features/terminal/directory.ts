/** A Git Bash path (`/c/Users/me`) as a Windows path, or null for the MSYS-only roots (`/usr`, `/tmp`) that have no drive. */
export function windowsPathFromMsys(path: string): string | null {
  const drive = /^\/([A-Za-z])(?:\/(.*))?$/.exec(path);
  if (!drive) return null;
  return `${drive[1]!.toUpperCase()}:\\${(drive[2] ?? "").replace(/\//g, "\\")}`;
}

export function directoryFromReport(report: string | null | undefined): string | null {
  const text = report?.trim();
  if (!text) return null;
  if (/^[A-Za-z]:[\\/]/.test(text) || text.startsWith("\\\\")) return text.replace(/\//g, "\\");
  if (text.startsWith("/") && !text.startsWith("//")) return windowsPathFromMsys(text);
  if (!text.startsWith("file://")) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (/^\/[A-Za-z]:\//.test(path) || /^\/[A-Za-z]:$/.test(path)) return path.slice(1).replace(/\//g, "\\");
  if (url.hostname) return `\\\\${url.hostname}${path.replace(/\//g, "\\")}`;
  return null;
}

/** A UNC (`\\host\share`) or device (`\\?\`, `\\.\`) path: looking at it reaches a host or device the text named. */
export const isNetworkPath = (path: string): boolean => /^[\\/]{2}/.test(path);

/**
 * The folder a report that came from program output (OSC 7, OSC 9;9, the host's reading) names, only when it is local.
 * A UNC or device path is refused: the folder is later listed and spawned in, which would send the user's credentials
 * to whatever host the output named.
 */
export function localDirectoryFromReport(report: string | null | undefined): string | null {
  const path = directoryFromReport(report);
  return path && !isNetworkPath(path) ? path : null;
}

const SEPARATOR =/[\\/]/;
const sameFolder = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function abbreviateDirectory(path: string, home: string | null | undefined): string {
  if (!home || home.length <= 3) return path;
  if (sameFolder(path, home)) return "~";
  const prefix = home.replace(/[\\/]+$/, "");
  if (path.length > prefix.length && sameFolder(path.slice(0, prefix.length), prefix) && SEPARATOR.test(path[prefix.length]!)) {
    return `~${path.slice(prefix.length)}`;
  }
  return path;
}

export function directoryLabel(path: string, home: string | null | undefined): string {
  const shown = abbreviateDirectory(path, home);
  const parts = shown.split(SEPARATOR).filter((p) => p !== "");
  if (parts.length <= 2) return shown;
  return `${parts[0]}\\…\\${parts[parts.length - 1]}`;
}

export function folderName(path: string, home: string | null | undefined): string {
  if (home && sameFolder(path.replace(/[\\/]+$/, ""), home.replace(/[\\/]+$/, ""))) return "~";
  const parts = path.split(SEPARATOR).filter((p) => p !== "");
  return parts[parts.length - 1] ?? path;
}
