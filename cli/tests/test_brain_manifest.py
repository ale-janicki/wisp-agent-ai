import json
import shutil
import subprocess
from dataclasses import replace
from pathlib import Path

import pytest

from wisp import harness_merge
from wisp.brain_manifest import read_manifest, resolve_brain_files, write_manifest
from wisp.config import WispConfig, load_config
from wisp.harness_merge import render, render_agente
from wisp.paths import WispPaths, resources_root
from wisp.runner import RunResult, SubprocessRunner
from wisp.setup.brain import is_clone_url, setup_brain
from wisp.setup.harness import _block, _values
from wisp.setup.profile import setup_profile

needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git is not installed")
FULL = {"persona": "Ada", "user": "Ana", "language": "pt-BR", "soul": "notas/alma.md",
        "index": "indice.md", "tasks": "tarefas/pendencias.md"}


def _paths(home):
    windows = WispPaths.for_os("Windows", home, {"APPDATA": str(home / "AppData/Roaming"), "LOCALAPPDATA": str(home / "AppData/Local")})
    return replace(windows, state=home / "AppData/Local/wisp/state")


def _git(path, *args):
    done = subprocess.run(["git", "-C", str(path), "-c", "user.name=t", "-c", "user.email=t@t", *args], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return done.stdout.strip()


def _manifest_brain(root: Path, data=None) -> Path:
    (root / "wisp").mkdir(parents=True)
    (root / "wisp/brain.json").write_text(json.dumps(data or FULL), encoding="utf-8")
    (root / "nota.md").write_text("# nota\n", encoding="utf-8")
    return root


def _tree(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


def test_missing_or_invalid_manifest_is_none(tmp_path):
    assert read_manifest(tmp_path) is None
    (tmp_path / "wisp").mkdir()
    (tmp_path / "wisp/brain.json").write_text("{nope", encoding="utf-8")
    assert read_manifest(tmp_path) is None
    (tmp_path / "wisp/brain.json").write_text("[1]", encoding="utf-8")
    assert read_manifest(tmp_path) is None


def test_read_keeps_known_keys_and_drops_the_rest(tmp_path):
    _manifest_brain(tmp_path, {**FULL, "extra": "x", "persona2": "y"})
    assert read_manifest(tmp_path) == FULL


@pytest.mark.parametrize("bad", ["/etc/passwd", "C:\\x\\soul.md", "C:/x/soul.md", "\\\\srv\\share\\s.md", "../out.md", "a/../../out.md", "a\\..\\..\\o"])
def test_path_fields_that_are_absolute_or_escape_are_dropped(tmp_path, bad):
    _manifest_brain(tmp_path, {"persona": "Ada", "soul": bad, "index": bad, "tasks": bad})
    assert read_manifest(tmp_path) == {"persona": "Ada"}


def test_write_creates_the_folder_and_merges_without_losing_fields(tmp_path):
    write_manifest(tmp_path, {"persona": "Ada", "user": "Ana"})
    assert (tmp_path / "wisp/brain.json").read_text(encoding="utf-8").endswith("}\n")
    write_manifest(tmp_path, {"soul": "s.md", "persona": None})
    assert read_manifest(tmp_path) == {"persona": "Ada", "user": "Ana", "soul": "s.md"}
    write_manifest(tmp_path, {"persona": "Ada"})
    assert read_manifest(tmp_path) == {"persona": "Ada", "user": "Ana", "soul": "s.md"}


def test_write_refuses_a_path_that_escapes_the_brain(tmp_path):
    with pytest.raises(ValueError):
        write_manifest(tmp_path, {"soul": "../x.md"})
    assert not (tmp_path / "wisp/brain.json").exists()


def test_resolve_defaults_and_declared_files(tmp_path):
    assert resolve_brain_files(tmp_path, None) == (tmp_path / "index.md", tmp_path / "pendencias.md", None)
    assert resolve_brain_files(tmp_path, {"persona": "K"}) == (tmp_path / "index.md", tmp_path / "pendencias.md", None)
    assert resolve_brain_files(tmp_path, FULL) == (
        tmp_path / "indice.md", tmp_path / "tarefas/pendencias.md", tmp_path / "notas/alma.md")


def test_brain_on_an_existing_manifest_writes_nothing(fake_home):
    brain = _manifest_brain(fake_home / "vault")
    before = _tree(brain)
    runner = SubprocessRunner()
    report = setup_brain(runner, _paths(fake_home), WispConfig(), path=brain, dry_run=False)
    assert report.status == "skipped"
    assert report.data["manifest"] == FULL and report.data["existing"] is True
    assert _tree(brain) == before and not (brain / ".git").exists()
    assert load_config().brain == str(brain)


@needs_git
def test_brain_on_a_git_repo_with_head_and_no_manifest_is_not_seeded(fake_home):
    brain = fake_home / "vault"
    brain.mkdir()
    (brain / "a.md").write_text("a", encoding="utf-8")
    _git(brain, "init", "-b", "main")
    _git(brain, "add", "-A")
    _git(brain, "commit", "-m", "x")
    before = _tree(brain)
    report = setup_brain(SubprocessRunner(), _paths(fake_home), WispConfig(), path=brain, dry_run=False)
    assert report.status == "skipped" and report.data["existing"] is True and report.data["manifest"] is None
    assert _tree(brain) == before
    assert _git(brain, "rev-list", "--count", "HEAD") == "1"


@needs_git
def test_detect_is_read_only(fake_home):
    missing = fake_home / "nope"
    report = setup_brain(SubprocessRunner(), _paths(fake_home), WispConfig(), path=missing, dry_run=False, detect=True)
    assert report.data == {"path": str(missing), "exists": False, "is_git": False, "has_head": False, "manifest": None}
    assert not missing.exists() and not load_config().brain
    brain = _manifest_brain(fake_home / "vault")
    _git(brain, "init", "-b", "main")
    before = _tree(brain)
    data = setup_brain(SubprocessRunner(), _paths(fake_home), WispConfig(), path=brain, dry_run=False, detect=True).data
    assert (data["exists"], data["is_git"], data["has_head"], data["manifest"]) == (True, True, False, FULL)
    assert _tree(brain) == before


@pytest.fixture
def bare_remote(tmp_path):
    work = _manifest_brain(tmp_path / "work")
    _git(work, "init", "-b", "main")
    _git(work, "add", "-A")
    _git(work, "commit", "-m", "brain")
    remote = tmp_path / "remote.git"
    subprocess.run(["git", "clone", "--bare", str(work), str(remote)], check=True, capture_output=True)
    return remote


URL = "https://git.example.test/me/brain.git"


class LocalRemote(SubprocessRunner):
    """Runs the real git but points a clone at the local bare repo instead of the network url; records every call."""

    def __init__(self, remote):
        self.remote, self.calls = str(remote), []

    def run(self, argv, **kw):
        args = list(argv)
        self.calls.append((args, kw.get("env")))
        if "clone" in args:
            args[args.index(URL)] = self.remote
        return super().run(args, **kw)


@needs_git
def test_clone_into_a_missing_or_empty_folder_connects_the_brain(fake_home, bare_remote):
    target = fake_home / "deep/er/brain"
    runner = LocalRemote(bare_remote)
    report = setup_brain(runner, _paths(fake_home), WispConfig(), path=target, dry_run=False, clone=URL)
    assert report.status == "done", report
    assert report.data["manifest"] == FULL and (target / "nota.md").is_file()
    assert not (target / "index.md").exists()
    assert load_config().brain == str(target)
    argv, env = next(call for call in runner.calls if "clone" in call[0])
    assert argv[1:5] == ["-c", "core.longpaths=true", "clone", "--"]
    assert env["GIT_TERMINAL_PROMPT"] == "0" and env["GCM_INTERACTIVE"] == "never"
    assert len(env) > 2
    empty = fake_home / "empty"
    empty.mkdir()
    again = setup_brain(LocalRemote(bare_remote), _paths(fake_home), WispConfig(), path=empty, dry_run=False, clone=URL)
    assert again.status == "done" and (empty / "nota.md").is_file()


def test_a_failed_clone_says_so_in_portuguese(fake_home):
    class Refused(SubprocessRunner):
        def run(self, argv, **kw):
            if "clone" in argv:
                return RunResult(list(argv), 128, "", "fatal: could not read Username")
            return super().run(argv, **kw)

    report = setup_brain(Refused(), _paths(fake_home), WispConfig(), path=fake_home / "x", dry_run=False, clone=URL)
    assert report.status == "failed" and "não consegui baixar o cérebro" in report.summary and not load_config().brain


@needs_git
def test_clone_into_a_folder_with_files_is_refused(fake_home):
    target = fake_home / "busy"
    target.mkdir()
    (target / "mine.md").write_text("x", encoding="utf-8")
    report = setup_brain(SubprocessRunner(), _paths(fake_home), WispConfig(), path=target, dry_run=False, clone=URL)
    assert report.status == "failed" and "já tem arquivos" in report.summary
    assert [p.name for p in target.iterdir()] == ["mine.md"]


@pytest.mark.parametrize("url", ["file:///C:/repo", "C:\\repo\\brain", "/srv/repo.git", "../repo", "-x", "--upload-pack=evil", "ext::sh -c evil",
                                 "http://x.test/r.git", "ftp://x.test/r", "git://x.test/r", "ssh://-oProxyCommand=evil/r", "user@host:r.git",
                                 "https://x.test/a b", "https://x.test/r\nfoo"])
def test_clone_urls_outside_the_allowlist_are_refused(fake_home, url):
    runner = LocalRemote("unused")
    report = setup_brain(runner, _paths(fake_home), WispConfig(), path=fake_home / "x", dry_run=False, clone=url)
    assert report.status == "failed"
    assert not any("clone" in call[0] for call in runner.calls) and not (fake_home / "x").exists()


@pytest.mark.parametrize("url", ["https://github.com/me/brain.git", "ssh://git@host.test:2222/me/brain.git", "git@github.com:me/brain.git", "git@host:/srv/brain.git"])
def test_clone_urls_in_the_allowlist_are_accepted(url):
    assert is_clone_url(url)


def test_profile_without_a_name_takes_persona_user_and_language_from_the_brain(fake_home):
    brain = _manifest_brain(fake_home / "vault", {**FULL, "language": "en"})
    cfg = WispConfig(brain=str(brain), persona="Wisp", user_name="Other", language="pt-BR")
    report = setup_profile(WispPaths.for_os("Darwin", fake_home, {}), cfg, name=None, user_name=None, language=None, avatar=None, dry_run=False)
    assert report.status == "done", report
    assert (cfg.persona, cfg.user_name, cfg.language) == ("Ada", "Ana", "en")
    profile = json.loads((fake_home / ".config/wisp/profile.json").read_text())
    assert profile["persona"]["name"] == "Ada"
    assert profile["blocks"]["tasks"]["file"] == str(brain / "tarefas/pendencias.md")


def test_profile_with_a_name_writes_it_into_the_brain_manifest(fake_home):
    brain = _manifest_brain(fake_home / "vault")
    cfg = WispConfig(brain=str(brain))
    setup_profile(WispPaths.for_os("Darwin", fake_home, {}), cfg, name="Ada", user_name="Rita", language="pt-BR", avatar=None, dry_run=False)
    assert read_manifest(brain) == {**FULL, "persona": "Ada", "user": "Rita"}


def test_profile_dry_run_leaves_the_brain_alone(fake_home):
    brain = fake_home / "vault"
    brain.mkdir()
    setup_profile(WispPaths.for_os("Darwin", fake_home, {}), WispConfig(brain=str(brain)), name="Ada", user_name="Rita", language="pt-BR",
                  avatar=None, dry_run=True)
    assert not (brain / "wisp").exists()


def _cfg_for(home, brain, **kw):
    return WispConfig(brain=str(brain), wisp_dir=str(home / "Wisp"), persona="Ada", user_name="Ana", language="pt-BR", **kw)


def test_values_come_from_the_manifest(fake_home):
    brain = _manifest_brain(fake_home / "vault")
    values = _values(_cfg_for(fake_home, brain))
    assert values["INDEX_FILE"] == str(brain / "indice.md")
    assert values["TASKS_FILE"] == str(brain / "tarefas/pendencias.md")
    assert values["SOUL_FILE"] == str(brain / "notas/alma.md")


def test_render_reads_the_soul_only_when_there_is_one(fake_home):
    template = (resources_root() / "harness/claude-md-block.md").read_text(encoding="utf-8")
    with_soul = _manifest_brain(fake_home / "a")
    without = _manifest_brain(fake_home / "b", {"persona": "Ada", "user": "Ana", "language": "pt-BR"})
    text, _ = _block(resources_root() / "harness", _cfg_for(fake_home, with_soul), _values(_cfg_for(fake_home, with_soul)))
    assert f"read `{with_soul / 'notas/alma.md'}`" in text
    assert f"`{with_soul / 'indice.md'}`" in text and "{{" not in text
    plain, _ = _block(resources_root() / "harness", _cfg_for(fake_home, without), _values(_cfg_for(fake_home, without)))
    assert "identity" not in plain and "SOUL" not in plain and "{{" not in plain
    assert str(without / "index.md") in plain
    assert "{{SOUL_FILE}}" in template


def test_an_agente_seeded_with_the_old_index_placeholder_still_points_at_the_index_file(fake_home):
    brain = _manifest_brain(fake_home / "vault")
    old = "Read `{{BRAIN_DIR}}/index.md` first. Brain {{BRAIN_DIR}}.\n"
    assert render_agente(old, _values(_cfg_for(fake_home, brain))) == f"Read `{brain / 'indice.md'}` first. Brain {brain}.\n"


MAC = "x\n<!-- mac-only -->\n- Mac tasks go through\n- You control the Mac\n<!-- /mac-only -->\ny\n"


def test_mac_only_blocks_are_stripped_on_windows(monkeypatch):
    monkeypatch.setattr(harness_merge.sys, "platform", "win32")
    assert render(MAC, {}) == "x\ny\n"
    assert render_agente(MAC, {}) == "x\ny\n"


def test_mac_only_blocks_are_kept_without_markers_elsewhere(monkeypatch):
    monkeypatch.setattr(harness_merge.sys, "platform", "darwin")
    assert render(MAC, {}) == "x\n- Mac tasks go through\n- You control the Mac\ny\n"


def test_the_shipped_block_has_no_mac_text_on_windows(fake_home, monkeypatch):
    monkeypatch.setattr(harness_merge.sys, "platform", "win32")
    brain = _manifest_brain(fake_home / "vault")
    text, _ = _block(resources_root() / "harness", _cfg_for(fake_home, brain), _values(_cfg_for(fake_home, brain)))
    assert "Mac" not in text and "mac_send" in text and "mac-only" not in text


def test_profile_with_a_name_but_no_language_keeps_the_manifest_language(fake_home):
    brain = _manifest_brain(fake_home / "vault", {**FULL, "language": "en"})
    cfg = WispConfig(brain=str(brain))
    setup_profile(WispPaths.for_os("Darwin", fake_home, {}), cfg, name="Ada", user_name="Rita", language=None, avatar=None, dry_run=False)
    assert cfg.language == "en" and read_manifest(brain)["language"] == "en"
    assert read_manifest(brain)["persona"] == "Ada"


def test_the_boot_hook_reads_the_manifest_tasks_file(fake_home):
    from wisp.hooks import hook_boot

    brain = _manifest_brain(fake_home / "vault")
    (brain / "tarefas").mkdir(parents=True)
    (brain / "tarefas/pendencias.md").write_text("- tarefa do manifesto\n", encoding="utf-8")
    (brain / "pendencias.md").write_text("- tarefa antiga\n", encoding="utf-8")
    out = hook_boot(WispConfig(brain=str(brain)), WispPaths.current())
    assert "tarefa do manifesto" in out and "tarefa antiga" not in out


def test_a_held_secret_is_noted_in_the_manifest_tasks_file(fake_home):
    from wisp.hooks import _note_held

    brain = _manifest_brain(fake_home / "vault")
    assert _note_held(brain, ["segredo.md"], "Ada")
    assert "segredo.md" in (brain / "tarefas/pendencias.md").read_text(encoding="utf-8")
    assert not (brain / "pendencias.md").exists()


def test_the_tasks_feature_falls_back_to_the_manifest_tasks_file(fake_home, monkeypatch):
    from wisp.serve.features import tasks

    brain = _manifest_brain(fake_home / "vault")
    (brain / "tarefas").mkdir(parents=True)
    (brain / "tarefas/pendencias.md").write_text("- x\n", encoding="utf-8")
    monkeypatch.setattr(tasks, "load_config", lambda: WispConfig(brain=str(brain)))
    monkeypatch.setattr(tasks, "_profile_blocks", lambda: {})
    assert tasks.tasks_file() == brain / "tarefas/pendencias.md"


def test_soul_render_without_a_brain_names_a_default_index_and_drops_the_soul_line():
    from wisp.soul import NO_BRAIN, fill

    text = fill((resources_root() / "harness/claude-md-block.md").read_text(encoding="utf-8"), WispConfig())
    assert f"{NO_BRAIN}/index.md" in text and "identity" not in text and "{{" not in text


def _legacy_agente() -> str:
    """The agente.md seeded before the markers, the soul line and INDEX_FILE existed (what a user's Wisp folder holds)."""
    text = (resources_root() / "harness/claude-md-block.md").read_text(encoding="utf-8")
    body = text.split("<!-- wisp:begin -->\n", 1)[1].split("<!-- wisp:end -->", 1)[0]
    body = body.replace("<!-- mac-only -->\n", "").replace("<!-- /mac-only -->\n", "")
    body = "".join(line for line in body.splitlines(keepends=True) if "{{SOUL_FILE}}" not in line)
    return body.replace("{{INDEX_FILE}}", "{{BRAIN_DIR}}/index.md")


def test_the_legacy_agente_loses_its_mac_bullets_on_windows_and_gains_the_soul_line(fake_home, monkeypatch):
    monkeypatch.setattr(harness_merge.sys, "platform", "win32")
    legacy = _legacy_agente()
    assert "- Mac tasks go through" in legacy and "mac-only" not in legacy and "SOUL_FILE" not in legacy
    brain = _manifest_brain(fake_home / "vault")
    out = render_agente(legacy, _values(_cfg_for(fake_home, brain)))
    soul = brain / "notas/alma.md"
    assert "Mac tasks go through" not in out and "You control" not in out and "Schedule and reminders come from the Mac" not in out
    assert "Money is integer cents" in out and "Never post, send" in out
    assert str(brain / "indice.md") in out and "{{" not in out
    lines = out.splitlines()
    here = next(i for i, line in enumerate(lines) if line.startswith("- The brain is the folder"))
    assert lines[here + 1] == f"- At the start of every session read `{soul}`: it is your identity, who you are and how you act."
    assert out.count(str(soul)) == 1


def test_the_legacy_agente_without_a_soul_gets_no_soul_line(fake_home, monkeypatch):
    monkeypatch.setattr(harness_merge.sys, "platform", "win32")
    brain = _manifest_brain(fake_home / "vault", {"persona": "Ada"})
    out = render_agente(_legacy_agente(), _values(_cfg_for(fake_home, brain)))
    assert "identity" not in out and "Mac tasks go through" not in out


def test_the_legacy_agente_keeps_its_mac_bullets_off_windows(fake_home, monkeypatch):
    monkeypatch.setattr(harness_merge.sys, "platform", "darwin")
    brain = _manifest_brain(fake_home / "vault")
    assert "- Mac tasks go through" in render_agente(_legacy_agente(), _values(_cfg_for(fake_home, brain)))


@pytest.mark.parametrize("field,value", [("soul", "a/.GIT/x.md"), ("index", ".git"), ("tasks", "x\\.git\\y"), ("soul", "a\nb.md"),
                                         ("index", "a\x00b"), ("persona", "Kl\naus"), ("user", "A\rle"), ("language", "pt BR"),
                                         ("persona", "{{x}}"), ("user", "<!-- x -->")])
def test_hardened_fields_are_dropped_on_read_and_refused_on_write(tmp_path, field, value):
    _manifest_brain(tmp_path, {"language": "pt-BR", field: value})
    assert read_manifest(tmp_path).get(field) is None
    with pytest.raises(ValueError):
        write_manifest(tmp_path / "other", {field: value})


def test_a_git_named_file_is_not_a_git_component(tmp_path):
    _manifest_brain(tmp_path, {"soul": "notes/.gitkeep", "index": "a.git/x.md"})
    assert read_manifest(tmp_path) == {"soul": "notes/.gitkeep", "index": "a.git/x.md"}


def test_profile_with_only_a_user_name_keeps_the_manifest_persona_and_manifest_file(fake_home):
    brain = _manifest_brain(fake_home / "vault", {"persona": "Ada", "language": "pt-BR"})
    before = read_manifest(brain)
    assert "user" not in before
    cfg = WispConfig(brain=str(brain))
    report = setup_profile(WispPaths.for_os("Darwin", fake_home, {}), cfg, name=None, user_name="Rita", language=None, avatar=None, dry_run=False)
    assert report.status == "done", report
    assert (cfg.persona, cfg.user_name) == ("Ada", "Rita")
    assert read_manifest(brain) == before


def test_cli_profile_on_windows_never_asks_the_system_for_the_user_name(fake_home, monkeypatch, capsys):
    from wisp.cli import main

    asked = []
    monkeypatch.setattr(SubprocessRunner, "run", lambda self, argv, **kw: asked.append(argv))
    monkeypatch.setattr("wisp.cli.sys.platform", "win32")
    main(["setup", "profile", "--name", "Ada", "--json"])
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "failed" and out["summary"] == "falta o seu nome"
    assert ["id", "-F"] not in asked
