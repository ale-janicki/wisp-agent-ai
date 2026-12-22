from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, Callable

import httpx
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from . import caldav, google, msgraph, quick
from .dpapi import SecretFile, default_protector
from .google_source import GoogleSource, login_message  # noqa: F401  (login_message is part of this module's surface)
from .icloud_source import ICloudSource
from .microsoft_source import MicrosoftSource
from .prefs import Prefs
from .providers import SCOPES, CalRef, Hub, HubError, Ref, SourceError

FEATURE = "agenda"
HTTP_STATUS = {"notConnected": 409, "unauthorized": 401, "forbidden": 403, "notFound": 404, "notInvitee": 409,
               "tooManyAttendees": 409, "changed": 409, "rateLimited": 429, "network": 502, "malformed": 502,
               "http": 502, "needsReconnect": 409, "badRef": 400, "noSource": 400, "readOnly": 403, "notOrganizer": 403, "invalidRange": 400,
               "badScope": 400, "noCalendar": 404, "cannotMove": 409, "unsupportedRule": 400}


@dataclass
class Services:
    hub: Hub
    google: GoogleSource
    prefs: Prefs
    microsoft: MicrosoftSource | None = None
    icloud: ICloudSource | None = None

    def provider(self, kind: Any) -> GoogleSource | MicrosoftSource | ICloudSource | None:
        return {"google": self.google, "microsoft": self.microsoft, "icloud": self.icloud}.get(kind if isinstance(kind, str) else "google")


_service: Services | None = None


def service() -> Services:
    global _service
    if _service is None:
        protector = default_protector()
        http = httpx.AsyncClient(timeout=20.0)
        source = GoogleSource(http, SecretFile("google-client.bin", protector), protector)
        microsoft = MicrosoftSource(http, SecretFile("microsoft-client.bin", protector), protector)
        icloud = ICloudSource(http, protector)
        _service = Services(Hub([source, icloud, microsoft]), source, Prefs(), microsoft, icloud)
    return _service


def _error(error: SourceError) -> Response:
    return JSONResponse({"error": error.message, "code": error.code}, status_code=HTTP_STATUS.get(error.code, 502))


def _bad(message: str, status: int = 400) -> Response:
    return JSONResponse({"error": message}, status_code=status)


async def _json(request: Request) -> dict:
    try:
        body = await request.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


def _publisher(request: Request) -> Callable[..., None]:
    host = request.app.state.host
    return lambda type_, **fields: host.publish_feature(FEATURE, type_, **fields)


def _guarded(call):
    async def handler(request: Request) -> Response:
        try:
            return await call(request)
        except SourceError as error:
            return _error(error)
        except httpx.HTTPError:
            return _error(google.GoogleError("network"))

    return handler


async def get_status(request: Request) -> Response:
    return JSONResponse(service().hub.status())


async def put_client(request: Request) -> Response:
    svc = service()
    if not svc.google.storage_available:
        return _bad("Guardar o login do Google só funciona no Windows.", 501)
    text = (await _json(request)).get("credentials")
    try:
        client = google.GoogleClient.parse(text if isinstance(text, str) else "")
    except google.ClientParseError as error:
        return _bad(google.CLIENT_MESSAGES[error.reason])
    svc.google.save_client(client)
    return JSONResponse(svc.hub.status())


async def delete_client(request: Request) -> Response:
    svc = service()
    await svc.google.sign_out(None)
    svc.google.client_file.delete()
    return JSONResponse(svc.hub.status())


async def put_microsoft_client(request: Request) -> Response:
    svc = service()
    if svc.microsoft is None or not svc.microsoft.storage_available:
        return _bad("Guardar o login do Microsoft só funciona no Windows.", 501)
    text = (await _json(request)).get("client_id")
    try:
        client = msgraph.MicrosoftClient.parse(text if isinstance(text, str) else "")
    except msgraph.ClientParseError as error:
        return _bad(msgraph.CLIENT_MESSAGES[error.reason])
    svc.microsoft.save_client(client)
    return JSONResponse(svc.hub.status())


async def delete_microsoft_client(request: Request) -> Response:
    svc = service()
    if svc.microsoft is not None:
        await svc.microsoft.sign_out(None)
        svc.microsoft.client_file.delete()
    return JSONResponse(svc.hub.status())


async def post_icloud_signin(request: Request) -> Response:
    svc = service()
    if svc.icloud is None:
        return _bad("O iCloud não está disponível.", 404)
    body = await _json(request)
    apple_id, password = body.get("apple_id"), body.get("password")
    if not isinstance(apple_id, str) or not isinstance(password, str) or not apple_id.strip() or not password.strip():
        return _bad("Informe o Apple ID e a senha de app.")
    await svc.icloud.sign_in(apple_id, password)
    return JSONResponse(svc.hub.status())


async def post_connect(request: Request) -> Response:
    svc = service()
    kind = (await _json(request)).get("provider")
    if kind in (None, "google"):
        if svc.google.client() is None:
            return _bad("Cole o credentials.json do Google antes de conectar.", 409)
        svc.google.connect(_publisher(request))
    elif kind == "microsoft" and svc.microsoft is not None:
        if svc.microsoft.client() is None:
            return _bad("Cole o ID do aplicativo do Azure antes de conectar o Microsoft.", 409)
        svc.microsoft.connect(_publisher(request))
    else:
        return _bad("Esse serviço não entra por login no navegador.", 400)
    return JSONResponse(svc.hub.status(), status_code=202)


async def post_cancel(request: Request) -> Response:
    svc = service()
    source = svc.provider((await _json(request)).get("provider"))
    if source is not None:
        source.cancel()
    return JSONResponse({"ok": True})


async def post_signout(request: Request) -> Response:
    body = await _json(request)
    account = body.get("account")
    svc = service()
    source = svc.provider(body.get("provider"))
    if source is None:
        return _bad("Serviço desconhecido.", 400)
    await source.sign_out(account if isinstance(account, str) and account else None)
    return JSONResponse(svc.hub.status())


def _moment(value: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")) if value else None
    except ValueError:
        return None


async def _visible(svc: Services) -> list[dict]:
    hidden = svc.prefs.hidden()
    return [c for c in await svc.hub.calendars() if c["id"] not in hidden]


async def list_calendars(request: Request) -> Response:
    svc = service()
    hidden = svc.prefs.hidden()
    items = [{k: v for k, v in c.items() if k != "raw_id"} | {"visible": c["id"] not in hidden} for c in await svc.hub.calendars()]
    return JSONResponse({"items": items, "accounts": svc.hub.status()["accounts"]})


async def list_events(request: Request) -> Response:
    start, end = _moment(request.query_params.get("start")), _moment(request.query_params.get("end"))
    if start is None or end is None or end <= start:
        return _bad("start e end (ISO 8601) são obrigatórios")
    svc = service()
    return JSONResponse({"items": await svc.hub.list_events(start, end, await _visible(svc))})


async def get_event(request: Request) -> Response:
    return JSONResponse(await service().hub.get_event(Ref.parse(request.path_params["id"])))


def _scope(value: Any) -> str:
    return value if value in SCOPES else "thisOnly"


def _check_range(body: dict) -> None:
    if "start" in body and "end" in body:
        start, end = str(body["start"]), str(body["end"])
        if body.get("all_day") is True:
            try:
                if date.fromisoformat(end[:10]) < date.fromisoformat(start[:10]):
                    raise HubError("invalidRange")
            except ValueError:
                raise HubError("invalidRange") from None
        else:
            a, b = _moment(start), _moment(end)
            if a is None or b is None or (a.tzinfo is None) != (b.tzinfo is None) or b < a:
                raise HubError("invalidRange")


async def _default_calendar(svc: Services) -> CalRef:
    visible = [c for c in await _visible(svc) if c["writable"]]
    if not visible:
        raise HubError("noCalendar")
    pick = next((c for c in visible if c.get("primary")), visible[0])
    return CalRef.parse(pick["id"])


async def create_event(request: Request) -> Response:
    body = await _json(request)
    if not isinstance(body.get("start"), str) or not isinstance(body.get("end"), str):
        return _bad("título, início e fim são obrigatórios")
    _check_range(body)
    svc = service()
    calendar = CalRef.parse(body["calendar_id"]) if isinstance(body.get("calendar_id"), str) else await _default_calendar(svc)
    return JSONResponse(await svc.hub.create_event(calendar, body), status_code=201)


async def patch_event(request: Request) -> Response:
    body = await _json(request)
    _check_range(body)
    ref = Ref.parse(request.path_params["id"])
    return JSONResponse(await service().hub.update_event(ref, {k: v for k, v in body.items() if k != "scope"}, _scope(body.get("scope"))))


async def delete_event(request: Request) -> Response:
    await service().hub.delete_event(Ref.parse(request.path_params["id"]), _scope(request.query_params.get("scope")))
    return JSONResponse({"ok": True})


async def rsvp(request: Request) -> Response:
    choice = (await _json(request)).get("choice")
    if choice not in google.RSVP_CHOICES:
        return _bad("choice deve ser accepted, tentative ou declined")
    return JSONResponse(await service().hub.respond(Ref.parse(request.path_params["id"]), choice))


async def get_prefs(request: Request) -> Response:
    return JSONResponse(service().prefs.read())


async def put_prefs(request: Request) -> Response:
    return JSONResponse(service().prefs.update(await _json(request)))


async def get_reminders(request: Request) -> Response:
    return JSONResponse(await service().hub.reminders())


async def complete_reminder(request: Request) -> Response:
    reminder = (await _json(request)).get("id")
    if not isinstance(reminder, str):
        return _bad("id é obrigatório")
    await service().hub.complete_reminder(reminder)
    return JSONResponse({"ok": True})


async def parse_quick(request: Request) -> Response:
    body = await _json(request)
    text = body.get("text")
    if not isinstance(text, str):
        return _bad("text é obrigatório")
    names = body.get("calendar_names")
    parsed = quick.parse(text, _moment(body.get("now")) or datetime.now().astimezone(),
                         calendar_names=[n for n in names if isinstance(n, str)] if isinstance(names, list) else None)
    if parsed is None:
        return JSONResponse({"event": None})
    iso = (lambda d: d.date().isoformat()) if parsed.all_day else (lambda d: d.isoformat(timespec="seconds"))
    return JSONResponse({"event": {"title": parsed.title, "start": iso(parsed.start), "end": iso(parsed.end),
                                   "all_day": parsed.all_day, "location": parsed.location,
                                   "calendar_name": parsed.calendar_name, "has_date": parsed.has_date,
                                   "has_time": parsed.has_time}})


routes = [
    Route("/status", get_status, methods=["GET"]),
    Route("/client", put_client, methods=["PUT"]),
    Route("/client", delete_client, methods=["DELETE"]),
    Route("/connect", post_connect, methods=["POST"]),
    Route("/cancel", post_cancel, methods=["POST"]),
    Route("/signout", _guarded(post_signout), methods=["POST"]),
    Route("/microsoft/client", put_microsoft_client, methods=["PUT"]),
    Route("/microsoft/client", delete_microsoft_client, methods=["DELETE"]),
    Route("/icloud/connect", _guarded(post_icloud_signin), methods=["POST"]),
    Route("/calendars", _guarded(list_calendars), methods=["GET"]),
    Route("/events", _guarded(list_events), methods=["GET"]),
    Route("/events", _guarded(create_event), methods=["POST"]),
    Route("/events/{id:path}/rsvp", _guarded(rsvp), methods=["POST"]),
    Route("/events/{id:path}", _guarded(get_event), methods=["GET"]),
    Route("/events/{id:path}", _guarded(patch_event), methods=["PATCH"]),
    Route("/events/{id:path}", _guarded(delete_event), methods=["DELETE"]),
    Route("/prefs", get_prefs, methods=["GET"]),
    Route("/prefs", put_prefs, methods=["PUT"]),
    Route("/reminders", _guarded(get_reminders), methods=["GET"]),
    Route("/reminders/complete", _guarded(complete_reminder), methods=["POST"]),
    Route("/parse", parse_quick, methods=["POST"]),
]
