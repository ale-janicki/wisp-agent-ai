"""The seam between the Agenda and where its events live.

Every calendar service (Google, iCloud over CalDAV, Microsoft 365 over Graph) is one `EventSource`.
A source only talks in its own raw ids. `Hub` is the one that qualifies them, so the HTTP routes and the UI never
know which service an event came from:

    event id     "<kind>|<account>|<calendar>|<event>"      Ref
    calendar id  "<kind>|<account>|<calendar>"              CalRef

What a new source has to provide (see `EventSource`):
  * auth state per account, and connect / cancel / sign_out for its own login flow;
  * `calendars()` with a colour and `writable` for each calendar of each account;
  * `list_events` for a calendar and a range (recurrences expanded into instances);
  * create / update / delete that understand the three recurrence scopes (thisOnly, thisAndFuture, all);
  * `respond` for invitations, and the invitee flags in the event shape (attendees, my_status, can_respond);
  * `reminders` / `complete_reminder` if the service has a task list, else the Agenda shows no reminders for it.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Callable, Protocol

SCOPES = ("thisOnly", "thisAndFuture", "all")
SEPARATOR = "|"
SKIPPABLE = ("notFound", "forbidden")


class SourceError(Exception):
    """A failure a source reports with a stable code; `message` is what the user reads."""

    MESSAGES: dict[str, str] = {}

    def __init__(self, code: str, status: int = 0) -> None:
        super().__init__(code)
        self.code, self.status = code, status

    @property
    def message(self) -> str:
        return self.MESSAGES.get(self.code, self.code)


class HubError(SourceError):
    MESSAGES = {
        "badRef": "Não entendi qual é o evento.",
        "noSource": "Esse calendário vem de um serviço que o Wisp não conhece.",
        "readOnly": "Este calendário é somente leitura.",
        "invalidRange": "O fim do evento ficaria antes do início.",
        "badScope": "Escolha só este, este e os próximos, ou todos.",
        "noCalendar": "Não achei esse calendário.",
    }


@dataclass(frozen=True)
class CalRef:
    kind: str
    account: str
    calendar: str

    def encode(self) -> str:
        return SEPARATOR.join((self.kind, self.account, self.calendar))

    @staticmethod
    def parse(text: str) -> "CalRef":
        pieces = text.split(SEPARATOR, 2)
        if len(pieces) != 3 or not all(pieces):
            raise HubError("badRef")
        return CalRef(*pieces)


@dataclass(frozen=True)
class Ref:
    kind: str
    account: str
    calendar: str
    event: str

    def encode(self) -> str:
        return SEPARATOR.join((self.kind, self.account, self.calendar, self.event))

    @property
    def cal(self) -> CalRef:
        return CalRef(self.kind, self.account, self.calendar)

    @staticmethod
    def parse(text: str) -> "Ref":
        pieces = text.split(SEPARATOR, 3)
        if len(pieces) != 4 or not all(pieces):
            raise HubError("badRef")
        return Ref(*pieces)


class EventSource(Protocol):
    kind: str
    label: str

    def status(self) -> dict: ...
    def accounts(self) -> list[dict]: ...
    async def calendars(self) -> list[dict]: ...
    async def list_events(self, account: str, calendar: dict, start: datetime, end: datetime) -> list[dict]: ...
    async def get_event(self, ref: Ref) -> dict: ...
    async def create_event(self, account: str, calendar: str, body: dict) -> dict: ...
    async def update_event(self, ref: Ref, body: dict, scope: str) -> dict: ...
    async def delete_event(self, ref: Ref, scope: str, etag: str | None) -> None: ...
    async def respond(self, ref: Ref, choice: str) -> dict: ...
    async def reminders(self) -> dict: ...
    async def complete_reminder(self, account: str, reminder_id: str) -> None: ...
    def connect(self, publish: Callable[..., None]) -> None: ...
    def cancel(self) -> None: ...
    async def sign_out(self, account: str | None) -> None: ...
    def revoke(self, account: str) -> None:
        """The service refused this account's credentials: list it as `reconnect` until it signs in again or signs out."""


def qualify_calendar(kind: str, raw: dict) -> dict:
    ref = CalRef(kind, raw["account"], raw["id"])
    return {**raw, "id": ref.encode(), "provider": kind, "raw_id": raw["id"]}


def qualify_event(kind: str, raw: dict) -> dict:
    ref = Ref(kind, raw.get("account") or "", raw.get("calendar_id") or "", raw["id"])
    group = raw.get("recurring_event_id")
    out = {**raw, "id": ref.encode(), "provider": kind,
           "calendar_id": CalRef(kind, ref.account, ref.calendar).encode()}
    if group:
        out["recurring_event_id"] = Ref(kind, ref.account, ref.calendar, group).encode()
    return out


class Hub:
    def __init__(self, sources: list[EventSource]) -> None:
        self.sources = {s.kind: s for s in sources}

    def source(self, kind: str) -> EventSource:
        found = self.sources.get(kind)
        if found is None:
            raise HubError("noSource")
        return found

    def status(self) -> dict:
        """One entry per provider (`providers`), one per signed-in account (`accounts`), and the flags the Agenda tab reads
        merged across all of them: connected / connecting when any provider is, storage only when every one can keep its secrets."""
        per = [{"kind": s.kind, "label": s.label, **s.status()} for s in self.sources.values()]
        accounts = [a for s in self.sources.values() for a in s.accounts()]
        withhold = [p for p in per if "storage" in p]
        first_account = next((p.get("email") for p in per if p.get("connected") and p.get("email")), None)
        return {"storage": bool(withhold) and all(p["storage"] for p in withhold),
                "has_client": any(p.get("has_client") for p in per),
                "connected": any(p.get("connected") for p in per),
                "email": first_account,
                "connecting": any(p.get("connecting") for p in per),
                "error": next((p["error"] for p in per if p.get("error")), None),
                "providers": per, "accounts": accounts}

    async def calendars(self) -> list[dict]:
        found: list[dict] = []
        for source in self.sources.values():
            try:
                found += [qualify_calendar(source.kind, c) for c in await source.calendars()]
            except SourceError as error:
                if error.code != "unauthorized":
                    raise
        return found

    async def list_events(self, start: datetime, end: datetime, calendars: list[dict] | None = None) -> list[dict]:
        wanted = calendars if calendars is not None else await self.calendars()

        async def one(cal: dict) -> list[dict]:
            source = self.source(cal["provider"])
            raw = {**cal, "id": cal["raw_id"]}
            return [qualify_event(source.kind, e) for e in await source.list_events(cal["account"], raw, start, end)]

        results = await asyncio.gather(*(one(c) for c in wanted), return_exceptions=True)
        items: list[dict] = []
        for cal, result in zip(wanted, results):
            if isinstance(result, SourceError) and result.code == "unauthorized":
                self.source(cal["provider"]).revoke(cal["account"])  # the source shows it as "reconnect"; the others keep showing
                continue
            if isinstance(result, SourceError) and result.code in SKIPPABLE:
                continue  # a calendar that vanished or lost its access must not hide the others
            if isinstance(result, BaseException):
                raise result
            items += result
        return items

    async def get_event(self, ref: Ref) -> dict:
        return qualify_event(ref.kind, await self.source(ref.kind).get_event(ref))

    async def create_event(self, calendar: CalRef, body: dict) -> dict:
        source = self.source(calendar.kind)
        return qualify_event(calendar.kind, await source.create_event(calendar.account, calendar.calendar, body))

    async def update_event(self, ref: Ref, body: dict, scope: str) -> dict:
        if scope not in SCOPES:
            raise HubError("badScope")
        body = dict(body)
        if isinstance(body.get("calendar_id"), str):
            target = CalRef.parse(body["calendar_id"])
            if target.kind != ref.kind or target.account != ref.account:
                raise HubError("noCalendar")
            body["calendar_id"] = target.calendar
        return qualify_event(ref.kind, await self.source(ref.kind).update_event(ref, body, scope))

    async def delete_event(self, ref: Ref, scope: str, etag: str | None = None) -> None:
        if scope not in SCOPES:
            raise HubError("badScope")
        await self.source(ref.kind).delete_event(ref, scope, etag)

    async def respond(self, ref: Ref, choice: str) -> dict:
        return qualify_event(ref.kind, await self.source(ref.kind).respond(ref, choice))

    async def reminders(self) -> dict:
        """Every provider's due reminders. A provider with no account says nothing; one that fails does not hide the others."""
        items: list[dict] = []
        states: list[str] = []
        failure: SourceError | None = None
        for source in self.sources.values():
            if not source.accounts():
                continue
            try:
                got = await source.reminders()
            except SourceError as error:
                if error.code != "unauthorized":
                    failure = failure or error
                continue
            states.append(got.get("access", "granted"))
            items += [{**r, "id": SEPARATOR.join((source.kind, r["account"], r["id"]))} for r in got.get("items", [])]
        if failure is not None and "granted" not in states:
            raise failure
        access = "granted" if "granted" in states or not states else ("denied" if "denied" in states else states[0])
        return {"access": access, "items": items}

    async def complete_reminder(self, reminder_id: str) -> None:
        pieces = reminder_id.split(SEPARATOR, 2)
        if len(pieces) != 3:
            raise HubError("badRef")
        await self.source(pieces[0]).complete_reminder(pieces[1], pieces[2])


def pick(items: list[dict], key: str, value: Any) -> dict | None:
    return next((i for i in items if i.get(key) == value), None)
