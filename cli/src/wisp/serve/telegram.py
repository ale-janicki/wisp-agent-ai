"""The app's side of the Telegram integration: it only talks to the `wisp topic` CLI the bot already serves.

Nothing here polls Telegram or starts the bot. A profile without the `telegram` block (written when Telegram is
connected in Ajustes) keeps every piece of it off, so a second poller can never be born from the app."""
from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import shlex
import subprocess
import sys
import time
from typing import Any
from urllib.parse import unquote, urlparse
from urllib.request import url2pathname

from wisp.compat import kill_process_tree, new_session_kwargs
from wisp.serve.features.settings import store as settings_store

READ_TIMEOUT = 25.0
ACTION_TIMEOUT = 35.0
CLOSE_TIMEOUT = 300.0
TOPICS_MAX_AGE = 30.0
REPLY_LIMIT = 800
OPENING = "📱 Continuando aqui."
STILL_ANSWERING = "Ainda estou respondendo; mando aqui quando terminar."
BOT_DOWN = "o bot do Telegram não está rodando"
MAX_FILES = 10
VALUE_FLAGS = ("--thread", "--legenda")
_FILE_LINK = re.compile(r"file://[^\s)>\"'\]]+")
_GIT_BASH_DRIVE = re.compile(r"^/([A-Za-z])/")


class TurnLease:
    """The per-session lock the bot also takes for each turn: two engines never answer in one session at once."""

    def __init__(self, session_id: str):
        from wisp_bot.session_lock import SessionLock
        self.lock = SessionLock(session_id)

    async def try_acquire(self) -> bool:
        return await asyncio.to_thread(self.lock.try_acquire)

    async def acquire(self) -> None:
        pending = asyncio.ensure_future(asyncio.to_thread(self.lock.acquire))
        try:
            await asyncio.shield(pending)
        except asyncio.CancelledError:
            pending.add_done_callback(lambda f: self.lock.release() if not f.cancelled() and f.exception() is None
                                      else None)
            raise

    def release(self) -> None:
        self.lock.release()


class TelegramFailure(Exception):
    def __init__(self, sentence: str, retry: bool = True):
        super().__init__(sentence)
        self.sentence = sentence
        self.retry = retry


def telegram_block(blocks: dict | None = None) -> dict | None:
    found = (settings_store.blocks() if blocks is None else blocks).get("telegram")
    return found if isinstance(found, dict) else None


def is_enabled(block: dict | None) -> bool:
    return bool(block) and all(isinstance(block.get(k), str) and block[k].strip() for k in ("status", "list", "close"))


def run_topic(args: list[str], stdin: bytes | None = None, timeout: float = READ_TIMEOUT) -> tuple[int | None, bytes, str]:
    """(exit code, stdout, stderr); the code is None when the command timed out and its whole group was killed."""
    try:
        proc = subprocess.Popen([sys.executable, "-m", "wisp", "topic", *args],
                                stdin=subprocess.PIPE if stdin is not None else subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, **new_session_kwargs())
    except OSError as error:
        return 127, b"", str(error)
    try:
        out, err = proc.communicate(stdin, timeout=timeout)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
            kill_process_tree(proc.pid)
        with contextlib.suppress(subprocess.TimeoutExpired, OSError):
            proc.communicate(timeout=2)
        return None, b"", ""
    return proc.returncode, out or b"", (err or b"").decode("utf-8", "replace").strip()


def _sentence(code: int | None, err: str) -> str:
    last = next((line.strip() for line in reversed(err.splitlines()) if line.strip()), "")
    return last or f"o comando terminou com código {code}"


def parse_topics(data: bytes) -> list[dict]:
    raw = json.loads(data.decode("utf-8", "replace"))
    if not isinstance(raw, list):
        raise ValueError("not a list")
    out = []
    for item in raw:
        if not isinstance(item, dict) or isinstance(item.get("thread"), bool) or not isinstance(item.get("thread"), int) \
                or not isinstance(item.get("name"), str) or not isinstance(item.get("session_id"), str):
            raise ValueError("bad topic")
        conversation = item.get("conversation")
        used = item.get("last_used")
        out.append({"thread": item["thread"], "name": item["name"], "session_id": item["session_id"],
                    "cwd": item["cwd"] if isinstance(item.get("cwd"), str) else "~",
                    "turns": item["turns"] if isinstance(item.get("turns"), int) else 0,
                    "last_used": used if isinstance(used, (int, float)) and not isinstance(used, bool) else None,
                    "host": item["host"] if isinstance(item.get("host"), str) else None,
                    "fixed": item.get("fixed") is True,
                    "conversation": conversation.lower() if isinstance(conversation, str) and conversation else None})
    return out


def matches(topic: dict, session_id: str | None, conversation: str | None) -> bool:
    if conversation and topic.get("conversation") and topic["conversation"] == conversation.lower():
        return True
    return bool(session_id) and topic.get("session_id") == session_id


def topic_for(topics: list[dict] | None, session_id: str | None, conversation: str | None = None) -> dict | None:
    if topics is None:
        return None
    if conversation:
        hit = next((t for t in topics if matches(t, None, conversation)), None)
        if hit:
            return hit
    found = [t for t in topics if matches(t, session_id, None)]
    return max(found, key=lambda t: t.get("last_used") or 0, default=None)


def pin_key(thread: int) -> str:
    return f"tg:{thread}"


def pinned_block(topics: list[dict]) -> list[dict]:
    return sorted((t for t in topics if t["fixed"]), key=lambda t: t["thread"]) + [t for t in topics if not t["fixed"]]


def ordered(topics: list[dict], saved: list[int]) -> list[dict]:
    if not saved:
        return pinned_block(topics)
    by_thread = {}
    for t in topics:
        by_thread.setdefault(t["thread"], t)
    seen: set[int] = set()
    kept = []
    for thread in saved:
        if thread not in seen:
            seen.add(thread)
            if thread in by_thread:
                kept.append(by_thread[thread])
    fresh = sorted((t for t in topics if t["thread"] not in seen), key=lambda t: t.get("last_used") or 0, reverse=True)
    return fresh + kept


def link_topics(records: list[dict], topics: list[dict]) -> dict[int, str]:
    """thread -> id of the open Wisp conversation that belongs to the topic (by conversation id, then by session)."""
    linked: dict[int, str] = {}
    for topic in topics:
        by_conversation = [r for r in records if matches(topic, None, str(r["id"]))]
        by_session = [r for r in records if matches(topic, r.get("sessionId"), None)]
        pool = by_conversation or by_session
        if pool:
            linked[topic["thread"]] = str(max(pool, key=lambda r: str(r.get("updatedAt", "")))["id"]).lower()
    return linked


def _trim(text: str, limit: int = REPLY_LIMIT) -> str:
    if len(text) <= limit:
        return text
    cut = text[:limit]
    space = max(cut.rfind(" "), cut.rfind("\n"))
    if space > limit // 2:
        cut = cut[:space]
    cut = cut.strip() + "…"
    return cut + "\n```" if cut.count("```") % 2 else cut


def phone_message(last_reply: str | None, running: bool, approval: str | None) -> str:
    parts = [OPENING]
    if last_reply and last_reply.strip():
        parts.append("Minha última resposta:\n\n" + _trim(last_reply.strip()))
    if approval:
        parts.append(f"⏸ Estou esperando tua aprovação: o Claude quer {approval}. Isso só dá para responder no PC.")
    elif running:
        parts.append(STILL_ANSWERING)
    return "\n\n".join(parts)


def last_reply(messages: list[dict], running: bool) -> str | None:
    end = len(messages)
    if running:
        user = next((i for i in range(len(messages) - 1, -1, -1) if messages[i]["role"] == "user"), None)
        if user is not None:
            end = user
    for message in reversed(messages[:end]):
        if message["role"] == "assistant":
            text = "\n".join(b["text"] for b in message["blocks"] if b["type"] == "text").strip()
            return text or None
    return None


_MARKDOWN_CODE = re.compile(r"```[\s\S]*?```|`[^`\n]+`")
_REPLACEMENTS = [
    (re.compile(r"<br\s*/?>", re.I | re.S), "\n"),
    (re.compile(r'<a\s+href\s*=\s*"([^"]*)"\s*>(.*?)</a>', re.I | re.S), r"[\2](\1)"),
    (re.compile(r"<pre(?:\s[^>]*)?>\s*(?:<code(?:\s[^>]*)?>)?(.*?)(?:</code>)?\s*</pre>", re.I | re.S), "```\n\\1\n```"),
    (re.compile(r"<code(?:\s[^>]*)?>(.*?)</code>", re.I | re.S), r"`\1`"),
    (re.compile(r"<(?:b|strong)>(.*?)</(?:b|strong)>", re.I | re.S), r"**\1**"),
    (re.compile(r"<(?:i|em)>(.*?)</(?:i|em)>", re.I | re.S), r"*\1*"),
    (re.compile(r"<(?:s|strike|del)>(.*?)</(?:s|strike|del)>", re.I | re.S), r"~~\1~~"),
    (re.compile(r"</?(?:u|ins|tg-spoiler|span)(?:\s[^>]*)?>", re.I | re.S), ""),
]
_BLOCKQUOTE = re.compile(r"<blockquote(?:\s[^>]*)?>(.*?)</blockquote>", re.I | re.S)
_ENTITIES = (("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&#39;", "'"), ("&#x27;", "'"), ("&amp;", "&"))


def _convert(html: str) -> str:
    text = _BLOCKQUOTE.sub(lambda m: "\n".join("> " + line for line in m.group(1).strip().split("\n")), html)
    for pattern, template in _REPLACEMENTS:
        text = pattern.sub(template, text)
    for entity, character in _ENTITIES:
        text = text.replace(entity, character)
    return text


def html_to_markdown(html: str) -> str:
    """Telegram's HTML subset as Markdown, leaving what already is Markdown code alone."""
    if "<" not in html and "&" not in html:
        return html
    out, cursor = "", 0
    for match in _MARKDOWN_CODE.finditer(html):
        out += _convert(html[cursor:match.start()]) + match.group(0)
        cursor = match.end()
    return out + _convert(html[cursor:])


def with_markdown(messages: list[dict]) -> list[dict]:
    return [{**m, "blocks": [{**b, "text": html_to_markdown(b["text"])} if b["type"] == "text" else b
                             for b in m["blocks"]]} for m in messages]


class Telegram:
    def __init__(self) -> None:
        self._topics: list[dict] | None = None
        self._read_at = 0.0
        self._lock = asyncio.Lock()

    @property
    def enabled(self) -> bool:
        return is_enabled(telegram_block())

    @property
    def can_share(self) -> bool:
        return self.enabled

    def cached(self) -> list[dict] | None:
        return self._topics

    async def status(self) -> dict:
        if not self.enabled:
            return {"state": "off", "detail": None}
        code, out, err = await asyncio.to_thread(run_topic, ["status", "--json"])
        if code is None:
            return {"state": "down", "detail": "o bot do Telegram não respondeu a tempo"}
        if code != 0:
            return {"state": "down", "detail": _sentence(code, err)}
        try:
            up = json.loads(out.decode("utf-8", "replace")).get("up") is True
        except (ValueError, AttributeError):
            return {"state": "down", "detail": "wisp topic status não tem saída JSON"}
        return {"state": "up" if up else "down", "detail": None if up else BOT_DOWN}

    async def topics(self, max_age: float = 0.0) -> list[dict]:
        """The topics the bot knows; the last good read is kept when a later one fails."""
        async with self._lock:
            if self._topics is not None and time.monotonic() - self._read_at < max_age:
                return self._topics
            code, out, err = await asyncio.to_thread(run_topic, ["listar", "--json"])
            try:
                if code != 0:
                    raise ValueError(_sentence(code, err) if code is not None else "não respondeu a tempo")
                self._topics, self._read_at = parse_topics(out), time.monotonic()
            except ValueError as error:
                if self._topics is None:
                    raise TelegramFailure(f"Não consegui ler os tópicos: {error}") from None
            return self._topics

    async def share(self, session_id: str, cwd: str, name: str, conversation: str) -> dict:
        args = ["compartilhar", f"--session={session_id}", f"--cwd={cwd}", f"--nome={name}",
                f"--conversation={conversation}", "--json"]
        code, out, err = await asyncio.to_thread(run_topic, args, None, ACTION_TIMEOUT)
        if code is None:
            raise TelegramFailure("o tópico demorou demais e pode já existir; confira no Telegram antes de tentar de novo",
                                  retry=False)
        if code != 0:
            raise TelegramFailure(f"Não consegui compartilhar no Telegram: {_sentence(code, err)}")
        try:
            shared = json.loads(out.decode("utf-8", "replace"))
            return {"thread": int(shared["thread"]), "name": str(shared["name"]), "session_id": str(shared["session_id"])}
        except (ValueError, KeyError, TypeError):
            raise TelegramFailure("o tópico não voltou em JSON; confira no Telegram antes de tentar de novo",
                                  retry=False) from None

    async def post(self, thread: int, user: str, reply: str, files: list[str] | None = None,
                   conversation: str | None = None, turn_at: str | None = None) -> None:
        body: dict[str, Any] = {"thread": thread, "user": user, "reply": reply}
        if files:
            body["arquivos"] = files
        if conversation:
            body["conversation"] = conversation
        if turn_at:
            body["turn_at"] = turn_at
        payload = json.dumps(body, ensure_ascii=False, sort_keys=True).encode("utf-8")
        code, _, err = await asyncio.to_thread(run_topic, ["postar", "--json"], payload, ACTION_TIMEOUT)
        if code is None:
            raise TelegramFailure("o espelho no Telegram demorou demais e pode já ter chegado", retry=False)
        if code != 0:
            raise TelegramFailure(f"Não consegui espelhar no Telegram: {_sentence(code, err)}")

    async def close(self, thread: int) -> None:
        code, _, err = await asyncio.to_thread(run_topic, ["encerrar", "--sem-pull", str(thread)], None, CLOSE_TIMEOUT)
        if code != 0:
            raise TelegramFailure(f"Não consegui encerrar o tópico: {_sentence(code, err) if code is not None else 'demorou demais'}")
        self._read_at = 0.0


def _native(path: str) -> str:
    drive = _GIT_BASH_DRIVE.match(path)
    if drive and sys.platform == "win32":
        return f"{drive.group(1).upper()}:/{path[3:]}"
    if path.startswith(("~/", "$HOME/", "${HOME}/")):
        return os.path.join(os.path.expanduser("~"), path.split("/", 1)[1])
    return path


def _is_wisp(word: str) -> bool:
    return word in ("$WISP_BIN", "${WISP_BIN}", "wisp") or word.replace("\\", "/").endswith(("/wisp", "/wisp.exe"))


def enviar_files(tool: str, tool_input: Any) -> list[str]:
    """Files the agent itself sent with `wisp topic enviar`, so the mirror does not post them twice."""
    command = tool_input.get("command") if isinstance(tool_input, dict) else None
    if tool not in ("Bash", "PowerShell") or not isinstance(command, str) or "enviar" not in command:
        return []
    out: list[str] = []
    for segment in re.split(r"&&|\|\||;|\|", command):
        try:
            words = shlex.split(segment, posix=True)
        except ValueError:
            continue
        while words and re.match(r"^\w+=", words[0]):
            words.pop(0)
        if len(words) < 3 or not _is_wisp(words[0]) or words[1:3] != ["topic", "enviar"]:
            continue
        index = 3
        while index < len(words):
            word = words[index]
            index += 1
            if word.startswith("-"):
                index += 1 if word in VALUE_FLAGS else 0
                continue
            path = _native(word)
            if os.path.isabs(path) and os.path.isfile(path) and path not in out:
                out.append(path)
    return out


def reply_files(text: str) -> list[str]:
    """The files a reply links with file:/// that the bot would also let out (never keys, tokens or folders)."""
    from wisp_bot.bot import arquivos_validos
    out: list[str] = []
    for token in _FILE_LINK.findall(text):
        path = url2pathname(unquote(urlparse(token).path))
        try:
            real = str(arquivos_validos([path])[0][0])
        except (ValueError, OSError, RuntimeError):
            continue
        if real not in out:
            out.append(real)
        if len(out) == MAX_FILES:
            break
    return out


def unsent(candidates: list[str], already: set[str]) -> list[str]:
    def key(path: str) -> str:
        return os.path.normcase(os.path.realpath(path))

    seen = {key(p) for p in already}
    out: list[str] = []
    for path in candidates:
        if key(path) not in seen:
            seen.add(key(path))
            out.append(path)
        if len(out) == MAX_FILES:
            break
    return out
