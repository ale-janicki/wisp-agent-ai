"""Whether the engine the user picked can answer right now: the Mac's OnboardingGate, decided by the sidecar."""
from __future__ import annotations

import json
import os
import time
from typing import Any

from wisp.serve.engines import codex, local
from wisp.serve.engines.process import run_command
from wisp.serve.store import is_auth_error

LOGIN_CACHE_SECONDS = 20.0
LOGIN_TIMEOUT = 10.0

TEXTS: dict[str, tuple[str, str, str | None]] = {
    "ready": ("", "", None),
    "profileInvalid": ("Perfil inválido", "", None),
    "claudeMissing": ("Conecte o Claude", "Conecte o Claude em Ajustes > Modelo.", "settings"),
    "claudeLoggedOut": ("Conecte o Claude", "Conecte o Claude em Ajustes > Modelo.", "settings"),
    "codexMissing": ("Conecte o Codex", "Conecte o Codex em Ajustes > Modelo.", "settings"),
    "codexLoggedOut": ("Conecte o Codex", "Conecte o Codex em Ajustes > Modelo.", "settings"),
    "localChecking": ("Verificando…", "", None),
    "localRuntimeInstalling": ("IA local quase pronta", "O componente de IA local ainda não está pronto.", "settings"),
}


def verdict(state: str, detail: str | None = None) -> dict[str, Any]:
    title, text, action = TEXTS[state]
    return {"state": state, "title": title, "detail": detail or text, "action": action, "blocks": state != "ready"}


def profile_problem(profile_text: str | None) -> str | None:
    if profile_text is None:
        return None
    try:
        value = json.loads(profile_text)
    except ValueError as error:
        return f"O perfil não é um JSON válido: {error}"
    return None if isinstance(value, dict) else "O perfil precisa ser um objeto JSON."


def claude_logged_in(executable: str, env: dict[str, str], now=time.monotonic, cache: dict | None = None) -> bool | None:
    """True or False when `claude auth status` says so, None when it could not be asked."""
    cache = cache if cache is not None else _CACHE
    stamp, value = cache.get(executable, (0.0, None))
    if now() - stamp < LOGIN_CACHE_SECONDS:
        return value
    ran = run_command([executable, "auth", "status", "--json"], env, LOGIN_TIMEOUT)
    value = None
    if ran.started and not ran.timed_out:
        try:
            status = json.loads(ran.stdout.decode("utf-8", "replace"))
            if isinstance(status, dict) and isinstance(status.get("loggedIn"), bool):
                value = status["loggedIn"]
        except ValueError:
            value = None
    cache[executable] = (now(), value)
    return value


_CACHE: dict[str, tuple[float, bool | None]] = {}


def forget_login_cache() -> None:
    _CACHE.clear()


def decide(active: str, profile_error: str | None, claude_found: bool, claude_logged: bool | None,
           auth_required: bool, codex_state: codex.Readiness | None, local_state: local.Readiness | None) -> dict:
    if profile_error:
        return verdict("profileInvalid", profile_error)
    if active == "codex" and codex_state is not None:
        if not codex_state.installed:
            return verdict("codexMissing")
        return verdict("ready") if codex_state.logged_in else verdict("codexLoggedOut")
    if active == "local":
        if local_state is None:
            return verdict("localChecking")
        if local_state.ready:
            return verdict("ready")
        return verdict("localRuntimeInstalling", f"A IA local não está pronta: {local_state.missing or 'sem detalhe'}.")
    if not claude_found:
        return verdict("claudeMissing")
    return verdict("claudeLoggedOut") if auth_required or claude_logged is False else verdict("ready")


def check(host, profile_text: str | None) -> dict:
    """Runs the probes the active engine needs (called off the event loop)."""
    active = host.active_engine()
    problem = profile_problem(profile_text)
    from wisp.serve.claude_session import ClaudeNotFound
    found, logged, codex_state, local_state = True, None, None, None
    if active == "codex":
        binary, env = host.engine_environment()
        codex_state = codex.check(None, binary, env, None)
    elif active == "local":
        binary, env = host.engine_environment()
        local_state = local.check(binary, env)
    else:
        try:
            executable = host.claude_path()
        except ClaudeNotFound:
            found = False
        else:
            logged = claude_logged_in(executable, dict(os.environ))
    result = decide(active, problem, found, logged, host.auth_required and active == "claude", codex_state, local_state)
    result["engine"] = active
    return result


__all__ = ["check", "decide", "forget_login_cache", "is_auth_error", "verdict"]
