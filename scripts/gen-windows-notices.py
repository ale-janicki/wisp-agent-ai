#!/usr/bin/env python3
"""Writes win/src-tauri/resources/THIRD_PARTY_NOTICES.txt, the file Ajustes > Sobre > "Abrir avisos" opens on Windows.

The text comes from the README's "Third-party software" section: only the components that ship inside the Windows
installer are kept (the Mac-only ones, SwiftTerm and Sparkle, are left out), with markdown links written out as plain text.
Run it again after changing that section; cli/tests/test_windows_notices.py fails when the committed file is stale.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
README = ROOT / "README.md"
OUTPUT = ROOT / "win" / "src-tauri" / "resources" / "THIRD_PARTY_NOTICES.txt"
SECTION = "## Third-party software"
# Link text of the README entries that are part of the Windows installer.
SHIPPED_ON_WINDOWS = ("uv",)
LINK = re.compile(r"\[([^\]]+)\]\(([^)]+)\)")

HEADER = """Wisp for Windows: third-party notices

Wisp is free software under the GNU General Public License v3.0 (see LICENSE in the project repository).
It ships with the components below, each under its own license.
"""


def entries(readme: str) -> list[str]:
    lines = readme.replace("\r\n", "\n").split("\n")
    start = lines.index(SECTION) + 1
    found = []
    for line in lines[start:]:
        if line.startswith("## "):
            break
        if line.startswith("- "):
            found.append(line[2:].strip())
    return found


def plain(entry: str) -> str:
    return LINK.sub(lambda m: f"{m.group(1)} ({m.group(2)})", entry)


def render(readme: str) -> str:
    kept = [e for e in entries(readme) if (m := LINK.match(e)) and m.group(1) in SHIPPED_ON_WINDOWS]
    if not kept:
        raise SystemExit("no Windows component found in the README third-party section")
    return HEADER + "\n" + "\n".join(f"- {plain(e)}" for e in kept) + "\n"


def main() -> None:
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(render(README.read_text("utf-8")), "utf-8", newline="\n")
    print(f"wrote {OUTPUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
