import os
import re
from pathlib import Path

from wisp.brain_manifest import read_manifest
from wisp.config import WispConfig, save_config
from wisp.doctor import is_windows, locate_git
from wisp.fsops import copy_file, ensure_dir
from wisp.layout import resolve_layout
from wisp.paths import WispPaths, resources_root
from wisp.report import Detail, StepReport
from wisp.runner import Runner
from wisp.setup.windows import GitRunner

PROTECTED = ("Documents", "Desktop", "Downloads", "Library/Mobile Documents")
GIT_EMAIL = "wisp@localhost"


def _template_files() -> list[Path]:
    root = resources_root() / "vault-template"
    return sorted(p.relative_to(root) for p in root.rglob("*") if p.is_file())


def _protected_warning(home: Path, target: Path) -> str | None:
    resolved = target.resolve()
    for rel in PROTECTED:
        if resolved.is_relative_to((home / rel).resolve()):
            return "essa pasta é protegida pelo macOS; o Wisp pode pedir permissão para lê-la"
    return None


def _git(runner: Runner, target: Path, details: list[Detail], *args: str) -> str | None:
    result = runner.run(["git", "-C", str(target), *args], timeout=60)
    details.append(Detail.capture("git " + " ".join(args), result.exit, result.stdout, result.stderr))
    return result.stdout.strip() if result.exit == 0 else None


CLONE_URL = re.compile(r"(?:(?:https|ssh)://[A-Za-z0-9]|git@[A-Za-z0-9.-]+:[^\s:])\S*")
BAD_CLONE_URL = "endereço do repositório não aceito; use https://, ssh:// ou git@servidor:caminho"
CLONE_FAILED = "não consegui baixar o cérebro; confira o endereço e o acesso (repositório privado precisa de login ou chave SSH já configurados)"


def is_clone_url(url: str) -> bool:
    return CLONE_URL.fullmatch(url) is not None


def _clone_env() -> dict[str, str]:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"}
    env.setdefault("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
    return env


def _is_empty_dir(target: Path) -> bool:
    return target.is_dir() and not any(target.iterdir())


def _detect(runner: Runner, paths: WispPaths, target: Path) -> StepReport:
    has_repo = (target / ".git").exists()
    git = locate_git(runner) if is_windows(paths) else "git"
    has_head = False
    if has_repo and git:
        probe = runner.run([git, "-C", str(target), "rev-parse", "--verify", "HEAD"], timeout=60)
        has_head = probe.exit == 0
    info = {"path": str(target), "exists": target.exists(), "is_git": has_repo, "has_head": has_head, "manifest": read_manifest(target)}
    return StepReport("brain", "done", "cérebro examinado; nada foi alterado", data=info)


def setup_brain(
    runner: Runner,
    paths: WispPaths,
    cfg: WispConfig,
    *,
    path: Path | None,
    dry_run: bool,
    clone: str | None = None,
    detect: bool = False,
) -> StepReport:
    target = (path or resolve_layout({"wisp_dir": cfg.wisp_dir}, paths.home).brain).expanduser()
    if detect:
        return _detect(runner, paths, target)
    windows = is_windows(paths)
    if windows:
        git = locate_git(runner)
        if git is None:
            return StepReport("brain", "failed", "falta o Git", data={"step": "system"})
        runner = GitRunner(runner, git)
    elif runner.run(["xcode-select", "-p"], timeout=10).exit != 0:
        return StepReport("brain", "failed", "faltam as Ferramentas de linha de comando", data={"step": "system"})
    data = {"path": str(target)}
    warning = None if windows else _protected_warning(paths.home, target)
    if warning:
        data["warning"] = warning
    if clone:
        if not is_clone_url(clone):
            return StepReport("brain", "failed", BAD_CLONE_URL, data=data)
        if target.exists() and not _is_empty_dir(target):
            return StepReport("brain", "failed", "essa pasta já tem arquivos; escolha uma pasta vazia ou que ainda não exista", data=data)
    template = _template_files()
    missing = [rel for rel in template if not (target / rel).exists()]
    has_repo = (target / ".git").exists()
    if dry_run:
        data["manifest"] = read_manifest(target)
        return StepReport("brain", "done", "dry run: nada foi escrito", data=data)
    details: list[Detail] = []
    if clone:
        ensure_dir(target.parent)
        result = runner.run(["git", "-c", "core.longpaths=true", "clone", "--", clone, str(target)], timeout=900, env=_clone_env())
        details.append(Detail.capture("git clone", result.exit, result.stdout, result.stderr))
        if result.exit != 0:
            return StepReport("brain", "failed", CLONE_FAILED, details, data)
        has_repo = (target / ".git").exists()
        missing = [rel for rel in template if not (target / rel).exists()]
    manifest = read_manifest(target)
    data["manifest"] = manifest
    probe: list[Detail] = []
    has_head = has_repo and _git(runner, target, probe, "rev-parse", "--verify", "HEAD") is not None
    if manifest is not None or has_head:
        # a real brain is never seeded with template files
        cfg.brain = str(target)
        save_config(cfg)
        data["existing"] = True
        return StepReport("brain", "done" if clone else "skipped", "cérebro conectado" if clone else "o cérebro já existe", details, data)

    ensure_dir(target)
    source = resources_root() / "vault-template"
    for rel in missing:
        copy_file(source / rel, target / rel)
    if not has_repo and _git(runner, target, details, "init", "-b", "main") is None:
        return StepReport("brain", "failed", "não consegui criar o repositório do cérebro", details, data)
    if not _git(runner, target, details, "config", "user.name"):
        name = cfg.user_name or "Wisp"
        if _git(runner, target, details, "config", "--local", "user.name", name) is None:
            return StepReport("brain", "failed", "não consegui configurar o git do cérebro", details, data)
    if not _git(runner, target, details, "config", "user.email"):
        if _git(runner, target, details, "config", "--local", "user.email", GIT_EMAIL) is None:
            return StepReport("brain", "failed", "não consegui configurar o git do cérebro", details, data)
    to_commit = [str(rel) for rel in template if (target / rel).exists()]
    if to_commit:
        message = "chore: start the brain from the template"
        staged = _git(runner, target, details, "add", "--", *to_commit)
        if staged is None or _git(runner, target, details, "commit", "-m", message, "--", *to_commit) is None:
            return StepReport("brain", "failed", "não consegui salvar o primeiro commit do cérebro", details, data)
    cfg.brain = str(target)
    save_config(cfg)
    return StepReport("brain", "done", "cérebro criado", details, data)
