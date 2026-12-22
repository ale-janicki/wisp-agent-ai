import asyncio
import base64
import json
import platform
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from wisp import __version__, aprendizados
from wisp.engines import read_active
from wisp.migrate_folder import meetings_pending
from wisp.paths import WispPaths, full_path_hint, is_full_path

from . import automations, store, updates, wisp_cli
from .wisp_cli import run_report, run_wisp

ENGINES = ("claude", "codex", "local")
SETUP_STEPS = ("system", "brain", "harness", "profile", "shim")
PATH_KEYS = ("wisp_dir", "brain")
LESSON_ACTIONS = ("confirm", "discard", "forget")
DOCTOR_TIMEOUT = 40
TELEGRAM_FAILED = "Não consegui falar com o Telegram. Tente de novo."
PROFILE_FAILED = "Não consegui salvar o perfil."
CHECK_FAILED = "Não consegui conferir agora."
CLONE_REFUSED = "O app não clona brains; escolha uma pasta que já existe ou comece um brain novo."


async def body(request: Request) -> dict:
    try:
        value = await request.json()
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def bad(message: str) -> Response:
    return JSONResponse({"error": message}, status_code=400)


async def off_loop(fn, *args):
    return await asyncio.to_thread(fn, *args)


def first_upper(text: str) -> str:
    return text[:1].upper() + text[1:]


def doctor_report(only: str = "", timeout: float = DOCTOR_TIMEOUT) -> dict | None:
    result = run_wisp(["doctor", "--json", *(["--only", only] if only else [])], timeout=timeout)
    parsed = wisp_cli.last_json(result.stdout) if result.exit == 0 and not result.timed_out else None
    return parsed if parsed and isinstance(parsed.get("checks"), list) else None


def lessons_payload(brain: str | None) -> dict:
    root = Path(brain).expanduser() if brain else None
    if root is None or not root.is_dir():
        return {"lessons": [], "pending": []}

    def parse(lines: list[str]) -> list[dict]:
        out = []
        for number, line in enumerate(lines, 1):
            parts = line[2:].split(aprendizados.SEPARATOR)
            origin = parts[2].strip() if len(parts) > 2 else None
            out.append({"number": number, "rule": parts[0].strip(), "date": parts[1].strip() if len(parts) > 1 else None,
                        "origin": origin, "learned_alone": origin == aprendizados.HARVEST_ORIGIN})
        return out

    return {"lessons": parse(aprendizados.read_lines(aprendizados.lessons_path(root))),
            "pending": parse(aprendizados.read_lines(aprendizados.pending_path(root)))}


def pending_meetings(cfg) -> int:
    """How many items of the old `~/Wisp/reunioes` still wait for "Mover reuniões" (0 when that folder is the current one)."""
    try:
        return meetings_pending(WispPaths.current(), cfg)
    except OSError:
        return 0


def state_payload() -> dict:
    cfg = store.config()
    profile = store.read_profile() or {}
    persona = profile.get("persona") if isinstance(profile.get("persona"), dict) else {}
    brain = cfg.brain
    default_brain = cfg.wisp_dir.rstrip("/\\") + "/brain"
    raw = {}
    try:
        raw = json.loads(Path(WispPaths.current().config, "wisp.json").read_text("utf-8"))
    except (OSError, ValueError):
        pass
    missing = not brain or not Path(brain).expanduser().is_dir()
    return {
        "version": __version__, "platform": sys.platform,
        "engine": read_active(Path(cfg.wisp_dir).expanduser()),
        "permission": store.permission(),
        "paths": {"wisp_dir": cfg.wisp_dir, "has_wisp_dir": isinstance(raw.get("wisp_dir"), str),
                  "brain": brain, "brain_default": default_brain, "brain_missing": missing, "brain_learn": cfg.brain_learn},
        "pending_meetings": pending_meetings(cfg),
        "profile": {"name": persona.get("name") or "Wisp", "user": persona.get("user") or "", "avatar": persona.get("avatar")},
        "notices": store.notices(),
        "blocks": {name: bool(store.blocks().get(name)) for name in ("routines", "hooks", "commands")},
        "setup_finished": store.setup_finished(),
        "theme": store.theme(), "notice": store.settings_notice(),
    }


async def get_state(request: Request) -> Response:
    payload = await off_loop(state_payload)
    # What the live sessions learned: a conversation that asked for "auto" and got another mode means this account has no Automático.
    payload["auto_unavailable"] = bool(getattr(request.app.state.host, "auto_unavailable", False))
    return JSONResponse(payload)


async def get_topic_order(request: Request) -> Response:
    saved = (await off_loop(store.read_settings)).get("telegramOrder")
    return JSONResponse({"order": [t for t in saved if isinstance(t, int) and not isinstance(t, bool)] if isinstance(saved, list) else []})


async def get_theme(request: Request) -> Response:
    return JSONResponse(await off_loop(store.theme))


async def post_theme(request: Request) -> Response:
    data = await body(request)
    if data.get("reset") is True:
        await off_loop(store.restore_theme)
        return JSONResponse({"ok": True, **store.theme()})
    problem = await off_loop(store.set_theme, data.get("theme"), data.get("custom"))
    return JSONResponse({"ok": problem is None, "error": problem, **store.theme()})


AVATAR_KINDS = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}
AVATAR_MAX_BYTES = 5 * 1024 * 1024


def avatar_preview(path: str) -> dict:
    """The picture the Perfil would use, as a data URL, with the Mac's rules (png, jpeg, gif or webp up to 5 MB)."""
    if not is_full_path(path):
        return {"ok": False, "error": full_path_hint()}
    file = Path(path.strip()).expanduser()
    kind = AVATAR_KINDS.get(file.suffix.lower())
    if kind is None:
        return {"ok": False, "error": "Use uma imagem PNG, JPEG, GIF ou WebP."}
    try:
        if not file.is_file():
            return {"ok": False, "error": "Não achei esse arquivo."}
        if file.stat().st_size > AVATAR_MAX_BYTES:
            return {"ok": False, "error": "A imagem passa de 5 MB."}
        return {"ok": True, "data_url": f"data:{kind};base64,{base64.b64encode(file.read_bytes()).decode('ascii')}"}
    except OSError:
        return {"ok": False, "error": "Não consegui ler a imagem."}


async def get_avatar_preview(request: Request) -> Response:
    return JSONResponse(await off_loop(avatar_preview, request.query_params.get("path", "")))


def codex_gate() -> dict:
    """Whether the Codex has the approval gate on e-mail sending (`wisp codex check`); ready=None when it could not be read."""
    result = run_wisp(["codex", "check"], timeout=20)
    parsed = wisp_cli.last_json(result.stdout) if not result.timed_out else None
    if parsed is None or not isinstance(parsed.get("ready"), bool):
        return {"ready": None, "problem": None}
    return {"ready": parsed["ready"], "problem": parsed.get("problem") if isinstance(parsed.get("problem"), str) else None}


def _cpu_name() -> str:
    if sys.platform == "win32":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
                name = winreg.QueryValueEx(key, "ProcessorNameString")[0]
            if isinstance(name, str) and name.strip():
                return " ".join(name.split())
        except OSError:
            pass
    return platform.processor() or platform.machine() or "Processador desconhecido"


def _total_memory() -> int | None:
    if sys.platform != "win32":
        return None
    import ctypes

    class Status(ctypes.Structure):
        _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong), ("total", ctypes.c_ulonglong), ("avail", ctypes.c_ulonglong),
                    ("page_total", ctypes.c_ulonglong), ("page_avail", ctypes.c_ulonglong), ("virt_total", ctypes.c_ulonglong),
                    ("virt_avail", ctypes.c_ulonglong), ("ext", ctypes.c_ulonglong)]

    status = Status()
    status.length = ctypes.sizeof(Status)
    return int(status.total) if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)) else None


def hardware() -> dict:
    """What "Este PC" shows in the setup: the processor, the memory and the free space on the disk the Wisp folder is on."""
    folder = Path(store.config().wisp_dir).expanduser()
    probe = next((p for p in (folder, *folder.parents) if p.exists()), Path.home())
    try:
        free = shutil.disk_usage(probe).free
    except OSError:
        free = None
    return {"chip": _cpu_name(), "memory": _total_memory(), "free_disk": free}


async def get_hardware(request: Request) -> Response:
    return JSONResponse(await off_loop(hardware))


async def get_codex_gate(request: Request) -> Response:
    return JSONResponse(await off_loop(codex_gate))


async def get_doctor(request: Request) -> Response:
    only = request.query_params.get("only", "")
    report = await off_loop(doctor_report, only)
    if report is None:
        return JSONResponse({"error": CHECK_FAILED}, status_code=502)
    return JSONResponse(report)


async def post_engine(request: Request) -> Response:
    engine = (await body(request)).get("engine")
    if engine not in ENGINES:
        return bad("motor desconhecido")
    return JSONResponse(await off_loop(lambda: run_report(["config", "set", "engine", engine, "--json"], step="config")))


async def post_path(request: Request) -> Response:
    data = await body(request)
    key, value = data.get("key"), data.get("value")
    if key not in PATH_KEYS or not isinstance(value, str) or not value.strip():
        return bad("caminho inválido")
    report = await off_loop(lambda: run_report(["config", "set", key, value, "--json"], step="config", timeout=120))
    if key == "brain" and report["status"] != "failed":
        report = await off_loop(follow_brain_in_profile, report)
    return JSONResponse(report)


def move_meetings() -> dict:
    """`wisp folder migrate --reunioes`: it never overwrites, leaves what failed where it was and refuses while a recording is running."""
    report = run_report(["folder", "migrate", "--reunioes", "--json"], step="folder-migrate", timeout=1800)
    return {"ok": report["status"] != "failed", "summary": first_upper(report["summary"]), "pending": pending_meetings(store.config())}


async def post_meetings_move(request: Request) -> Response:
    return JSONResponse(await off_loop(move_meetings))


def follow_brain_in_profile(report: dict) -> dict:
    """The new brain also goes into `blocks.memory.root`; a profile managed elsewhere is only warned about."""
    root = (report.get("data") or {}).get("path")
    if not isinstance(root, str) or not root:
        return report
    try:
        done = store.set_memory_root(root)
    except OSError as error:
        return {**report, "summary": f"{report['summary']}; não consegui atualizar o perfil: {error.strerror or type(error).__name__}"}
    if done is None:
        return {**report, "summary": f"{report['summary']}; o perfil é gerenciado fora do Wisp: ajuste blocks.memory.root nele"}
    return report


async def get_folder(request: Request) -> Response:
    return JSONResponse({"path": str(Path(store.config().wisp_dir).expanduser())})


async def post_permission(request: Request) -> Response:
    problem = await off_loop(store.set_permission, (await body(request)).get("choice"))
    if problem is None:
        request.app.state.host.permission_mode_changed()
    return JSONResponse({"ok": problem is None, "error": problem, "permission": await off_loop(store.permission)})


async def post_learn(request: Request) -> Response:
    on = (await body(request)).get("on")
    if not isinstance(on, bool):
        return bad("on (bool) is required")
    try:
        await off_loop(store.set_brain_learn, on)
    except (OSError, ValueError) as error:
        return JSONResponse({"ok": False, "error": f"Não consegui salvar no wisp.json: {error}"})
    warning = await off_loop(automations.sync_colher, on)
    return JSONResponse({"ok": True, **({"warning": warning} if warning else {})})


async def get_learn(request: Request) -> Response:
    return JSONResponse({"on": store.config().brain_learn, "scheduled": await off_loop(automations.colher_scheduled)})


def create_brain() -> dict:
    for step in ("brain", "profile"):
        report = run_report(["setup", step, "--json"], step=step, timeout=120)
        if report["status"] in ("failed", "needs_user"):
            return {"ok": False, "error": first_upper(report["summary"]), "report": report}
    return {"ok": True}


async def post_brain_create(request: Request) -> Response:
    return JSONResponse(await off_loop(create_brain))


async def get_lessons(request: Request) -> Response:
    return JSONResponse(await off_loop(lambda: lessons_payload(store.config().brain)))


def change_lesson(action: str, number: int) -> dict:
    brain = store.config().brain
    root = Path(brain).expanduser() if brain else None
    if root is None or not root.is_dir():
        return {"ok": False, "error": "O brain ainda não existe."}
    path, pending = aprendizados.lessons_path(root), aprendizados.pending_path(root)
    try:
        if action == "confirm":
            done = aprendizados.confirm(path, pending, number)
        elif action == "discard":
            done = aprendizados.remove(pending, number, aprendizados.PENDING_HEADER)
        else:
            done = aprendizados.remove(path, number)
    except (OSError, ValueError) as error:
        return {"ok": False, "error": f"Não consegui salvar no wisp.json: {error}"}
    return {"ok": done is not None, "error": None if done is not None else "Essa regra não existe mais."}


async def post_lesson(request: Request) -> Response:
    action, number = request.path_params["action"], (await body(request)).get("number")
    if action not in LESSON_ACTIONS or not isinstance(number, int) or isinstance(number, bool):
        return bad("ação inválida")
    return JSONResponse(await off_loop(change_lesson, action, number))


async def post_profile(request: Request) -> Response:
    data = await body(request)
    name, user = data.get("name"), data.get("user_name")
    for given in (name, user):
        if given is not None and (not isinstance(given, str) or not given.strip()):
            return bad("name e user_name, quando enviados, não podem ficar vazios")
    # no name: the brain manifest decides persona, user and language
    args = ["setup", "profile"]
    if name is not None:
        args += ["--name", name]
    if user is not None:
        args += ["--user-name", user]
    if isinstance(data.get("avatar"), str) and data["avatar"]:
        args += ["--avatar", data["avatar"]]
    report = await off_loop(lambda: run_report([*args, "--json"], step="profile"))
    if report["summary"] in (wisp_cli.NO_ANSWER, wisp_cli.COULD_NOT_RUN, wisp_cli.TIMED_OUT):
        report = {**report, "summary": PROFILE_FAILED}
    return JSONResponse({**report, "summary": first_upper(report["summary"])})


TELEGRAM_ARGS = {"connect": ["--token-stdin"], "discover": ["--discover"], "disconnect": ["--skip"]}


def telegram_status() -> dict:
    report = doctor_report("telegram", 20)
    check = next((c for c in (report or {}).get("checks", []) if c.get("id") == "telegram"), {})
    return {"configured": isinstance(check.get("data"), dict) and "job" in check["data"]}


def telegram_run(action: str, token: str | None) -> dict:
    stdin = token.strip().encode() if action == "connect" and token else None
    result = run_wisp(["setup", "telegram", *TELEGRAM_ARGS[action], "--json"], stdin=stdin, timeout=150 if action == "discover" else 60)
    report = wisp_cli.report_of(result, "telegram")
    if report["summary"] in (wisp_cli.NO_ANSWER, wisp_cli.COULD_NOT_RUN, wisp_cli.TIMED_OUT):
        return {"ok": False, "message": TELEGRAM_FAILED, "token_stored": False, **telegram_status()}
    return {"ok": report["status"] != "failed", "message": first_upper(report["summary"]),
            "token_stored": action == "connect" and report["status"] == "needs_user", **telegram_status()}


async def get_telegram(request: Request) -> Response:
    return JSONResponse(await off_loop(telegram_status))


async def post_telegram(request: Request) -> Response:
    data = await body(request)
    action = data.get("action")
    if action not in TELEGRAM_ARGS or (action == "connect" and not (isinstance(data.get("token"), str) and data["token"].strip())):
        return bad("ação inválida")
    return JSONResponse(await off_loop(telegram_run, action, data.get("token")))


def launch_login(kind: str) -> dict:
    report = doctor_report("claude" if kind == "claude" else "codex", 40)
    check = next((c for c in (report or {}).get("checks", []) if c.get("id") == kind), None)
    path = (check or {}).get("data", {}).get("path") if check and check.get("ok") else None
    if not path:
        return {"ok": False, "error": f"O {kind.capitalize()} não está instalado."}
    argv = [path, "auth", "login"] if kind == "claude" else [path, "login"]
    flags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0)
    try:
        subprocess.Popen(argv, creationflags=flags, stdin=None, close_fds=True)  # noqa: S603
    except OSError:
        return {"ok": False, "error": "Não consegui abrir o terminal do login."}
    return {"ok": True, "command": " ".join(argv)}


def brain_step_args(data: dict) -> list[str] | str:
    """The CLI flags of the brain step from the request body, or the message of what is wrong with it."""
    args: list[str] = []
    if "clone" in data:
        return CLONE_REFUSED
    path, detect = data.get("path"), data.get("detect")
    if path is not None:
        if not isinstance(path, str) or not is_full_path(path):
            return full_path_hint()
        args.append(f"--path={path.strip()}")
    if detect is not None:
        if not isinstance(detect, bool):
            return "detect precisa ser verdadeiro ou falso"
        if detect and path is None:
            return "falta o caminho para examinar"
        if detect:
            args.append("--detect")
    return args


async def post_setup_step(request: Request) -> Response:
    step = request.path_params["step"]
    if step not in SETUP_STEPS:
        return JSONResponse({"error": "not found"}, status_code=404)
    extra: list[str] = []
    if step == "brain":
        extra = brain_step_args(await body(request))
        if isinstance(extra, str):
            return bad(extra)
    timeout = 1200 if step == "system" else 900 if extra else 180
    return JSONResponse(await off_loop(lambda: run_report(["setup", step, "--json", *extra], step=step, timeout=timeout)))


async def post_login(request: Request) -> Response:
    kind = (await body(request)).get("engine", "claude")
    if kind not in ("claude", "codex"):
        return bad("motor desconhecido")
    return JSONResponse(await off_loop(launch_login, kind))


async def post_setup_finish(request: Request) -> Response:
    await off_loop(store.finish_setup, datetime.now(timezone.utc).isoformat())
    return JSONResponse({"ok": True})


async def post_notices(request: Request) -> Response:
    return JSONResponse(await off_loop(store.set_notices, await body(request)))


async def get_pins(request: Request) -> Response:
    return JSONResponse({"pins": await off_loop(store.pinned_conversations)})


async def put_pins(request: Request) -> Response:
    return JSONResponse({"pins": await off_loop(store.set_pinned_conversations, (await body(request)).get("pins"))})


async def get_routines(request: Request) -> Response:
    return JSONResponse(await off_loop(automations.routines))


async def post_routine_toggle(request: Request) -> Response:
    data = await body(request)
    if not isinstance(data.get("label"), str) or not isinstance(data.get("on"), bool):
        return bad("label e on são obrigatórios")
    return JSONResponse(await off_loop(automations.toggle_routine, data["label"], data["on"]))


async def get_routine_log(request: Request) -> Response:
    label = request.query_params.get("label", "")
    index = int(request.query_params["index"]) if request.query_params.get("index", "").isdigit() else 0
    return JSONResponse(await off_loop(automations.routine_log, label, index))


async def get_hooks(request: Request) -> Response:
    return JSONResponse(await off_loop(automations.hooks))


async def post_hook_toggle(request: Request) -> Response:
    data = await body(request)
    if not isinstance(data.get("id"), str) or not isinstance(data.get("on"), bool):
        return bad("id e on são obrigatórios")
    return JSONResponse(await off_loop(automations.toggle_hook, data["id"], data["on"]))


async def get_commands(request: Request) -> Response:
    return JSONResponse(await off_loop(automations.commands))


async def get_mcp(request: Request) -> Response:
    return JSONResponse(await off_loop(automations.mcp_servers))


async def get_clis(request: Request) -> Response:
    return JSONResponse(await off_loop(automations.clis, request.query_params.get("force") == "1"))


async def get_update_check(request: Request) -> Response:
    return JSONResponse(await off_loop(updates.check, request.query_params.get("current", "")))


async def post_update_install(request: Request) -> Response:
    return JSONResponse(await off_loop(updates.install))


async def post_open(request: Request) -> Response:
    url = (await body(request)).get("url")
    if not isinstance(url, str) or not updates.open_url(url):
        return bad("endereço não permitido")
    return JSONResponse({"ok": True})


routes = [
    Route("/state", get_state, methods=["GET"]),
    Route("/doctor", get_doctor, methods=["GET"]),
    Route("/engine", post_engine, methods=["POST"]),
    Route("/path", post_path, methods=["POST"]),
    Route("/folder", get_folder, methods=["GET"]),
    Route("/meetings/move", post_meetings_move, methods=["POST"]),
    Route("/topic-order", get_topic_order, methods=["GET"]),
    Route("/theme", get_theme, methods=["GET"]),
    Route("/theme", post_theme, methods=["POST"]),
    Route("/avatar-preview", get_avatar_preview, methods=["GET"]),
    Route("/codex/gate", get_codex_gate, methods=["GET"]),
    Route("/hardware", get_hardware, methods=["GET"]),
    Route("/permission", post_permission, methods=["POST"]),
    Route("/learn", get_learn, methods=["GET"]),
    Route("/learn", post_learn, methods=["POST"]),
    Route("/brain/create", post_brain_create, methods=["POST"]),
    Route("/lessons", get_lessons, methods=["GET"]),
    Route("/lessons/{action}", post_lesson, methods=["POST"]),
    Route("/profile", post_profile, methods=["POST"]),
    Route("/telegram", get_telegram, methods=["GET"]),
    Route("/telegram", post_telegram, methods=["POST"]),
    Route("/setup/finish", post_setup_finish, methods=["POST"]),
    Route("/setup/login", post_login, methods=["POST"]),
    Route("/setup/{step}", post_setup_step, methods=["POST"]),
    Route("/notices", post_notices, methods=["POST"]),
    Route("/pins", get_pins, methods=["GET"]),
    Route("/pins", put_pins, methods=["PUT"]),
    Route("/routines", get_routines, methods=["GET"]),
    Route("/routines/toggle", post_routine_toggle, methods=["POST"]),
    Route("/routines/log", get_routine_log, methods=["GET"]),
    Route("/hooks", get_hooks, methods=["GET"]),
    Route("/hooks/toggle", post_hook_toggle, methods=["POST"]),
    Route("/commands", get_commands, methods=["GET"]),
    Route("/mcp", get_mcp, methods=["GET"]),
    Route("/clis", get_clis, methods=["GET"]),
    Route("/updates/check", get_update_check, methods=["GET"]),
    Route("/updates/install", post_update_install, methods=["POST"]),
    Route("/open", post_open, methods=["POST"]),
]
