"""neximmich contract tests: nexlore's adapter (copied once from the module's template, now nexlore's file).

The contract tests in ``backend/tests/neximmich/`` run the module inside nexlore: its configuration and store
(``services/immich_store.py``), its routes under ``/api/immich`` and ``/api/app/1/immich``, the right "Immich erlaubt"
of konten 1.3.0, the operator's limit per file (``upload_max_mb``), and a note in a space of the person's own as the
place a file is taken into (the way of ``POST /api/attachments``). The database and the vault are the ones of the test
session (``tests/conftest.py`` empties both before every test).
"""

from __future__ import annotations

import itertools
import re
from pathlib import PurePosixPath
from typing import Any

from immich_contract import StandardAdapter

ROLES = ("operator", "member", "other")
#: Every request names its tab, as the page does (changes are refused without it).
TAB = {"X-Nexlore-Client": "tab-immich00"}
_names = itertools.count()


class Adapter(StandardAdapter):
    package = "app.vendor.neximmich"
    prefix = "/api/immich"
    app_prefix: str | None = "/api/app/1/immich"
    hello: str | None = "/api/app/1/hello"

    def start(self) -> None:
        from app.db import SessionLocal
        from app.models import MEMBER, OPERATOR, Account
        from app.security import hash_password
        from app.services import immich_store

        immich_store.configure()
        self.ids: dict[str, int] = {}
        self.names: dict[str, str] = {}
        self.clients: list[Any] = []
        run = next(_names)
        with SessionLocal() as db:
            for role in ROLES:
                row = Account(name=f"immich{run}{role}", display_name=f"{role.capitalize()} {run}",
                              email=f"{role}{run}@example.com", role=OPERATOR if role == "operator" else MEMBER,
                              password_hash=hash_password("correct horse battery"))
                db.add(row)
                db.commit()
                self.ids[role] = row.id
                self.names[role] = row.name

    def stop(self) -> None:
        for found in self.clients:
            found.close()

    def client(self, role: str) -> Any:
        from fastapi.testclient import TestClient

        from app.db import SessionLocal
        from app.main import app
        from app.models import Account
        from app.security import SESSION_COOKIE, start_session

        made = TestClient(app, base_url="http://testserver", headers=TAB)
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

    def set_right(self, role: str, allowed: bool) -> None:
        from app.db import SessionLocal
        from app.services.konten_store import KontenStore
        from app.vendor import nexkonten

        with SessionLocal() as db:
            nexkonten.manage.set_right(KontenStore(db), self.ids[role], "immich", allowed,
                                       actor_id=self.ids["operator"])
            db.commit()

    def set_limit_mb(self, megabytes: int) -> None:
        from app.db import SessionLocal
        from app.services import settings_service

        with SessionLocal() as db:
            settings_service.save(db, {"upload_max_mb": megabytes})

    def target(self, role: str) -> dict[str, Any]:
        # A space of the person's own with a note in it: the attachment lands beside it, in "Attachments".
        browser = self.client(role)
        space = f"Holiday {next(_names)}"
        made = browser.post("/api/spaces", json={"name": space})
        assert made.status_code == 201, made.text
        note = browser.post("/api/notes", json={"folder": space, "title": "Beach"})
        assert note.status_code == 201, note.text
        return {"note": note.json()["path"]}

    def holds(self, role: str, target: dict[str, Any], answer: dict[str, Any]) -> bool:
        # The file as an upload of the person's own: in the note's attachment folder, read back through ``/api/file``.
        path = str(answer.get("original") or answer["path"])
        folder = PurePosixPath(target["note"]).parent / "Attachments"
        found = self.client(role).get("/api/file", params={"path": path})
        return (PurePosixPath(path).parent == folder and found.status_code == 200 and len(found.content) > 0
                and bool(answer.get("link")))

    def kept_name(self, role: str, target: dict[str, Any], answer: dict[str, Any]) -> str | None:
        # The name the file lies under in the note's attachment folder, as the files page and the note show it.
        return PurePosixPath(str(answer.get("original") or answer["path"])).name

    def stored_link(self, role: str) -> str:
        from app.db import SessionLocal
        from app.models_immich import ImmichLink

        with SessionLocal() as db:
            row = db.get(ImmichLink, self.ids[role])
            return row.sealed if row is not None else ""
