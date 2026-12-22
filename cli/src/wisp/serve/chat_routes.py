"""The routes the Conversa tab needs beyond the conversation CRUD: persona, file cards, readiness and Telegram."""
from __future__ import annotations

import asyncio
import base64
import mimetypes
import os
from pathlib import Path

from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.routing import Route

from wisp.serve import protocol, readiness, telegram
from wisp.serve.features.settings import store as settings_store
from wisp.serve.store import claude_history, is_image, locate_claude_session, weave_system, wisp_history

AVATAR_LIMIT = 4 * 1024 * 1024
READINESS_WAIT = 12.0


def profile_text() -> str | None:
    try:
        return settings_store.profile_path().read_text("utf-8")
    except OSError:
        return None


def persona_payload() -> dict:
    persona = (settings_store.read_profile() or {}).get("persona")
    persona = persona if isinstance(persona, dict) else {}
    name, user, avatar = persona.get("name"), persona.get("user"), persona.get("avatar")
    return {"name": name if isinstance(name, str) and name.strip() else "Wisp",
            "user": user if isinstance(user, str) else "", "avatar": avatar_data_url(avatar)}


def avatar_data_url(path: object) -> str | None:
    if not isinstance(path, str) or not path.strip():
        return None
    file = Path(os.path.expanduser(path.strip()))
    kind = mimetypes.guess_type(file.name)[0] or ""
    try:
        if not kind.startswith("image/") or not file.is_file() or file.stat().st_size > AVATAR_LIMIT:
            return None
        return f"data:{kind};base64,{base64.b64encode(file.read_bytes()).decode('ascii')}"
    except OSError:
        return None


def checked_file(path: str, reply: bool) -> tuple[Path, int] | None:
    """The file and its size when it exists and passes the bot's rules (no keys, no protected folders); `reply` is kept for callers."""
    if not path or not os.path.isabs(path):
        return None
    from wisp_bot.bot import arquivos_validos
    try:
        real, size = arquivos_validos([path])[0]
    except (ValueError, OSError, IndexError):
        return None
    return real, size


def info_of(path: str, reply: bool) -> dict:
    found = checked_file(path, reply)
    name = os.path.basename(path.rstrip("/\\")) or path
    if found is None:
        return {"exists": False, "name": name, "size": None, "image": is_image(name)}
    return {"exists": True, "name": found[0].name, "size": found[1], "image": is_image(found[0].name)}


def history_of(host, record: dict) -> list[dict]:
    """The messages of the conversation without the app's own notes (what `after` of a note counts)."""
    messages = None
    if record.get("sessionId"):
        path = locate_claude_session(record["sessionId"], record.get("cwd"))
        messages = claude_history(path, host.status_prefix()) if path else None
    if not messages:
        messages = wisp_history(host.transcripts.messages(transcript_key(host, record)))
    return messages


def transcript_key(host, record: dict) -> str:
    key = str(record["id"]).lower()
    if not (host.transcripts.folder / f"{key}.jsonl").exists():
        key = host.transcripts.find(record.get("sessionId")) or key
    return key


def history_with_notes(host, record: dict) -> list[dict]:
    return weave_system(history_of(host, record), host.transcripts.entries(transcript_key(host, record)))


def build(host) -> list[Route]:
    async def json_body(request: Request) -> dict:
        try:
            body = await request.json()
        except ValueError:
            return {}
        return body if isinstance(body, dict) else {}

    def bad(message: str, status: int = 400) -> Response:
        return JSONResponse({"error": message}, status_code=status)

    async def persona(request: Request) -> Response:
        return JSONResponse(await asyncio.to_thread(persona_payload))

    async def file_info(request: Request) -> Response:
        reply = request.query_params.get("scope") == "reply"
        return JSONResponse(await asyncio.to_thread(info_of, request.query_params.get("path", ""), reply))

    async def file_image(request: Request) -> Response:
        path = request.query_params.get("path", "")
        found = await asyncio.to_thread(checked_file, path, True)
        if found is None or not is_image(found[0].name):
            return bad("not found", 404)
        kind = mimetypes.guess_type(found[0].name)[0] or "application/octet-stream"
        return FileResponse(found[0], media_type=kind, headers={"X-Content-Type-Options": "nosniff",
                                                                "Cache-Control": "private, max-age=3600"})

    async def get_readiness(request: Request) -> Response:
        if request.query_params.get("recheck") == "1":
            host.auth_required = False
            readiness.forget_login_cache()
        text = await asyncio.to_thread(profile_text)
        try:
            return JSONResponse(await asyncio.wait_for(asyncio.to_thread(readiness.check, host, text), READINESS_WAIT))
        except asyncio.TimeoutError:
            return JSONResponse({**readiness.verdict("localChecking"), "engine": await asyncio.to_thread(host.active_engine)})

    def telegram_view(topics: list[dict] | None, status: dict) -> dict:
        records = [r for r in host.store.all() if "closedAt" not in r]
        order = settings_store.read_settings().get("telegramOrder")
        saved = [t for t in order if isinstance(t, int) and not isinstance(t, bool)] if isinstance(order, list) else []
        shown = telegram.ordered(topics, saved) if topics is not None else None
        linked = telegram.link_topics(records, shown) if shown is not None else {}
        return {"enabled": True, "status": status, "topics": None if shown is None else
                [{**t, "conversation_id": linked.get(t["thread"])} for t in shown], "error": None}

    async def get_telegram(request: Request) -> Response:
        bridge = host.telegram
        if not await asyncio.to_thread(lambda: bridge.enabled):
            return JSONResponse({"enabled": False, "status": {"state": "off", "detail": None}, "topics": None,
                                 "error": None})
        fresh = request.query_params.get("fresh") == "1"
        status, topics = await asyncio.gather(bridge.status(), bridge.topics(0.0 if fresh else telegram.TOPICS_MAX_AGE),
                                              return_exceptions=True)
        error = None
        if isinstance(topics, telegram.TelegramFailure):
            topics, error = None, topics.sentence
        elif isinstance(topics, BaseException):
            raise topics
        if isinstance(status, BaseException):
            raise status
        view = telegram_view(topics, status)
        view["error"] = error
        return JSONResponse(view)

    def share_target(conversation_id: str | None) -> tuple[dict, str, str, str] | None:
        record = host.store.get(conversation_id or "")
        if record is None or not record.get("sessionId"):
            return None
        return record, record["sessionId"], record.get("cwd") or str(host.workspace), str(record["id"]).lower()

    async def share(request: Request) -> Response:
        if not host.telegram.enabled:
            return bad("o Telegram não está conectado")
        target = share_target((await json_body(request)).get("conversation_id"))
        if target is None:
            return bad("a conversa ainda não tem sessão para compartilhar")
        record, session_id, cwd, key = target
        try:
            shared = await host.telegram.share(session_id, os.path.expanduser(cwd), record["title"][:40], key)
        except telegram.TelegramFailure as failure:
            return JSONResponse({"error": failure.sentence, "retry": failure.retry}, status_code=502)
        return JSONResponse(shared)

    async def phone(request: Request) -> Response:
        """Continue on the phone: make sure the topic exists, post where we are, then mark the conversation away."""
        body = await json_body(request)
        bridge = host.telegram
        if not bridge.enabled:
            return bad("o Telegram não está conectado")
        target = share_target(body.get("conversation_id"))
        if target is None:
            return bad("a conversa ainda não tem sessão para continuar no celular")
        record, session_id, cwd, key = target
        session = host.session(key)
        if body.get("away") is False:
            session.set_away(False)
            return JSONResponse({"ok": True, "away": False})
        try:
            topics = await bridge.topics(0.0)
            topic = telegram.topic_for(topics, session_id, key)
            if topic is None:
                topic = await bridge.share(session_id, os.path.expanduser(cwd), record["title"][:40], key)
            running = session.busy
            approval = next(iter(session.permissions.values()), None)
            text = telegram.phone_message(
                telegram.last_reply(history_of(host, record), running), running, approval.summary if approval else None)
            await bridge.post(topic["thread"], "", text)
        except telegram.TelegramFailure as failure:
            return JSONResponse({"error": failure.sentence, "retry": failure.retry}, status_code=502)
        session.set_away(True)
        return JSONResponse({"ok": True, "away": True, "thread": topic["thread"]})

    async def close_topic(request: Request) -> Response:
        thread = (await json_body(request)).get("thread")
        if not host.telegram.enabled or isinstance(thread, bool) or not isinstance(thread, int):
            return bad("thread (int) is required")
        try:
            await host.telegram.close(thread)
        except telegram.TelegramFailure as failure:
            return JSONResponse({"error": failure.sentence}, status_code=502)
        return JSONResponse({"ok": True})

    async def put_order(request: Request) -> Response:
        order = (await json_body(request)).get("order")
        if not isinstance(order, list) or not all(isinstance(t, int) and not isinstance(t, bool) for t in order):
            return bad("order must be a list of thread ids")
        await asyncio.to_thread(settings_store.write_settings, {"telegramOrder": order})
        return JSONResponse({"order": order})

    def topic_by_thread(thread: str) -> dict | None:
        cached = host.telegram.cached() or []
        return next((t for t in cached if str(t["thread"]) == thread), None)

    async def topic_transcript(request: Request) -> Response:
        """The topic's session as the bot left it: what the app shows (and re-reads) while it follows a topic."""
        if not host.telegram.enabled:
            return bad("o Telegram não está conectado")
        thread = request.path_params["thread"]
        topic = topic_by_thread(thread)
        if topic is None:
            await host.telegram.topics(0.0)
            topic = topic_by_thread(thread)
        if topic is None:
            return bad("not found", 404)

        def read() -> dict:
            path = locate_claude_session(topic["session_id"], os.path.expanduser(topic["cwd"])) \
                if topic["session_id"] else None
            stamp = path.stat().st_mtime if path else 0
            if request.query_params.get("since") == str(stamp):
                return {"unchanged": True, "stamp": stamp}
            messages = claude_history(path, host.status_prefix()) if path else []
            return {"unchanged": False, "stamp": stamp, "title": topic["name"],
                    "messages": telegram.with_markdown(messages)}

        return JSONResponse(await asyncio.to_thread(read))

    async def adopt_topic(request: Request) -> Response:
        """The first message sent from a topic that has no conversation here: the app gets one that resumes its session."""
        thread = request.path_params["thread"]
        topic = topic_by_thread(thread)
        if topic is None:
            return bad("not found", 404)
        linked = telegram.link_topics([r for r in host.store.all() if "closedAt" not in r], [topic]).get(topic["thread"])
        if linked:
            return JSONResponse({"id": linked})
        record = host.store.create(topic["name"] or None, protocol.DEFAULT_TITLE)
        key = str(record["id"]).lower()

        def adopt(r: dict) -> None:
            r.update(sessionId=topic["session_id"] or None, cwd=os.path.expanduser(topic["cwd"]), titleGenerated=True)
            if not r["sessionId"]:
                r.pop("sessionId")

        host.store.update(key, adopt)
        return JSONResponse({"id": key})

    return [
        Route("/persona", persona, methods=["GET"]),
        Route("/files/info", file_info, methods=["GET"]),
        Route("/files/image", file_image, methods=["GET"]),
        Route("/readiness", get_readiness, methods=["GET"]),
        Route("/telegram", get_telegram, methods=["GET"]),
        Route("/telegram/share", share, methods=["POST"]),
        Route("/telegram/phone", phone, methods=["POST"]),
        Route("/telegram/close", close_topic, methods=["POST"]),
        Route("/telegram/order", put_order, methods=["PUT"]),
        Route("/telegram/topics/{thread}", topic_transcript, methods=["GET"]),
        Route("/telegram/topics/{thread}/adopt", adopt_topic, methods=["POST"]),
    ]
