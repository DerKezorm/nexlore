"""nexteilen contract tests: nexlore's adapter (copied once from the module's template, now nexlore's file).

The contract tests in ``backend/tests/nexteilen/`` run the module inside nexlore: its configuration
(``services/teilen_store.py``), its routes under ``/api/sharing`` and ``/api/app/1/sharing``, spaces as the things,
``GET /api/spaces`` as what a person sees. The database and the vault are the ones of the test session
(``tests/conftest.py`` empties both before every test).

A space has **no owner** (``has_owner`` False): the contract's "owner" is the account that made the space and manages
it alone, and the contract proves the form of a thing without an owner (since teilen 0.1.1; until then six of its
cases were strict xfail here). ``tests/test_teilen.py`` keeps what goes beyond the contract for a space.
"""

from __future__ import annotations

import itertools
import re
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from teilen_contract import StandardAdapter

ROLES = ("owner", "friend", "other")
_names = itertools.count()


class Adapter(StandardAdapter):
    package = "app.vendor.nexteilen"
    post_package = "app.vendor.nexpost"
    prefix = "/api/sharing"
    app_prefix: str | None = "/api/app/1/sharing"
    hello: str | None = "/api/app/1/hello"
    # A space belongs to its members: "owner" made it and manages it alone.
    has_owner = False
    # The pages and the guide (the notes of the guide a person reads in nexlore) carry the words of sharing.
    words_places: tuple[str, ...] = ("frontend/src", "backend/app/guide")
    old_words_kept: tuple[tuple[str, str, str], ...] = ()

    def start(self) -> None:
        from app.db import SessionLocal
        from app.models import MEMBER, OPERATOR, Account
        from app.security import hash_password
        from app.services import settings_service, teilen_store

        teilen_store.configure()
        self.ids: dict[str, int] = {}
        self.clients: list[Any] = []
        run = next(_names)
        with SessionLocal() as db:
            # The server has its operator; the three of the contract are members.
            if db.query(Account).filter_by(role=OPERATOR).first() is None:
                db.add(Account(name=f"op{run}", role=OPERATOR, password_hash=hash_password("correct horse battery")))
            for role in ROLES:
                # Nothing chosen on My account › Notifications: the mail of a share is on from the start (1.20.0).
                row = Account(name=f"teilen{run}{role}", display_name=f"{role.capitalize()} {run}",
                              email=f"{role}{run}@example.com", role=MEMBER,
                              password_hash=hash_password("correct horse battery"))
                db.add(row)
                db.commit()
                self.ids[role] = row.id
            settings_service.save(db, {"smtp_host": "smtp.example.com", "smtp_from": "lore@example.com",
                                       "public_url": "https://lore.example.com"})

    def stop(self) -> None:
        for found in self.clients:
            found.close()

    def client(self, role: str) -> Any:
        from fastapi.testclient import TestClient

        from app.db import SessionLocal
        from app.main import app
        from app.models import Account
        from app.security import SESSION_COOKIE, start_session

        made = TestClient(app, base_url="http://testserver", headers={"X-Nexlore-Client": "tab-teilen00"})
        if role in self.ids:
            with SessionLocal() as db:
                row = db.get(Account, self.ids[role])
                assert row is not None
                made.cookies.set(SESSION_COOKIE, start_session(db, row, "127.0.0.1", "contract"))
        self.clients.append(made)
        return made

    def device(self, role: str) -> Any:
        from fastapi.testclient import TestClient

        from app.main import app

        browser = self.client(role)
        made = browser.post("/api/app-pairing", json={"address": "https://lore.example.com"})
        assert made.status_code == 201, made.text
        body = made.json()
        secret = re.search(r"secret=([^&]+)", body["link"])
        assert secret is not None
        phone = TestClient(app, base_url="http://testserver")
        self.clients.append(phone)
        picked = phone.post(f"/api/app/1/pairing/{body['id']}/key", json={"device": "Phone"},
                            headers={"X-Pairing-Secret": secret.group(1)})
        assert picked.status_code == 200, picked.text
        device = TestClient(app, base_url="http://testserver",
                            headers={"Authorization": f"Bearer {picked.json()['key']}"})
        self.clients.append(device)
        return device

    def account_id(self, role: str) -> Any:
        return self.ids[role]

    def address(self, role: str) -> str:
        from app.db import SessionLocal
        from app.models import Account

        with SessionLocal() as db:
            row = db.get(Account, self.ids[role])
            assert row is not None
            return row.email

    def thing(self) -> tuple[str, Any]:
        # A new space of the owner: it manages it alone; read, edit and manage are offered.
        made = self.client("owner").post("/api/spaces", json={"name": f"Garden {next(_names)}"})
        assert made.status_code == 201, made.text
        return "space", int(made.json()["id"])

    def sees(self, role: str, kind: str, thing_id: Any) -> bool:
        listed = self.client(role).get("/api/spaces")
        assert listed.status_code == 200, listed.text
        return int(thing_id) in {row["id"] for row in listed.json()}

    def guest_opens(self, url: str) -> bool:
        return False

    def allow_guest_links(self, allowed: bool) -> None:
        return None

    def switch_share_mail(self, role: str, on: bool) -> None:
        # The person's own switch on My account › Notifications, through its route.
        saved = self.client(role).put("/api/me/notify", json={"choices": {"share_mail": on}})
        assert saved.status_code == 200, saved.text
        assert saved.json()["choices"]["share_mail"] is on

    def block(self, role: str) -> None:
        from app.db import SessionLocal
        from app.models import Account, utcnow

        with SessionLocal() as db:
            row = db.get(Account, self.ids[role])
            assert row is not None
            row.blocked_at = utcnow()
            db.commit()

    @contextmanager
    def store(self) -> Iterator[Any]:
        from app.db import SessionLocal
        from app.services.teilen_store import TeilenStore

        with SessionLocal() as db:
            yield TeilenStore(db, base="https://lore.example.com")
