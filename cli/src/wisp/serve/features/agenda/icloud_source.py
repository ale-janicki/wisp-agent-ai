from __future__ import annotations

import hashlib
import time
from datetime import datetime
from pathlib import Path
from typing import Callable

import httpx

from . import caldav
from .dpapi import Protector, SecretFile, local_dir
from .providers import Ref

CALENDARS_TTL = 60.0
FILE_GLOB = "icloud-account*.bin"


class ICloudSource:
    """iCloud Calendar and Reminders as an EventSource: any number of Apple IDs, signed in with an app-specific password."""

    kind = "icloud"
    label = "iCloud"

    def __init__(self, http: httpx.AsyncClient, protector: Protector | None, directory: Path | None = None,
                 clock: Callable[[], float] = time.time, base: str = caldav.BASE_URL) -> None:
        self.http, self.protector, self.clock, self.base = http, protector, clock, base
        self.directory = directory or local_dir()
        self.error: str | None = None
        self._calendars: list[dict] | None = None
        self._calendars_at = 0.0
        self._partial: set[str] = set()

    # accounts ------------------------------------------------------------------------------------------------------------

    @property
    def storage_available(self) -> bool:
        return self.protector is not None

    def _account_for(self, name: str) -> caldav.CaldavAccount:
        return caldav.CaldavAccount(self.http, SecretFile(name, self.protector, self.directory), self.base)

    def _files(self) -> list[str]:
        if self.protector is None or not self.directory.is_dir():
            return []
        return sorted(p.name for p in self.directory.glob(FILE_GLOB))

    def accounts_by_email(self) -> dict[str, caldav.CaldavAccount]:
        found: dict[str, caldav.CaldavAccount] = {}
        for name in self._files():
            account = self._account_for(name)
            if account.email and account.email not in found:
                found[account.email] = account
        return found

    def account(self, email: str) -> caldav.CaldavAccount:
        found = self.accounts_by_email().get(email.lower())
        if found is None:
            raise caldav.CaldavError("notConnected")
        return found

    def accounts(self) -> list[dict]:
        return [{"id": email, "email": email, "provider": self.kind,
                 "state": "reconnect" if email in self._partial else "ok",
                 "message": caldav.CaldavError.MESSAGES["needsReconnect"] if email in self._partial else None}
                for email in self.accounts_by_email()]

    def revoke(self, account: str) -> None:
        self._partial.add(account.lower())

    def status(self) -> dict:
        emails = list(self.accounts_by_email())
        return {"storage": self.storage_available, "connected": bool(emails), "email": emails[0] if emails else None,
                "connecting": False, "error": self.error}

    # login ---------------------------------------------------------------------------------------------------------------

    def connect(self, publish: Callable[..., None]) -> None:
        """iCloud has no browser login: an account is added with `sign_in`."""

    def cancel(self) -> None:
        pass

    async def sign_in(self, apple_id: str, password: str) -> str:
        """Checks the Apple ID and app-specific password against iCloud and, only if they work, keeps them (DPAPI) for this account."""
        email = apple_id.strip().lower()
        if "@" not in email or not password.strip():
            raise caldav.CaldavError("unauthorized")
        if self.protector is None:
            raise caldav.CaldavError("notConnected")
        credentials = {"email": email, "password": password.strip()}
        data = await self._account_for("probe").discover(credentials)
        name = f"icloud-account-{hashlib.sha1(email.encode()).hexdigest()[:8]}.bin"
        self._account_for(name).save(data)
        self._partial.discard(email)
        self._calendars = None
        self.error = None
        return email

    async def sign_out(self, account: str | None = None) -> None:
        self.error = None
        self._calendars = None
        for name in self._files():
            found = self._account_for(name)
            if account is None or found.email == account.lower():
                found.file.delete()
                self._partial.discard(found.email)

    # calendars and events ------------------------------------------------------------------------------------------------

    async def _load(self) -> list[dict]:
        found: list[dict] = []
        for email, account in self.accounts_by_email().items():
            try:
                every = await account.all_calendars()
            except caldav.CaldavError as error:
                if error.code != "unauthorized":
                    raise
                self._partial.add(email)  # the password was revoked: the account shows "reconnect" and the others keep working
                continue
            self._partial.discard(email)
            events = [{k: v for k, v in c.items() if k != "components"} for c in every if "VEVENT" in c["components"]]
            first = next((c for c in events if c["writable"]), None)
            if first is not None:
                first["primary"] = True
            found += events
        return found

    async def calendars(self) -> list[dict]:
        now = self.clock()
        if self._calendars is None or now - self._calendars_at >= CALENDARS_TTL:
            self._calendars, self._calendars_at = await self._load(), now
        return self._calendars

    async def _calendar(self, ref: Ref) -> dict:
        found = next((c for c in await self.calendars() if c["account"] == ref.account and c["id"] == ref.calendar), None)
        return found or {"account": ref.account, "id": ref.calendar, "title": ref.calendar, "color": caldav.DEFAULT_COLOR, "writable": True}

    async def list_events(self, account: str, calendar: dict, start: datetime, end: datetime) -> list[dict]:
        return await self.account(account).list_events(start, end, calendar)

    async def get_event(self, ref: Ref) -> dict:
        return await self.account(ref.account).get_event(await self._calendar(ref), ref.event)

    async def create_event(self, account: str, calendar: str, body: dict) -> dict:
        found = await self._calendar(Ref(self.kind, account, calendar, "-"))
        if not found["writable"]:
            raise caldav.CaldavError("forbidden")
        return await self.account(account).create_event(body, found)

    async def update_event(self, ref: Ref, body: dict, scope: str) -> dict:
        return await self.account(ref.account).update_event(await self._calendar(ref), ref.event, body, scope)

    async def delete_event(self, ref: Ref, scope: str, etag: str | None) -> None:
        await self.account(ref.account).delete_event(await self._calendar(ref), ref.event, scope)

    async def respond(self, ref: Ref, choice: str) -> dict:
        return await self.account(ref.account).respond(await self._calendar(ref), ref.event, choice)

    async def reminders(self) -> dict:
        items: list[dict] = []
        access = "granted"
        for email, account in self.accounts_by_email().items():
            try:
                items += await account.reminders()
            except caldav.CaldavError as error:
                if error.code not in ("unauthorized", "forbidden"):
                    raise
                self._partial.add(email)
                access = "denied"
        return {"access": access if not items else "granted", "items": items}

    async def complete_reminder(self, account: str, reminder_id: str) -> None:
        await self.account(account).complete_reminder(reminder_id)
