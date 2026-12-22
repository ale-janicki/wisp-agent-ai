import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def generator():
    spec = importlib.util.spec_from_file_location("gen_windows_notices", ROOT / "scripts" / "gen-windows-notices.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_committed_notices_are_what_the_readme_generates():
    gen = generator()
    committed = (ROOT / "win/src-tauri/resources/THIRD_PARTY_NOTICES.txt").read_text("utf-8")
    assert committed == gen.render((ROOT / "README.md").read_text("utf-8"))


def test_only_what_ships_on_windows_is_listed_and_links_are_plain_text():
    text = generator().render((ROOT / "README.md").read_text("utf-8"))
    assert "uv (https://github.com/astral-sh/uv)" in text
    assert "SwiftTerm" not in text and "Sparkle" not in text
    assert "](" not in text


def test_the_installer_bundles_the_notices_file():
    conf = json.loads((ROOT / "win/src-tauri/tauri.conf.json").read_text("utf-8"))
    assert conf["bundle"]["resources"]["resources/THIRD_PARTY_NOTICES.txt"] == "THIRD_PARTY_NOTICES.txt"
