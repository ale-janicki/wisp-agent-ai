from __future__ import annotations

import hashlib
import time
import webbrowser
from datetime import datetime
from pathlib import Path
from typing import Callable

import httpx

from . import msgraph, oauth
from .dpapi import Protector, SecretFile, local_dir
from .providers import Ref

TOKEN_GLOB = "microsoft-token*.bin"
STAGING_TOKEN = "microsoft-token-new.bin"
CALENDARS_TTL = 60.0


def login_message(error: Exception | None) -> str:
    if isinstance(error, oauth.LoginFailure):
        if error.reason == "portBusy":
            return "A porta do login está ocupada; feche o que a usa e clique em Conectar Microsoft de novo."
        if error.reason == "timedOut":
            return "O login do Microsoft expirou; clique em Conectar Microsoft de novo."
        if error.reason == "callback":
            return "A resposta do Microsoft não conferiu; clique em Conectar Microsoft de novo."
    if isinstance(error, msgraph.MicrosoftAuthError) and error.reason == "rejected":
        return f"O Microsoft recusou o login ({error.detail}); confira o ID do aplicativo e se ele aceita o endereço http://localhost."
    if isinstance(error, msgraph.MicrosoftError) and error.code == "network":
        return msgraph.MicrosoftError.MESSAGES["network"]
    return "Não consegui conectar ao Microsoft; clique em Conectar Microsoft de novo."


class MicrosoftSource:
    """Microsoft 365 / Outlook.com as an EventSource: any number of signed-in accounts, every calendar and To Do list of each."""

    kind = "microsoft"
    label = "Microsoft"

    def __init__(self, http: httpx.AsyncClient, client_file: SecretFile, protector: Protector | None, directory: Path | None = None,
                 clock: Callable[[], float] = time.time, opener: Callable[[str], object] = webbrowser.open,
                 port: Callable[[], int] | None = None) -> None:
        import random
        self.http, self.client_file, self.protector, self.clock = http, client_file, protector, clock
        self.directory = directory or local_dir()
        self.opener = opener
        self.port = port or (lambda: random.randint(49152, 65000))
        self.runner = oauth.LoginRunner()
        self.error: str | None = None
        self._calendars: list[dict] | None = None
        self._calendars_at = 0.0
        self._partial: set[str] = set()

    # accounts ------------------------------------------------------------------------------------------------------------

    def _account_for(self, name: str) -> msgraph.MicrosoftAccount:
        return msgraph.MicrosoftAccount(self.http, self.client_file, SecretFile(name, self.protector, self.directory), self.clock)

    def _files(self) -> list[str]:
        if self.protector is None or not self.directory.is_dir():
            return []
        return sorted(p.name for p in self.directory.glob(TOKEN_GLOB) if p.name != STAGING_TOKEN)

    def accounts_by_email(self) -> dict[str, msgraph.MicrosoftAccount]:
        found: dict[str, msgraph.MicrosoftAccount] = {}
        for name in self._files():
            account = self._account_for(name)
            token = account.token()
            if token is not None and token.email not in found:
                found[token.email] = account
        return found

    def account(self, email: str) -> msgraph.MicrosoftAccount:
        found = self.accounts_by_email().get(email.lower())
        if found is None:
            raise msgraph.MicrosoftError("notConnected")
        return found

    def client(self) -> msgraph.MicrosoftClient | None:
        raw = self.client_file.read()
        try:
            return msgraph.MicrosoftClient.parse(raw) if raw else None
        except msgraph.ClientParseError:
            return None

    @property
    def storage_available(self) -> bool:
        return self.client_file.available

    def save_client(self, client: msgraph.MicrosoftClient) -> None:
        self.client_file.write(client.serialized())
        self.error = None

    def accounts(self) -> list[dict]:
        return [{"id": email, "email": email, "provider": self.kind,
                 "state": "reconnect" if email in self._partial else "ok",
                 "message": msgraph.MicrosoftError.MESSAGES["unauthorized"] if email in self._partial else None}
                for email in self.accounts_by_email()]

    def revoke(self, account: str) -> None:
        self._partial.add(account.lower())

    def status(self) -> dict:
        emails = list(self.accounts_by_email())
        return {"storage": self.storage_available, "has_client": self.client() is not None, "connected": bool(emails),
                "email": emails[0] if emails else None, "connecting": self.runner.running, "error": self.error}

    # login ---------------------------------------------------------------------------------------------------------------

    def connect(self, publish: Callable[..., None]) -> None:
        client = self.client()
        if client is None or self.runner.running:
            return
        self.error = None

        def authorize(redirect: str, state: str, code_challenge: str) -> str:
            return msgraph.authorization_url(client.client_id, redirect, state, code_challenge)

        async def exchange(code: str, verifier: str, redirect: str) -> None:
            staging = self._account_for(STAGING_TOKEN)
            try:
                token = await staging.sign_in(code, verifier, redirect)
                self._store(token)
            finally:
                staging.token_file.delete()

        def done(outcome: str, error: Exception | None) -> None:
            if outcome == "denied":
                self.error = "O Microsoft não autorizou o Wisp; clique em Conectar Microsoft para tentar de novo."
            elif outcome == "failed":
                self.error = login_message(error)
            else:
                self._calendars = None
            publish("auth", state=outcome, message=self.error)

        session = oauth.LoginSession(port=self.port, path=msgraph.REDIRECT_PATH, brand="Microsoft", authorize_url=authorize,
                                     exchange=exchange, opener=self.opener, attempts=5, redirect_host=msgraph.REDIRECT_HOST)
        self.runner.start(session, done)

    def _store(self, token: msgraph.MicrosoftToken) -> None:
        """A sign-in of an account already connected replaces its token; a new one gets its own file."""
        target = next((n for n in self._files() if (t := self._account_for(n).token()) and t.email == token.email), None)
        target = target or f"microsoft-token-{hashlib.sha1(token.email.encode()).hexdigest()[:8]}.bin"
        self._account_for(target).save_token(token)
        self._partial.discard(token.email)

    def cancel(self) -> None:
        self.runner.cancel()

    async def sign_out(self, account: str | None = None) -> None:
        self.runner.cancel()
        self.error = None
        self._calendars = None
        for email, found in self.accounts_by_email().items():
            if account is None or email == account.lower():
                await found.sign_out()
                self._partial.discard(email)

    # calendars and events ------------------------------------------------------------------------------------------------

    async def calendars(self) -> list[dict]:
        now = self.clock()
        if self._calendars is not None and now - self._calendars_at < CALENDARS_TTL:
            return self._calendars
        found: list[dict] = []
        for email, account in self.accounts_by_email().items():
            try:
                found += await account.calendars()
            except msgraph.MicrosoftError as error:
                if error.code != "unauthorized":
                    raise
                self._partial.add(email)  # a revoked sign-in shows "reconnect" and must not hide the other accounts
                continue
            self._partial.discard(email)
        self._calendars, self._calendars_at = found, now
        return found

    async def _calendar(self, ref: Ref) -> dict:
        found = next((c for c in await self.calendars() if c["account"] == ref.account and c["id"] == ref.calendar), None)
        return found or {"account": ref.account, "id": ref.calendar, "title": ref.calendar, "color": msgraph.DEFAULT_COLOR, "writable": True}

    async def list_events(self, account: str, calendar: dict, start: datetime, end: datetime) -> list[dict]:
        return await self.account(account).list_events(start, end, calendar)

    async def get_event(self, ref: Ref) -> dict:
        return await self.account(ref.account).get_event(ref.event, await self._calendar(ref))

    async def create_event(self, account: str, calendar: str, body: dict) -> dict:
        found = await self._calendar(Ref(self.kind, account, calendar, "-"))
        if not found["writable"]:
            raise msgraph.MicrosoftError("forbidden")
        return await self.account(account).create_event(body, found)

    async def update_event(self, ref: Ref, body: dict, scope: str) -> dict:
        return await self.account(ref.account).update_event(ref.event, body, scope, await self._calendar(ref))

    async def delete_event(self, ref: Ref, scope: str, etag: str | None) -> None:
        await self.account(ref.account).delete_event(ref.event, scope)

    async def respond(self, ref: Ref, choice: str) -> dict:
        return await self.account(ref.account).respond(ref.event, choice, await self._calendar(ref))

    async def reminders(self) -> dict:
        items: list[dict] = []
        access = "granted"
        for email, account in self.accounts_by_email().items():
            try:
                items += await account.reminders()
            except msgraph.MicrosoftError as error:
                if error.code not in ("needsReconnect", "forbidden"):
                    raise
                access = "denied"
        return {"access": access if not items else "granted", "items": items}

    async def complete_reminder(self, account: str, reminder_id: str) -> None:
        await self.account(account).complete_reminder(reminder_id)
