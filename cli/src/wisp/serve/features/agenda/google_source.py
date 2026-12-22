from __future__ import annotations

import hashlib
import time
import webbrowser
from datetime import datetime
from pathlib import Path
from typing import Callable

import httpx

from . import google, oauth
from .dpapi import Protector, SecretFile, local_dir
from .providers import Ref

LEGACY_TOKEN = "google-token.bin"
STAGING_TOKEN = "google-token-new.bin"
CALENDARS_TTL = 60.0


def login_message(error: Exception | None) -> str | None:
    if isinstance(error, oauth.LoginFailure):
        if error.reason == "portBusy":
            return "A porta do login está ocupada; feche o que a usa e clique em Conectar Google de novo."
        if error.reason == "timedOut":
            return "O login do Google expirou; clique em Conectar Google de novo."
        if error.reason == "callback":
            return "A resposta do Google não conferiu; clique em Conectar Google de novo."
    if isinstance(error, google.GoogleAuthError) and error.reason == "rejected":
        return f"O Google recusou o login ({error.detail}); confira o credentials.json."
    if isinstance(error, google.GoogleAuthError) and error.reason == "missingRefreshToken":
        return "O Google não devolveu o acesso permanente; remova o Wisp em myaccount.google.com/permissions e conecte de novo."
    if isinstance(error, google.GoogleAuthError) and error.reason == "missingEmail":
        return "O Google não informou o e-mail da conta; conecte de novo."
    if isinstance(error, google.GoogleError) and error.code == "network":
        return google.GoogleError.MESSAGES["network"]
    return "Não consegui conectar ao Google; clique em Conectar Google de novo."


class GoogleSource:
    """Google Calendar as an EventSource: any number of signed-in accounts, every calendar of each."""

    kind = "google"
    label = "Google"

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
        self._revoked: dict[str, str] = {}

    # accounts ------------------------------------------------------------------------------------------------------------

    def _account_for(self, name: str) -> google.GoogleAccount:
        return google.GoogleAccount(self.http, self.client_file, SecretFile(name, self.protector, self.directory), self.clock)

    def _files(self) -> list[str]:
        if self.protector is None or not self.directory.is_dir():
            return []
        names = sorted(p.name for p in self.directory.glob("google-token*.bin") if p.name != STAGING_TOKEN)
        return sorted(names, key=lambda n: (n != LEGACY_TOKEN, n))

    def accounts_by_email(self) -> dict[str, google.GoogleAccount]:
        found: dict[str, google.GoogleAccount] = {}
        for name in self._files():
            account = self._account_for(name)
            token = account.token()
            if token is not None and token.email not in found:
                found[token.email] = account
        return found

    def account(self, email: str) -> google.GoogleAccount:
        found = self.accounts_by_email().get(email.lower())
        if found is None:
            raise google.GoogleError("notConnected")
        return found

    def client(self) -> google.GoogleClient | None:
        raw = self.client_file.read()
        try:
            return google.GoogleClient.parse(raw) if raw else None
        except google.ClientParseError:
            return None

    @property
    def storage_available(self) -> bool:
        return self.client_file.available

    def save_client(self, client: google.GoogleClient) -> None:
        self.client_file.write(client.serialized())
        self.error = None

    def accounts(self) -> list[dict]:
        listed = list(self.accounts_by_email())
        accounts = [{"id": email, "email": email, "provider": self.kind,
                     "state": "reconnect" if email in self._partial or email in self._revoked else "ok",
                     "message": self._revoked.get(email) or (google.GoogleError.MESSAGES["needsReconnect"] if email in self._partial else None)}
                    for email in listed]
        # A refused refresh token is deleted, so the account would vanish; it stays listed until the user reconnects or signs it out.
        return accounts + [{"id": email, "email": email, "provider": self.kind, "state": "reconnect", "message": message}
                           for email, message in self._revoked.items() if email not in listed]

    def revoke(self, account: str) -> None:
        self._revoked[account.lower()] = google.GoogleError.MESSAGES["unauthorized"]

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
            return google.authorization_url(client.client_id, redirect, state, code_challenge)

        async def exchange(code: str, verifier: str, redirect: str) -> None:
            staging = self._account_for(STAGING_TOKEN)
            try:
                token = await staging.sign_in(code, verifier, redirect)
                self._store(token)
            finally:
                staging.token_file.delete()

        def done(outcome: str, error: Exception | None) -> None:
            if outcome == "denied":
                self.error = "O Google não autorizou o Wisp; clique em Conectar Google para tentar de novo."
            elif outcome == "failed":
                self.error = login_message(error)
            else:
                self._calendars = None
            publish("auth", state=outcome, message=self.error)

        session = oauth.LoginSession(port=self.port, path=google.REDIRECT_PATH, brand="Google", authorize_url=authorize,
                                     exchange=exchange, opener=self.opener, attempts=5)
        self.runner.start(session, done)

    def _store(self, token: google.GoogleToken) -> None:
        """A sign-in of an account already connected replaces its token; a new one takes the first free file."""
        target = next((n for n in self._files() if (t := self._account_for(n).token()) and t.email == token.email), None)
        if target is None:
            target = LEGACY_TOKEN if not self.directory.joinpath(LEGACY_TOKEN).exists() else \
                f"google-token-{hashlib.sha1(token.email.encode()).hexdigest()[:8]}.bin"
        self._account_for(target).save_token(token)
        self._partial.discard(token.email)
        self._revoked.pop(token.email, None)

    def cancel(self) -> None:
        self.runner.cancel()

    async def sign_out(self, account: str | None = None) -> None:
        self.runner.cancel()
        self.error = None
        self._calendars = None
        for email in [e for e in self._revoked if account is None or e == account.lower()]:
            del self._revoked[email]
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
                cals, full = await account.calendars()
            except google.GoogleError as error:
                if error.code != "unauthorized":
                    raise
                self.revoke(email)  # one revoked account must not hide the others' calendars
                continue
            found += cals
            (self._partial.discard if full else self._partial.add)(email)
        self._calendars, self._calendars_at = found, now
        return found

    async def list_events(self, account: str, calendar: dict, start: datetime, end: datetime) -> list[dict]:
        return await self.account(account).list_events(start, end, calendar)

    async def _calendar(self, ref: Ref) -> dict | None:
        return next((c for c in await self.calendars() if c["account"] == ref.account and c["id"] == ref.calendar), None)

    async def get_event(self, ref: Ref) -> dict:
        return await self.account(ref.account).get_event(ref.event, ref.calendar, await self._calendar(ref))

    async def create_event(self, account: str, calendar: str, body: dict) -> dict:
        found = next((c for c in await self.calendars() if c["account"] == account and c["id"] == calendar), None)
        if found is not None and not found["writable"]:
            raise google.GoogleError("forbidden")
        return await self.account(account).create_event(body, calendar, found)

    async def update_event(self, ref: Ref, body: dict, scope: str) -> dict:
        return await self.account(ref.account).update_event(ref.event, body, ref.calendar, scope, await self._calendar(ref))

    async def delete_event(self, ref: Ref, scope: str, etag: str | None) -> None:
        await self.account(ref.account).delete_event(ref.event, ref.calendar, scope)

    async def respond(self, ref: Ref, choice: str) -> dict:
        return await self.account(ref.account).respond(ref.event, choice, ref.calendar, await self._calendar(ref))

    async def reminders(self) -> dict:
        items: list[dict] = []
        access = "granted"
        accounts = self.accounts_by_email()
        for email, account in accounts.items():
            try:
                items += (await account.reminders())["items"]
            except google.GoogleError as error:
                if error.code not in ("needsReconnect", "forbidden", "unauthorized"):
                    raise
                if error.code == "unauthorized":
                    self.revoke(email)
                access = "denied"
        return {"access": access if not items else "granted", "items": items}

    async def complete_reminder(self, account: str, reminder_id: str) -> None:
        await self.account(account).complete_reminder(reminder_id)
