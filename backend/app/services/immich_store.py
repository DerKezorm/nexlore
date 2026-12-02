"""The shared module immich (``vendor/neximmich``) over nexlore's own tables and settings: "Aus Immich" beside uploading
a file, in a note and on a canvas.

- **The operator's settings** are ``immich_allowed`` (off on a new server) and ``immich_address`` in the settings; the
  right per account is ``Account.immich_allowed`` (konten 1.3.0, on until the operator takes it).
- **A person's connection** lies in ``immich_links``, sealed with the server's key in a context of the account (a value
  sealed for one account never opens for another); it goes with its account.
- **What nexlore takes:** photos and videos, as the original (decisions 7 and 8), up to the operator's limit per file
  (``upload_max_mb``, 1 GB from the start) and the account's storage. A file taken goes the way of
  ``POST /api/attachments`` (``routers/attachments.py``): the same right to write in the space, the same plan (the
  attachment folder beside the note or canvas, the pattern ``uploaded_name``, as for a file uploaded under its own
  name), the same limits, the same ``attachments.finish`` (place and device taken out of photos and videos, a WebP
  beside a HEIC, a twin in the space linked again).

``target`` is what the page sends along: ``{"note": "<path>"}`` for a note, ``{"canvas": "<path>"}`` for a canvas. The
answer is the upload's (``UploadOut``: ``path``, ``link`` …), so the page links or lays it as an upload.
"""

from __future__ import annotations

import os
import secrets
from collections.abc import Iterator
from dataclasses import asdict
from typing import Any

from fastapi import Request
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..deps import need
from ..errors import error
from ..models import OPERATOR, WRITE, Account
from ..models_immich import ImmichLink
from ..security import decrypt_secret, encrypt_secret
from ..vendor import neximmich
from . import attachments, paths, settings_service
from .vault import Actor, VaultError

#: What nexlore takes from Immich: photos and videos, the original, no people.
CONFIG = neximmich.AppConfig(app_name="nexlore", accepts=("image", "video"), forms=("original",), people=False,
                             logger_name="nexlore.immich")
#: Where the module's viewer dependency leaves the tab (or device) a change comes from, for the request's store.
CLIENT_STATE = "immich_client"


def configure() -> None:
    neximmich.configure(CONFIG)


def _context(account: Any) -> str:
    return f"immich|{int(account)}"


def _fail(exc: VaultError) -> Exception:
    return error(exc.code, exc.text, exc.status, **exc.values)


class ImmichStore:
    """``neximmich.Store`` inside one request (``request`` None for nexlore's own tools and tests)."""

    def __init__(self, db: Session, request: Request | None = None) -> None:
        self.db = db
        self.request = request

    # --- The operator -------------------------------------------------------------------------------------------

    def settings(self) -> neximmich.Settings:
        values = settings_service.get_all(self.db)
        return neximmich.Settings(address=str(values.get("immich_address") or ""),
                                  allowed=bool(values.get("immich_allowed")))

    def save_settings(self, settings: neximmich.Settings) -> None:
        settings_service.save(self.db, {"immich_address": settings.address, "immich_allowed": settings.allowed},
                              commit=False)

    def allowed(self, account: Any) -> bool:
        return bool(self.db.scalar(select(Account.immich_allowed).where(Account.id == account)))

    # --- The person's connection ---------------------------------------------------------------------------------

    def link(self, account: Any) -> str | None:
        return self.db.scalar(select(ImmichLink.sealed).where(ImmichLink.account_id == account))

    def save_link(self, account: Any, sealed: str) -> None:
        row = self.db.get(ImmichLink, account)
        if row is None:
            self.db.add(ImmichLink(account_id=account, sealed=sealed))
        else:
            row.sealed = sealed
        self.db.flush()

    def remove_link(self, account: Any) -> None:
        self.db.execute(delete(ImmichLink).where(ImmichLink.account_id == account))

    def links(self) -> int:
        return int(self.db.scalar(select(func.count()).select_from(ImmichLink)) or 0)

    def seal(self, account: Any, text: str) -> str:
        return encrypt_secret(text, _context(account))

    def unseal(self, account: Any, sealed: str) -> str:
        return decrypt_secret(sealed, _context(account))

    def time_zone(self, account: Any) -> str:
        # nexlore keeps no time zone per account: the server's (``TZ`` of the container), as for names of files.
        return os.environ.get("TZ", "").strip().lstrip(":")

    # --- Taking a file ------------------------------------------------------------------------------------------------

    def limit(self, viewer: neximmich.Viewer) -> int | None:
        megabytes = int(settings_service.get(self.db, "upload_max_mb") or 0)
        return megabytes * attachments.MB if megabytes > 0 else None

    def _actor(self, account: Account) -> Actor:
        """Who the change is recorded for: the account and its browser tab (``X-Nexlore-Client``), or the device of the
        iPhone app, as ``POST /api/attachments`` and ``/api/app/1/files`` record it."""
        state = getattr(self.request, "state", None)
        client, source = getattr(state, CLIENT_STATE, None) or (None, None)
        return Actor(name=account.name, client=client or f"reader-{secrets.token_hex(8)}", source=source)

    def _plan(self, viewer: neximmich.Viewer, target: dict[str, Any], name: str) -> tuple[attachments.Plan, Actor]:
        """The checks of an upload, in its order: the right to write where the file goes (a space the person may not
        read answers like one that is not there), then the plan (a note or a canvas that is there, its attachment
        folder, the pattern of an uploaded file, the limits of the account)."""
        account = self.db.get(Account, viewer.id)
        if account is None:
            raise error("not_found", "Not found.", 404)
        note = target.get("note")
        canvas = target.get("canvas")
        places = [str(place) for place in (note, canvas) if place is not None]
        if len(places) != 1 or any(not place or len(place) > paths.MAX_PATH_CHARS for place in places):
            raise error("invalid_input", "Name a note or a canvas.", 422)
        need(account, places[0], WRITE)
        actor = self._actor(account)
        # A long read of the settings ends here: ``plan`` and ``finish`` open sessions of their own.
        self.db.rollback()
        try:
            plan = attachments.plan(note=str(note) if note is not None else None, folder=None, name=name,
                                    pasted=False, actor=actor, canvas=str(canvas) if canvas is not None else None)
        except VaultError as exc:
            raise _fail(exc) from exc
        return plan, actor

    def admit(self, viewer: neximmich.Viewer, target: dict[str, Any], name: str, size: int | None) -> None:
        """Before anything is fetched (decision 8, B16): the right to write, the note or canvas, the limit per file
        and the storage left, so that nothing is loaded from Immich in vain."""
        plan, _actor = self._plan(viewer, target, name)
        if size:
            try:
                attachments.check_size(plan, size)
            except VaultError as exc:
                raise _fail(exc) from exc

    def take(self, viewer: neximmich.Viewer, fetched: neximmich.Fetched, target: dict[str, Any]) -> dict[str, Any]:
        """The way of ``POST /api/attachments`` for a file at hand, under Immich's own name (B19)."""
        plan, actor = self._plan(viewer, target, fetched.name)
        created = not plan.directory.exists()
        received = attachments.temporary(plan)
        size = 0
        try:
            if fetched.size:
                attachments.check_size(plan, fetched.size)
            with open(received, "wb") as handle:
                for chunk in fetched.chunks():
                    size += len(chunk)
                    attachments.check_size(plan, size)
                    handle.write(chunk)
                handle.flush()
                os.fsync(handle.fileno())
            if not size:
                raise VaultError("empty", "the file is empty")
            result = attachments.finish(plan, received, size, actor)
        except VaultError as exc:
            raise _fail(exc) from exc
        finally:
            received.unlink(missing_ok=True)
            if created:
                try:
                    plan.directory.rmdir()  # only when nothing landed in it
                except OSError:
                    pass
        return asdict(result)

    def commit(self) -> None:
        self.db.commit()


def request_store(request: Request) -> Iterator[ImmichStore]:
    """The dependency of the module's routes: a store over a session of its own."""
    from ..db import SessionLocal

    with SessionLocal() as db:
        yield ImmichStore(db, request)


def viewer_of(account: Account) -> neximmich.Viewer:
    return neximmich.Viewer(id=account.id, operator=account.role == OPERATOR, language=account.language or "")


def keep_client(request: Request, client: str | None, source: str | None = None) -> None:
    """The viewer dependency leaves who the change comes from on the request (``ImmichStore._actor``)."""
    setattr(request.state, CLIENT_STATE, (client, source))

