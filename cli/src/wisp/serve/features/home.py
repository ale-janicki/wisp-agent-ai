from __future__ import annotations

import json
import os
import time
import webbrowser
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit, urlunsplit

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from wisp.config import load_config
from wisp.paths import WispPaths
from wisp.serve.protocol import ENGINE
from wisp.serve.store import format_time
from wisp.soul_config import profile_path

from .home_usage import UsageIndex
from .settings import store as settings_store

FIVE_HOUR = "five_hour"
SEVEN_DAY = "seven_day"
RECENT = 5
TILES = ("music", "usage", "alerts", "conversation")


def _profile(paths: WispPaths | None = None) -> dict:
    try:
        raw = json.loads(profile_path(paths).read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return raw if isinstance(raw, dict) else {}


def _text(value) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def profile_info(paths: WispPaths | None = None) -> dict:
    persona = _profile(paths).get("persona")
    persona = persona if isinstance(persona, dict) else {}
    user = _text(persona.get("user"))
    if user is None:
        try:
            user = _text(load_config().user_name)
        except (OSError, ValueError):
            user = None
    if user is None:
        try:
            import getpass
            user = _text(getpass.getuser())
        except (KeyError, OSError):
            user = None
    return {"user": user, "first_name": user.split()[0] if user else None,
            "persona": _text(persona.get("name")) or "Wisp", "language": _text(persona.get("language")) or "pt-BR"}


def _window(raw, now: float) -> dict | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("used_percentage"), (int, float)):
        return None
    resets = raw.get("resets_at")
    return {"utilization": raw["used_percentage"] / 100, "resets_at": resets if isinstance(resets, (int, float)) else None}


def usage_rows(snapshot: dict, now: float) -> list[dict]:
    rows = []
    for kind, key in (("session", FIVE_HOUR), ("week", SEVEN_DAY)):
        window = _window(snapshot.get(key), now)
        if window is None:
            rows.append({"kind": kind, "state": "used", "percent": 0, "resets_at": None, "severity": "normal"})
        elif window["resets_at"] is not None and window["resets_at"] <= now:
            rows.append({"kind": kind, "state": "renewed"})
        else:
            use = window["utilization"]
            rows.append({"kind": kind, "state": "used", "percent": int(use * 100 + 0.5), "resets_at": window["resets_at"],
                         "severity": "critical" if use >= 0.9 else "warning" if use >= 0.75 else "normal"})
    return rows


def file_limits(paths: WispPaths | None = None) -> tuple[float, dict] | None:
    """The limits file the profile names: (captured_at, {five_hour, seven_day} as the file spells them)."""
    blocks = _profile(paths).get("blocks")
    usage = blocks.get("usage") if isinstance(blocks, dict) else None
    path = _text(usage.get("limits")) if isinstance(usage, dict) else None
    if path is None:
        return None
    try:
        data = json.loads(Path(os.path.expanduser(path)).read_text("utf-8"))
    except (OSError, ValueError):
        return None
    captured = data.get("captured_at") if isinstance(data, dict) else None
    if not isinstance(captured, (int, float)) or isinstance(captured, bool) \
            or not any(_window(data.get(k), 0) for k in (FIVE_HOUR, SEVEN_DAY)):
        return None
    return float(captured), {k: data.get(k) for k in (FIVE_HOUR, SEVEN_DAY)}


def own_limits(host) -> tuple[float, dict] | None:
    """What this app's own Claude sessions last reported (`rate_limit_event`), in the limits file's spelling."""
    seen = getattr(host, "rate_limit", None)
    if not isinstance(seen, dict):
        return None
    windows = {}
    for key in (FIVE_HOUR, SEVEN_DAY):
        window = seen.get(key)
        utilization = window.get("utilization") if isinstance(window, dict) else None
        if isinstance(utilization, bool) or not isinstance(utilization, (int, float)):
            continue
        windows[key] = {"used_percentage": utilization * 100, "resets_at": window.get("resets_at")}
    if not windows:
        return None
    return float(getattr(host, "rate_limit_at", 0.0) or 0.0), windows


def newest_limits(a: tuple[float, dict] | None, b: tuple[float, dict] | None) -> tuple[float, dict] | None:
    """The newer reading wins; a window it lacks comes from the older one (the Mac's PlanLimitsSnapshot.newest)."""
    if a is None or b is None:
        return a or b
    (newer, fresh), (_, older) = (b, a) if b[0] > a[0] else (a, b)
    return newer, {k: fresh.get(k) if _window(fresh.get(k), 0) else older.get(k) for k in (FIVE_HOUR, SEVEN_DAY)}


def read_limits(paths: WispPaths | None = None, now: float | None = None, host=None) -> dict | None:
    found = newest_limits(file_limits(paths), own_limits(host) if host is not None else None)
    if found is None:
        return None
    captured, windows = found
    return {"captured_at": captured, "rows": usage_rows(windows, time.time() if now is None else now)}


def normalize_order(saved) -> list[str]:
    """The Mac's DashboardTileID.normalized: known tiles once each in the saved order, the missing ones after."""
    kept = []
    for tile in saved if isinstance(saved, list) else []:
        if tile in TILES and tile not in kept:
            kept.append(tile)
    return kept + [t for t in TILES if t not in kept]


async def get_profile(request: Request) -> Response:
    return JSONResponse(profile_info())


async def get_conversations(request: Request) -> Response:
    store = request.app.state.host.store
    items = [{"id": str(r["id"]).lower(), "title": r["title"], "updated_at": format_time(r["updatedAt"]),
              "preview": r.get("lastPreview"), "telegram": r.get("telegramThread") is not None, "engine": ENGINE}
             for r in store.all()]
    return JSONResponse({"items": items[:RECENT], "total": len(items)})


_usage_index: UsageIndex | None = None


def usage_index() -> UsageIndex:
    global _usage_index
    if _usage_index is None:
        _usage_index = UsageIndex()
    return _usage_index


async def get_usage(request: Request) -> Response:
    import asyncio
    return JSONResponse({"limits": read_limits(host=request.app.state.host),
                         "tokens": await asyncio.to_thread(usage_index().summary)})


async def get_order(request: Request) -> Response:
    return JSONResponse({"order": normalize_order(settings_store.read_settings().get("dashboardOrder"))})


async def put_order(request: Request) -> Response:
    try:
        body = await request.json()
    except ValueError:
        body = {}
    order = body.get("order") if isinstance(body, dict) else None
    if order is not None and not isinstance(order, list):
        return JSONResponse({"error": "order deve ser uma lista"}, status_code=400)
    # null puts the default order back (the Mac's "Restaurar ordem").
    settings_store.write_settings({"dashboardOrder": None if order is None else normalize_order(order)})
    return JSONResponse({"order": normalize_order(settings_store.read_settings().get("dashboardOrder"))})


OPENABLE_SCHEMES = {"http", "https", "zoommtg", "zoomus", "msteams", "webex", "facetime"}


def _open_url(url: str) -> None:
    webbrowser.open(url)


def _is_obsidian_open(parts) -> bool:
    """Only `obsidian://open?vault=<v>&file=<f>`: no other action (advanced-uri, new, ...), no other parameter, no extras."""
    if parts.netloc != "open" or parts.path or parts.fragment:
        return False
    try:
        query = parse_qsl(parts.query, keep_blank_values=True, strict_parsing=True)
    except ValueError:
        return False
    if [key for key, _ in query] != ["vault", "file"]:
        return False
    return all(value and all(ch.isprintable() for ch in value) for _, value in query)


def safe_link(url: object) -> str | None:
    if not isinstance(url, str) or not url or "\\" in url:
        return None
    if any(ch.isspace() or not ch.isprintable() for ch in url):
        return None
    try:
        parts = urlsplit(url)
        host = parts.hostname
    except ValueError:
        return None
    if parts.scheme.lower() == "obsidian":
        return urlunsplit(parts) if _is_obsidian_open(parts) else None
    if parts.scheme.lower() not in OPENABLE_SCHEMES or not host:
        return None
    return urlunsplit(parts)


async def post_open(request: Request) -> Response:
    try:
        body = await request.json()
    except ValueError:
        body = {}
    link = safe_link(body.get("url") if isinstance(body, dict) else None)
    if link is None:
        return JSONResponse({"error": "link inválido"}, status_code=400)
    _open_url(link)
    return JSONResponse({"ok": True})


routes = [Route("/profile", get_profile, methods=["GET"]), Route("/conversations", get_conversations, methods=["GET"]),
          Route("/usage", get_usage, methods=["GET"]), Route("/order", get_order, methods=["GET"]),
          Route("/order", put_order, methods=["PUT"]), Route("/open", post_open, methods=["POST"])]
