import json
import os
import re
import subprocess
import sys
import time
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path

from wisp import compat
from wisp.config import WispConfig, load_config
from wisp.fsops import atomic_write, ensure_dir
from wisp.hooks import commit_brain, git_identity
from wisp.jobs import JobManager, JobSpec, JobState, manager_for
from wisp.paths import WispPaths, exe, venv_bin
from wisp.runner import Runner, SubprocessRunner

JOB_LABEL = "ai.wisp.brain-sync"
JOB_INTERVAL_S = 300
STATE_NAME = "brain-sync.json"
LOCK_NAME = "brain-sync.lock"
LOCK_STALE_S = 600
DEFAULT_TIMEOUT = 120.0
HOOK_PULL_TIMEOUT = 15.0
GIT_NO_PROMPT = {"GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"}
NO_REMOTE_REF = "couldn't find remote ref"
EXIT_FAILED = 1
EXIT_CONFLICT = 3
HANDLED_STATUSES = {"ok", "no_remote", "disabled", "locked", "no_brain"}


@dataclass
class SyncResult:
    status: str
    message: str
    pulled: bool = False
    pushed: bool = False
    conflicts: list[str] = field(default_factory=list)
    at: str = ""

    @property
    def exit_code(self) -> int:
        if self.status in HANDLED_STATUSES:
            return 0
        return EXIT_CONFLICT if self.status == "conflict" else EXIT_FAILED


class _Budget(Exception):
    pass


def state_path(paths: WispPaths) -> Path:
    return paths.state / STATE_NAME


def read_state(paths: WispPaths) -> dict:
    try:
        value = json.loads(state_path(paths).read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _write_state(paths: WispPaths, result: SyncResult, extra: dict | None = None) -> None:
    previous = read_state(paths)
    state = {**previous, **asdict(result), **(extra or {})}
    if result.status == "ok":
        state["ok_at"] = result.at
    ensure_dir(paths.state)
    atomic_write(state_path(paths), json.dumps(state, indent=2, ensure_ascii=False, sort_keys=True) + "\n", mode=0o600)


def _brain(cfg: WispConfig) -> Path | None:
    if not cfg.brain:
        return None
    brain = Path(cfg.brain).expanduser()
    return brain if brain.is_dir() else None


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform != "win32":
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        except OSError:
            return True
        return True
    import ctypes

    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = ctypes.c_void_p
    handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return kernel.GetLastError() == 5  # access denied: it exists
    try:
        code = ctypes.c_ulong()
        return bool(kernel.GetExitCodeProcess(ctypes.c_void_p(handle), ctypes.byref(code))) and code.value == 259  # STILL_ACTIVE
    finally:
        kernel.CloseHandle(ctypes.c_void_p(handle))


def _lock_stale(lock: Path, timeout: float) -> bool:
    """A lock is stale when the process that took it is gone, or it has been held longer than any run may last."""
    try:
        pid_text, _, started_text = lock.read_text("utf-8").partition("\n")
        pid, started = int(pid_text), float(started_text or 0)
    except (OSError, ValueError):
        pid, started = 0, 0.0
    try:
        started = started or lock.stat().st_mtime
    except OSError:
        return True
    return not _pid_alive(pid) or time.time() - started > max(LOCK_STALE_S, timeout + 60)


def _acquire(lock: Path, timeout: float = DEFAULT_TIMEOUT) -> bool:
    ensure_dir(lock.parent)
    for _ in range(2):
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                if not _lock_stale(lock, timeout):
                    return False
                lock.unlink()
            except FileNotFoundError:
                continue
            except OSError:
                return False
            continue
        with os.fdopen(fd, "w") as handle:
            handle.write(f"{os.getpid()}\n{time.time()}")
        return True
    return False


def _release(lock: Path) -> None:
    try:
        lock.unlink()
    except OSError:
        pass


def sync(cfg: WispConfig, paths: WispPaths, runner: Runner, mode: str = "both", timeout: float = DEFAULT_TIMEOUT) -> SyncResult:
    """Commit what the brain has, then pull and push it. Never forces, never resets, never leaves a rebase half done."""
    now = datetime.now().astimezone()
    result = _guarded(cfg, paths, runner, mode, timeout, now)
    result.at = now.isoformat(timespec="seconds")
    if result.status != "locked":
        try:
            _write_state(paths, result)
        except OSError:
            pass
    return result


def _guarded(cfg: WispConfig, paths: WispPaths, runner: Runner, mode: str, timeout: float, now: datetime) -> SyncResult:
    if not cfg.brain_sync:
        return SyncResult("disabled", "sincronização desligada")
    brain = _brain(cfg)
    if brain is None:
        return SyncResult("no_brain", "sem brain")
    if not (brain / ".git").exists():
        return SyncResult("no_remote", "sem remoto")
    env = {**os.environ, **GIT_NO_PROMPT}
    deadline = time.monotonic() + timeout

    def git(*args: str, global_args: tuple[str, ...] = ()):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise _Budget
        return runner.run(["git", "-C", str(brain), "-c", "core.longpaths=true", *global_args, *args], timeout=remaining, env=env)

    if git("remote", "get-url", "origin").exit != 0:
        return SyncResult("no_remote", "sem remoto")
    lock = paths.state / LOCK_NAME
    if not _acquire(lock, timeout):
        return SyncResult("locked", "outra sincronização está rodando")
    try:
        return _run(cfg, brain, git, mode, now)
    except _Budget:
        return SyncResult("failed", "o tempo da sincronização acabou; tento de novo na próxima")
    except Exception as error:
        return SyncResult("failed", f"a sincronização falhou ({type(error).__name__})")
    finally:
        _release(lock)


def _out(result) -> str:
    lines = (result.stderr or result.stdout).strip().splitlines()
    return lines[-1] if lines else ""


def _rebase_in_progress(brain: Path) -> bool:
    return any((brain / ".git" / name).exists() for name in ("rebase-merge", "rebase-apply"))


def _unmerged(git) -> list[str]:
    return [line for line in git("diff", "--name-only", "--diff-filter=U").stdout.splitlines() if line.strip()]


def _run(cfg: WispConfig, brain: Path, git, mode: str, now: datetime) -> SyncResult:
    if _rebase_in_progress(brain):
        return SyncResult("failed", "há um rebase em andamento no brain; termine ou aborte antes")
    left = _unmerged(git)
    if left:
        return SyncResult("conflict", "há arquivos com conflito no brain; resolva à mão antes de sincronizar", conflicts=left)
    commit_brain(cfg, _GitBridge(git), f"sync: {_hostname()} {now:%Y-%m-%d %H:%M}")
    if git("rev-parse", "--verify", "-q", "HEAD").exit != 0:
        return SyncResult("ok", "o brain ainda não tem commits")
    branch = git("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
    if not branch or branch == "HEAD":
        return SyncResult("failed", "o brain não está em um branch")
    identity = tuple(git_identity(cfg, git))
    has_upstream = git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}").exit == 0
    pulled = False
    if mode != "push":
        before = git("rev-parse", "HEAD").stdout.strip()
        pull = git("pull", "--rebase", "--autostash", *([] if has_upstream else ["origin", branch]), global_args=identity)
        if pull.exit != 0:
            text = pull.stderr + pull.stdout
            if NO_REMOTE_REF in text:
                pass
            elif _rebase_in_progress(brain):
                files = _unmerged(git)
                git("rebase", "--abort")
                return SyncResult("conflict", "conflito ao juntar com o GitHub; mantive o que é local", conflicts=files)
            else:
                return SyncResult("failed", _out(pull) or "o pull falhou")
        conflicted = _unmerged(git)
        if conflicted:
            return SyncResult("conflict", "o GitHub mudou arquivos que estavam fora do commit; resolva à mão", conflicts=conflicted)
        pulled = git("rev-parse", "HEAD").stdout.strip() != before
    pushed = False
    if _ahead(git, branch):
        push = git("push", *([] if has_upstream else ["-u"]), "origin", branch, global_args=identity)
        if push.exit != 0:
            return SyncResult("failed", _out(push) or "o push falhou", pulled=pulled)
        pushed = True
    return SyncResult("ok", _summary(pulled, pushed), pulled=pulled, pushed=pushed)


def _ahead(git, branch: str) -> bool:
    count = git("rev-list", "--count", f"origin/{branch}..HEAD")
    if count.exit == 0:
        return int(count.stdout.strip() or 0) > 0
    return git("rev-parse", "--verify", "-q", "HEAD").exit == 0


def _summary(pulled: bool, pushed: bool) -> str:
    if pulled and pushed:
        return "trouxe e enviou mudanças"
    return "trouxe mudanças do GitHub" if pulled else "enviou mudanças para o GitHub" if pushed else "tudo em dia"


def _hostname() -> str:
    import platform

    return platform.node() or "pc"


class _GitBridge:
    """Lets the brain-commit path run through the one git helper that already carries the timeouts and the env."""

    def __init__(self, git):
        self._git = git

    def run(self, argv, *, stdin=None, timeout=60, env=None, cwd=None):
        args = list(argv)
        return self._git(*args[args.index("-C") + 2:])


def external_sync(cfg: WispConfig) -> bool:
    """True when the config names a sync command that is not this one: it keeps the job it had before."""
    command = (cfg.telegram.brain_sync_cmd if cfg.telegram else None) or ""
    words = command.split()
    ours = len(words) >= 3 and words[-2:] == ["brain", "sync"] and Path(words[0].strip("\"'")).stem == "wisp"
    return bool(words) and not ours


def wants_hooks(cfg: WispConfig) -> bool:
    return cfg.brain_sync and not external_sync(cfg)


def hook_pull(cfg: WispConfig, paths: WispPaths) -> int:
    try:
        if wants_hooks(cfg):
            sync(cfg, paths, SubprocessRunner(), "pull", HOOK_PULL_TIMEOUT)
    except Exception as error:
        print(f"wisp hook brain-sync-pull: {type(error).__name__}", file=sys.stderr)
    return 0


def hook_push(cfg: WispConfig, paths: WispPaths) -> int:
    try:
        if wants_hooks(cfg) and _brain(cfg) is not None:
            subprocess.Popen(
                push_argv(),
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True,
                **_detached())
    except Exception as error:
        print(f"wisp hook brain-sync-push: {type(error).__name__}", file=sys.stderr)
    return 0


def push_argv() -> list[str]:
    python = Path(sys.executable)
    windowless = python.with_name("pythonw.exe")
    if sys.platform == "win32" and windowless.is_file():
        python = windowless
    return [str(python), "-m", "wisp", "brain", "sync", "--push", "--json"]


def _detached() -> dict:
    if compat.IS_WINDOWS:
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW}
    return {"start_new_session": True}


def job_spec(paths: WispPaths) -> JobSpec:
    return JobSpec(
        label=JOB_LABEL,
        program=[str(venv_bin(Path(sys.prefix)) / exe("wisp")), "brain", "sync"],
        env={},
        log_path=paths.state / "logs" / "brain-sync.log",
        keep_alive=False, run_at_load=False, interval_s=JOB_INTERVAL_S,
    )


def _jobs(paths: WispPaths, runner: Runner) -> JobManager | None:
    if sys.platform != "win32":
        return None
    return manager_for("Windows", paths, runner, 0)


def ensure_job(cfg: WispConfig, paths: WispPaths, runner: Runner) -> None:
    """Windows only: the every-five-minutes task exists while the brain has an origin and the sync is on."""
    jobs = _jobs(paths, runner)
    brain = _brain(cfg)
    if jobs is None or brain is None or not wants_hooks(cfg):
        return
    if runner.run(["git", "-C", str(brain), "remote", "get-url", "origin"], timeout=10).exit != 0:
        return
    if jobs.state(JOB_LABEL) == JobState.NOT_INSTALLED:
        jobs.install(job_spec(paths), load=False)
    _mark_job(paths, True)


def set_enabled(on: bool, paths: WispPaths, runner: Runner) -> None:
    """The settings toggle: saves the flag and puts the periodic task in or takes it out."""
    from wisp.config import save_config

    cfg = load_config()
    cfg.brain_sync = on
    save_config(cfg)
    jobs = _jobs(paths, runner)
    if jobs is None:
        return
    if on:
        ensure_job(cfg, paths, runner)
    elif jobs.state(JOB_LABEL) != JobState.NOT_INSTALLED:
        jobs.remove(JOB_LABEL)
        _mark_job(paths, False)


def _mark_job(paths: WispPaths, installed: bool) -> None:
    state = read_state(paths)
    state["job"] = installed
    ensure_dir(paths.state)
    atomic_write(state_path(paths), json.dumps(state, indent=2, ensure_ascii=False, sort_keys=True) + "\n", mode=0o600)


def run(args, cfg: WispConfig, paths: WispPaths) -> int:
    mode = "push" if args.push or args.mode == "push" else "pull" if args.pull or args.mode == "pull" else "both"
    result = sync(cfg, paths, SubprocessRunner(), mode, args.timeout)
    try:
        ensure_job(cfg, paths, SubprocessRunner())
    except Exception:
        pass
    if args.json:
        print(json.dumps(asdict(result), ensure_ascii=False))
    else:
        files = f" ({', '.join(result.conflicts)})" if result.conflicts else ""
        print(f"brain sync: {result.message}{files}")
    return result.exit_code
