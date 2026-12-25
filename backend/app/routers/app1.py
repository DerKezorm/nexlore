"""The own iPhone app: ``/api/app/1`` (``nexlore-ios/docs/vertrag-block1.md``, Fassung 0).

**A promise, but only to the own app.** The app in the App Store and the servers out there are never updated at the
same time. As long as ``app/1`` stands in the address, nothing here breaks: new fields may come, none is renamed or
taken away. A change that must break goes to ``/api/app/2`` beside it. ``PROMISED`` names every address, and
``tests/app1_contract.json`` keeps the fields of every answer (``tests/test_app1_contract.py``).

**The app works on its copy.** The server never merges: a change counts only while its base (``base_hash``) is still
the note's state, else it answers ``stale`` and the app merges. A conflict copy, as the browser and MCP write it, never
comes from here (``vault.save(strict=True)``).

Walls, in this order: a device key in ``Authorization: Bearer nxd_…`` (a cookie opens nothing here); the operator's
latch (``app_pairing_allowed``); the device's rate. A device has the rights of a browser session of its account, per
space: read, write or manage. What it may not read does not exist (404 ``not_found``), what it may only read answers
403 ``forbidden``. The two pickups of a pairing need no key and stand behind the sign-in brake instead.

Writes go through the functions of the browser (``vault.save``, ``vault.move``, ``vault.delete_path``,
``vault.restore_trash``): each a version with the source ``app``, its author the account, its session the device.
"""

from __future__ import annotations

import asyncio
import logging
import mimetypes
import os
import posixpath
import threading
import time
import zlib
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, ClassVar, Literal

import anyio
from fastapi import APIRouter, Depends, Form, Header, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from .. import __version__
from ..db import SessionLocal
from ..deps import client_ip, readable_spaces
from ..errors import error
from ..models import OPERATOR, READ, WRITE, AppOp, DeviceBase, File, GoneFile, Space, Version, utcnow
from ..models import Account as AccountRow
from ..security import account_out
from ..services import (
    atlas,
    attachments,
    avatars,
    cursor,
    devices,
    everyday,
    index,
    logs,
    looks,
    paths,
    rights,
    settings_service,
    spaceopts,
    symbols,
    vault,
)
from ..services.devices import Caller
from ..services.geraete_config import CONFIG, GeraeteStore, Hooks
from ..services.geraete_config import clock as geraete_clock
from ..services.geraete_config import send as geraete_send
from ..services.geraete_config import store as geraete_store
from ..services.oidc_store import SqlStore
from ..services.vault import Actor, VaultError
from ..vendor import nexgeraete
from ..vendor.nexgeraete import api as geraete_api
from ..vendor.nexkonten.brake import BRAKE
from ..vendor.nexoidc import providers
from . import vault as vault_routes
from .attachments import FILE_POLICY

logger = logging.getLogger("nexlore.app")

router = APIRouter(prefix="/api/app/1", tags=["app"])

#: What this server offers the app; a word it does not know it skips, a missing one hides its button.
#: ``avatars`` (1.18.0): ``GET avatars/{id}?v=<account.avatar>``; ``folder_looks`` (1.18.0): ``spaces[].folders``;
#: ``atlas`` (1.19.0): ``GET atlas?space=&cloud=tags|topics``; ``shares`` (1.20.0): the dialog "Share" of a space under
#: ``sharing/…``, the shared module teilen (``routers/sharing.py``); ``immich``: "Aus Immich" under ``immich/…``, the
#: shared module immich (``routers/immich.py``; connecting only in the browser); ``lucide_symbols`` (1.22.0): the
#: symbols of spaces and folders as lucide names for an app that sends ``X-Nex-Symbols: lucide`` (``services/symbols``);
#: ``designs`` (1.24.1): "Einfügen › Design" under ``designs/…`` (``routers/designs.py``; connecting only in the
#: browser).
FEATURES = ["changes", "batch", "files", "wait", "base", "devices", "avatars", "folder_looks", "atlas", "shares",
            "immich", symbols.FEATURE, "designs"]
#: How long ``/wait`` holds a request open.
WAIT_SECONDS = 25.0
#: How often ``/wait`` looks whether something was committed meanwhile; the database itself it asks every few seconds.
WAIT_STEP = 0.25
WAIT_DB_EVERY = 5.0
#: What one ``/fetch`` hands out at most, its texts together.
FETCH_BYTES = 20 * 1024 * 1024
FETCH_IDS = 200
BATCH_OPS = 100
#: How long the answer to an ``op_id`` is kept.
OP_DAYS = 7
MAX_TEXT = index.MAX_NOTE_BYTES
#: Path errors of the vault that the app knows as one: a path it may not use.
BAD_PATH = frozenset({"path_invalid", "name_invalid", "path_too_long", "not_a_note"})


def _token(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    return header[7:].strip() if header[:7].lower() == "bearer " else None


def _refused(code: str, text: str, status: int, retry: int | None = None) -> Exception:
    exc = error(code, text, status)
    if retry is not None:
        exc.headers = {"Retry-After": str(retry)}
    return exc


#: The module's check of a device's key (G12, G38): unknown or disconnected, account gone, account blocked or deleted
#: (the device rests, G26), unused for 365 days, second factor owed, the operator's switch off. Without ``X-Nex-App``
#: it answers as 1.16.0 did (``401 not_signed_in``, ``403 app_disabled``).
_checked = geraete_api.device(config=CONFIG, store=geraete_store, clock=geraete_clock)
Checked = Annotated[nexgeraete.Caller, Depends(_checked)]
GeraeteData = Annotated[GeraeteStore, Depends(geraete_store)]


def device(found: Checked) -> Caller:
    with SessionLocal() as db:
        account = db.get(AccountRow, int(found.holder.id))
        if account is None:
            raise _refused("not_signed_in", "No valid device key.", 401)
        db.expunge(account)
    if not devices.brake(found.device.id):
        raise _refused("too_many", "Too many requests from this device. Wait a minute.", 429, 60)
    logs.set_actor(account.name)
    return Caller(account=account, device_id=int(found.device.id), device_name=found.device.name)


def _rate(request: Request) -> None:
    """The device's rate on the module's own routes too, counted per key."""
    token = _token(request)
    if token and not devices.brake("key:" + devices.digest(token)):
        raise _refused("too_many", "Too many requests from this device. Wait a minute.", 429, 60)


Device = Annotated[Caller, Depends(device)]
#: The rate of a device on routes of the shared modules mounted beside these (teilen: ``routers/sharing.py``).
rate = _rate


def _not_scanning() -> None:
    """While the vault is read in for the first time the index is not whole: an empty list would tell the app that
    everything went."""
    if index.status.running and index.status.first:
        raise _refused("scan_running", "The vault is being read in. Try again in a moment.", 503, 10)


def _actor(found: Caller) -> Actor:
    return Actor(name=found.account.name, client=found.client, source=index.APP)


def _moment(mtime_ns: int) -> datetime:
    return datetime.fromtimestamp(mtime_ns / 1_000_000_000, tz=UTC)


# --- Pairing (no key, behind the sign-in brake) ------------------------------------------------------------------
#
# The module ``geraete`` pairs (``vendor/nexgeraete``, since 1.17.0). Its routes for the key, the code and another own
# device stand here under the names, bodies and answers of 1.16.0 (the promise and ``test_openapi_names``) and hand
# over to the module's handlers; its routes new in 1.17.0 (the list, renaming, notifications) are ``module_router``.


class KeyIn(BaseModel):
    #: The device's name as the published app sends it.
    device: str = Field(default="", max_length=200)
    #: Since 1.17.0, apps on the module: the name, ``ios``/``ipados``/``mac``, the secret in the body.
    device_name: str | None = Field(default=None, max_length=200)
    device_kind: str | None = Field(default=None, max_length=16)
    secret: str | None = Field(default=None, max_length=200)


class CodeIn(KeyIn):
    #: The typed code, or the one-time code of the sign-in page (since 1.17.0).
    code: str = Field(max_length=200)
    #: PKCE: the verifier of the challenge the sign-in page got.
    verifier: str | None = Field(default=None, max_length=200)


class PairedAccount(BaseModel):
    id: int
    name: str


class KeyOut(BaseModel):
    key: str
    account: PairedAccount


def _on_paired(holder: nexgeraete.Holder, paired: nexgeraete.Device) -> None:
    """After every new device: the mail "A new sign-in" as after a sign-in from an unknown browser (G29), naming the
    device (``notices.letter``, G50), unless the person turned it off."""
    from ..services import kontenpost
    from ..services.konten_store import KontenStore
    from ..vendor.nexkonten import sessions as konten_sessions

    for listener in Hooks.listeners:
        listener(holder, paired)
    with SessionLocal() as db:
        row = db.get(AccountRow, int(holder.id))
        konto = KontenStore(db).get_account(int(holder.id)) if row is not None else None
        if konto is None or row is None:
            return
        mail = konten_sessions.new_sign_in(konto, known=False, wanted=bool(row.new_sign_in_mail))
        if kontenpost.queue_device(db, mail, paired):
            logger.info("Mail about a new device queued device_id=%s", paired.id)


#: The interface nexlore speaks at ``/api/app/1`` and the oldest an app may speak with this server.
API = 1
MIN_API = 1


def hello() -> geraete_api.NexgeraeteHello:
    """What nexlore answers at ``GET /api/app/1/hello`` (geraete 0.1.6, I30): the first question of an app built on
    NexKonto, before any key. The route is the module's; the ways to sign in as the sign-in page offers them, the words
    of what the server offers as in ``me``."""
    with SessionLocal() as db:
        ways = []
        if settings_service.get(db, "password_login"):
            ways.append("password")
        if providers.public_list(SqlStore(db)):
            ways.append("oidc")
    return geraete_api.NexgeraeteHello(api=API, min_api=MIN_API, version=__version__, sign_in=ways,
                                       features=list(FEATURES))


#: The module's app routes; the four of 1.16.0 are taken out below and stand on ``router`` under their old names.
_module = geraete_api.app_router(config=CONFIG, store=geraete_store, brake=BRAKE, sender=client_ip,
                                 on_paired=_on_paired, send=geraete_send, clock=geraete_clock, prefix="/api/app/1",
                                 hello=hello)
_OWN = {("POST", "/api/app/1/pairing/{pairing_id}/key"), ("POST", "/api/app/1/pairing/code"),
        ("POST", "/api/app/1/devices"), ("DELETE", "/api/app/1/device")}
_HANDLERS: dict[tuple[str, str], Any] = {
    (method, route.path): route.endpoint for route in _module.routes for method in getattr(route, "methods", ())
}


def _pair_in(body: KeyIn | None, secret: str | None = None, code: str | None = None,
             verifier: str | None = None) -> geraete_api.NexgeraetePairIn:
    given = body or KeyIn()
    return geraete_api.NexgeraetePairIn(secret=given.secret or secret, code=code, verifier=verifier,
                                        device_name=given.device_name, device_kind=given.device_kind,
                                        device=given.device or None)


@router.post("/pairing/{pairing_id}/key", response_model=KeyOut, summary="Pick the device key up with the QR code")
def pickup_by_secret(
    pairing_id: str,
    request: Request,
    data: GeraeteData,
    body: KeyIn | None = None,
    secret: Annotated[str | None, Header(alias="X-Pairing-Secret", max_length=200)] = None,
) -> Response:
    """Unknown, wrong, expired and used answer the same (404 ``app_pairing_unknown``)."""
    handler = _HANDLERS[("POST", "/api/app/1/pairing/{pairing_id}/key")]
    return handler(pairing_id=pairing_id, request=request, data=data, body=_pair_in(body, secret))  # type: ignore[no-any-return]


@router.post("/pairing/code", response_model=KeyOut, summary="Pick the device key up with the short code")
def pickup_by_code(body: CodeIn, request: Request, data: GeraeteData) -> Response:
    handler = _HANDLERS[("POST", "/api/app/1/pairing/code")]
    return handler(request=request, data=data, body=_pair_in(body, code=body.code, verifier=body.verifier))  # type: ignore[no-any-return]


# --- Who am I -----------------------------------------------------------------------------------------------------


class MeAccount(BaseModel):
    id: int
    name: str
    username: str
    operator: bool
    #: When the own profile picture was set (ISO 8601), "" without one: the stamp of ``GET avatars/{id}?v=`` (1.18.0).
    avatar: str = ""


class MeDevice(BaseModel):
    id: int
    name: str


class FolderLook(BaseModel):
    #: The folder within the space, without the space's name (``Recipes/Baking``).
    path: str
    #: ``#rrggbb`` or None. A colour holds for the folder and what lies in it, unless a folder below has one of its own.
    color: str | None = None
    #: A symbol's lucide name of the kit's catalogue (``house``) or None, for an app that says ``X-Nex-Symbols: lucide``
    #: (``lucide_symbols``, 1.22.0); for any other ``l:<name>`` as before. It holds for the folder itself only.
    icon: str | None = None


class SpaceOut(BaseModel):
    id: int
    name: str
    #: ``read``, ``write`` or ``manage``.
    role: str
    #: ``#rrggbb`` or None.
    color: str | None = None
    #: A symbol's name or None, as ``FolderLook.icon``.
    icon: str | None = None
    #: The space's managers leave the attachment folders out of the folder listings (issue #17).
    hide_attachments: bool = False
    #: Where the space keeps its daily notes and how it names them, as the managers set it (``/api/spaces/{name}/
    #: options``): the folder in the space ("" for its top), the name's pattern (``dayname``: ``YYYY-MM-DD``,
    #: ``YYYY/MM/YYYY-MM-DD``), the note a new daily note is made from ("" for none, a path in the space) and the
    #: templates' folder. The app makes daily notes offline the way ``POST /api/daily`` does.
    daily_folder: str = spaceopts.DEFAULTS["daily_folder"]
    daily_format: str = spaceopts.DEFAULTS["daily_format"]
    daily_template: str = ""
    template_folder: str = spaceopts.DEFAULTS["template_folder"]
    #: The symbols and colours of its folders as the web shows them in the sidebar and on the map (1.18.0), sorted by
    #: path; folders without a look of their own are not listed.
    folders: list[FolderLook] = []


class MeOut(BaseModel):
    version: str
    account: MeAccount
    device: MeDevice
    spaces: list[SpaceOut]
    features: list[str]
    #: What the operator calls the attachment folders, and how files put into them are named: ``pasted_name`` for a
    #: picture without a name of its own, ``uploaded_name`` for any other file (``services/attachments``). The app
    #: names its uploads itself, offline too, and follows these.
    attachment_folder: str = "Attachments"
    pasted_name: str = attachments.PASTED_DEFAULT
    uploaded_name: str = attachments.UPLOADED_DEFAULT


def _spaces(found: Caller, request: Request) -> list[SpaceOut]:
    # The symbols as lucide names for an app that reads them, else as the app of before 1.22.0 knows them.
    icon = (lambda name: name) if symbols.speaks_lucide(request.headers) else symbols.to_old_app
    listed = vault_routes.spaces(found.account)
    with SessionLocal() as db:
        seen = looks.of_spaces(db, {space.id for space in listed})
        found = everyday.all_options(db, {space.id for space in listed})
    options = {space_id: opts for space_id, (_name, opts) in found.items()}
    out = []
    for space in listed:
        looks_here = seen.get(space.name, {})
        look = looks_here.get("", {})
        folders = [FolderLook(path=path, color=value.get("color"), icon=icon(value.get("icon")))
                   for path, value in sorted(looks_here.items()) if path]
        opts = options.get(space.id, spaceopts.DEFAULTS)
        out.append(SpaceOut(
            # ``write`` as 1.19.0 said it: the published app decodes read/write/manage, anything else as read.
            id=space.id, name=space.name, role=rights.former_role(space.role) or space.role, color=look.get("color"),
            icon=icon(look.get("icon")),
            hide_attachments=space.hide_attachments, daily_folder=opts["daily_folder"],
            daily_format=opts["daily_format"] or spaceopts.DEFAULTS["daily_format"],
            daily_template=opts["daily_template"], template_folder=opts["template_folder"], folders=folders,
        ))
    return out


@router.get("/me", response_model=MeOut, summary="The account, this device, the spaces it reads, what is offered")
def me(found: Device, request: Request) -> MeOut:
    account = found.account
    return MeOut(
        version=__version__,
        account=MeAccount(id=account.id, name=account.display_name or account.name, username=account.name,
                          operator=account.role == OPERATOR,
                          avatar=account.avatar_at.isoformat() if account.avatar_at else ""),
        device=MeDevice(id=found.device_id, name=found.device_name),
        spaces=_spaces(found, request),
        features=FEATURES,
        attachment_folder=attachments.folder_name(),
        pasted_name=attachments.pasted_pattern(),
        uploaded_name=attachments.uploaded_pattern(),
    )


@router.get("/avatars/{account_id}", response_model=None, summary="A profile picture, for those who may see it")
def avatar(account_id: int, found: Device) -> Response:
    """The browser's picture (``GET /api/avatars/{id}``) for a device (1.18.0). Since 1.20.0 the picture of every
    account that is not blocked or deleted, as in the browser: the dialog "Share" offers every account of the server
    with its picture (the shared module teilen, ``sharing/people``); until then only the own one, those of the people
    the account shares a space with, and every one for the operator (``avatars.may_see``, which still holds for a
    blocked or deleted account). None is 404. The address carries ``?v=<avatar>``, so a new picture is a new address
    and the old one may be kept long."""
    with SessionLocal() as db:
        row = db.get(AccountRow, account_id)
        if row is None or (account_out(row) and not avatars.may_see(db, found.account, account_id)):
            raise error("not_found", "Not found.", 404)
        picture = row.avatar
    if not picture:
        raise error("not_found", "Not found.", 404)
    return Response(picture, media_type="image/webp", headers={"Cache-Control": "private, max-age=31536000, immutable",
                                                               "X-Content-Type-Options": "nosniff"})


class AtlasGroupOut(BaseModel):
    key: str
    #: The key of the group it lies in, ``None`` right below the space.
    parent: str | None
    #: ``tag``, ``untagged``, ``topic``, ``unsorted`` or ``recent``.
    kind: str
    #: The tag (``herbs/kitchen``) or the topic's words; empty for ``untagged`` and ``unsorted``.
    name: str
    #: The palette slot of its top group, ``-1`` for grey.
    slot: int


class AtlasPlaceOut(BaseModel):
    path: str
    #: The key of its group; a note the answer does not name lies loose in the space.
    group: str


class AtlasOut(BaseModel):
    space: str
    cloud: str
    #: ``building`` while the topics are worked out: ask again in a few seconds.
    status: str
    groups: list[AtlasGroupOut]
    notes: list[AtlasPlaceOut]


@router.get("/atlas", response_model=AtlasOut, summary="The atlas groups by tags or topics, as in the browser")
def atlas_groups(
    found: Device,
    space: Annotated[str, Query(min_length=1, max_length=255)],
    cloud: Annotated[str, Query(pattern="^(tags|topics)$")],
) -> AtlasOut:
    """The map of one space by tags or topics (1.19.0): the browser's groups (``services.atlas.grouping``) and each
    note's group by its path. Folders the app reads from its own copy; the links and sizes too, so only this comes
    from here. A space the device may not read answers like one that does not exist."""
    with SessionLocal() as db:
        space_id = db.scalar(select(Space.id).where(Space.folder == space)) if "/" not in space else None
        if space_id is None or not rights.at_least(rights.role_in(db, found.account, space_id), READ):
            raise error("not_found", "Not found.", 404)
        status, groups, placed = atlas.grouping(db, space_id, space, cloud)
        where = dict(db.execute(select(File.id, File.path).where(
            File.space_id == space_id, File.is_note.is_(True), File.deleted_at.is_(None))).all())
    return AtlasOut(
        space=space, cloud=cloud, status=status,
        groups=[AtlasGroupOut(key=key, parent=parent, kind=kind, name=name, slot=slot)
                for key, parent, kind, name, slot in groups],
        notes=[AtlasPlaceOut(path=where[file_id], group=key) for file_id, key in sorted(placed.items())
               if file_id in where and key],
    )


@router.delete("/device", status_code=204, summary="Disconnect this device")
def forget_device(found: Device, data: GeraeteData) -> None:
    nexgeraete.devices.disconnect(data, CONFIG, found.account.id, found.device_id)


@router.post("/devices", response_model=KeyOut, summary="A key of its own for another device of this account")
def bring_in_device(request: Request, _found: Device, checked: Checked, data: GeraeteData,
                    body: KeyIn | None = None) -> Response:
    """The owner's iPad takes the iPhone's connection from iCloud and comes in under its own name with it
    (``pairing.sibling`` of the module: at most five an hour, counted in the database). The answer is that of a
    pairing."""
    handler = _HANDLERS[("POST", "/api/app/1/devices")]
    return handler(request=request, found=checked, data=data, body=_pair_in(body))  # type: ignore[no-any-return]


# --- Fetching -----------------------------------------------------------------------------------------------------


class ItemOut(BaseModel):
    id: int
    #: The space's name, the first part of ``path``.
    space: str
    path: str
    #: ``note`` or ``file``.
    kind: str
    hash: str
    size: int
    mtime: datetime
    #: In the trash, or gone from the disk.
    deleted: bool


class ChangesOut(BaseModel):
    cursor: int
    more: bool
    spaces: list[SpaceOut]
    items: list[ItemOut]


@router.get("/changes", response_model=ChangesOut, summary="What changed since a cursor; 0 is the whole vault")
def changes(
    found: Device,
    request: Request,
    since: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=1000)] = 500,
) -> ChangesOut:
    _not_scanning()
    spaces = _spaces(found, request)
    readable = readable_spaces(found.account)
    with SessionLocal() as db:
        # ``last`` first: everything numbered up to it is committed, so nothing below it can still come.
        last, oldest = cursor.state(db.connection())
        # In the middle of the whole list the device knows everything since the list began, not only since this page.
        began = cursor.lists.began(found.device_id, since) if since else last
        if since and (since > last or max(since, began or 0) < oldest):
            raise error("cursor_expired", "The cursor is older than what the server still knows.", 410)
        names = dict(db.execute(select(Space.id, Space.folder)).all())
        rows = db.execute(
            select(File.id, File.space_id, File.path, File.is_note, File.hash, File.size, File.mtime_ns,
                   File.deleted_at, File.cursor)
            .where(File.cursor > since, File.cursor <= last, File.space_id.in_(readable),
                   *([File.deleted_at.is_(None)] if since == 0 else []))
            .order_by(File.cursor).limit(limit + 1)
        ).all()
        found_items: list[tuple[int, ItemOut]] = [
            (row.cursor, ItemOut(id=row.id, space=names.get(row.space_id, paths.space_of(row.path)), path=row.path,
                                 kind="note" if row.is_note else "file", hash=row.hash, size=row.size,
                                 mtime=_moment(row.mtime_ns), deleted=row.deleted_at is not None))
            for row in rows
        ]
        if since:
            # Rows that went without the trash, told as deleted.
            for row in db.execute(
                select(GoneFile).where(GoneFile.cursor > since, GoneFile.cursor <= last,
                                       GoneFile.space_id.in_(readable)).order_by(GoneFile.cursor).limit(limit + 1)
            ).scalars():
                found_items.append((row.cursor, ItemOut(
                    id=row.file_id, space=names.get(row.space_id, paths.space_of(row.path)), path=row.path,
                    kind="note" if paths.is_note(row.path) else "file", hash="", size=0, mtime=row.gone_at,
                    deleted=True)))
    found_items.sort(key=lambda pair: pair[0])
    more = len(found_items) > limit
    page = found_items[:limit]
    if more and began is not None:
        cursor.lists.remember(found.device_id, page[-1][0], began)
    # Of one id only the newest state, should a row and an entry of the gone ever meet on one page.
    newest: dict[int, int] = {}
    for position, (_number, item) in enumerate(page):
        newest[item.id] = position
    items = [item for position, (_number, item) in enumerate(page) if newest[item.id] == position]
    return ChangesOut(cursor=page[-1][0] if more else last, more=more, spaces=spaces, items=items)


class CursorOut(BaseModel):
    cursor: int


def _last() -> int:
    with SessionLocal() as db:
        return cursor.state(db.connection())[0]


@router.get("/wait", response_model=CursorOut, summary="Wait up to 25 s for the cursor to grow")
async def wait(found: Device, cursor_: Annotated[int, Query(alias="cursor", ge=0)]) -> CursorOut:
    _not_scanning()
    deadline = time.monotonic() + WAIT_SECONDS
    seen = cursor.moved
    asked = time.monotonic()
    current = await run_in_threadpool(_last)
    while current <= cursor_ and time.monotonic() < deadline:
        await asyncio.sleep(WAIT_STEP)
        if cursor.moved != seen or time.monotonic() - asked >= WAIT_DB_EVERY:
            seen = cursor.moved
            asked = time.monotonic()
            current = await run_in_threadpool(_last)
    return CursorOut(cursor=max(cursor_, current))


class FetchIn(BaseModel):
    ids: list[int] = Field(max_length=FETCH_IDS)


class NoteOut(BaseModel):
    id: int
    path: str
    hash: str
    text: str


class FetchOut(BaseModel):
    notes: list[NoteOut]
    #: Did not fit into this answer: ask again.
    missing: list[int]


def _remember(device_id: int, bases: list[tuple[int, str, bytes]]) -> None:
    """The device's base of each note: the newest it got or wrote, one per note."""
    if not bases:
        return
    now = utcnow()
    with SessionLocal() as db:
        for file_id, hashed, data in bases:
            statement = sqlite_insert(DeviceBase).values(device_id=device_id, file_id=file_id, hash=hashed,
                                                         content=zlib.compress(data, 6), updated_at=now)
            db.execute(statement.on_conflict_do_update(
                index_elements=[DeviceBase.device_id, DeviceBase.file_id],
                set_={"hash": statement.excluded.hash, "content": statement.excluded.content,
                      "updated_at": statement.excluded.updated_at},
            ))
        db.commit()


@router.post("/fetch", response_model=FetchOut, summary="The texts of notes, up to 200 and 20 MB at a time")
def fetch(body: FetchIn, found: Device) -> FetchOut:
    """An id that is no note, is in the trash or may not be read is in neither list: it does not exist."""
    _not_scanning()
    readable = readable_spaces(found.account)
    wanted = list(dict.fromkeys(body.ids))
    with SessionLocal() as db:
        rows = {row.id: row for row in db.execute(
            select(File.id, File.path, File.space_id, File.size, File.is_note, File.deleted_at)
            .where(File.id.in_(wanted))
        )}
    notes: list[NoteOut] = []
    missing: list[int] = []
    bases: list[tuple[int, str, bytes]] = []
    total = 0
    for file_id in wanted:
        row = rows.get(file_id)
        if row is None or row.deleted_at is not None or not row.is_note or row.space_id not in readable:
            continue
        if notes and total + row.size > FETCH_BYTES:
            missing.append(file_id)
            continue
        try:
            data = paths.vault_root().joinpath(*row.path.split("/")).read_bytes()
        except OSError:
            continue
        if notes and total + len(data) > FETCH_BYTES:
            missing.append(file_id)
            continue
        hashed = index.digest(data)
        notes.append(NoteOut(id=file_id, path=row.path, hash=hashed, text=data.decode("utf-8", errors="replace")))
        bases.append((file_id, hashed, data))
        total += len(data)
    _remember(found.device_id, bases)
    return FetchOut(notes=notes, missing=missing)


def _readable_row(found: Caller, file_id: int, *, trashed: bool = False) -> File:
    with SessionLocal() as db:
        row = db.get(File, file_id)
        if row is None or (row.deleted_at is not None and not trashed) or not rights.at_least(
            rights.role_in(db, found.account, row.space_id), READ
        ):
            raise error("not_found", "Not found.", 404)
        db.expunge(row)
    return row


@router.get("/files/{file_id}", response_model=None, summary="A file as it is on disk; ETag is its hash, Range works",
            responses={200: {"content": {"application/octet-stream": {}}}})
def file(file_id: int, request: Request, found: Device) -> Response:
    _not_scanning()
    row = _readable_row(found, file_id)
    try:
        full = paths.resolve(row.path)
    except paths.PathError as exc:
        raise error("not_found", "Not found.", 404) from exc
    if not full.is_file():
        raise error("not_found", "Not found.", 404)
    tag = f'"{row.hash}"'
    headers = {"ETag": tag, "Cache-Control": "private, no-cache", "Content-Security-Policy": FILE_POLICY}
    if request.headers.get("if-none-match") == tag:
        return Response(status_code=304, headers=headers)
    media_type = mimetypes.guess_type(full.name)[0] or "application/octet-stream"
    return FileResponse(full, media_type=media_type, headers=headers, filename=full.name,
                        content_disposition_type="attachment")


class BaseOut(BaseModel):
    hash: str
    text: str


@router.get("/notes/{file_id}/base", response_model=BaseOut,
            summary="A note's state with this hash: this device's base first, else from the versions")
def base(file_id: int, found: Device, hash_: Annotated[str, Query(alias="hash", pattern=r"^[0-9a-f]{64}$")]) -> BaseOut:
    _not_scanning()
    _readable_row(found, file_id, trashed=True)
    with SessionLocal() as db:
        content = db.scalar(select(DeviceBase.content).where(
            DeviceBase.device_id == found.device_id, DeviceBase.file_id == file_id, DeviceBase.hash == hash_))
        if content is None:
            content = db.scalar(select(Version.content).where(Version.file_id == file_id, Version.hash == hash_)
                                .order_by(Version.updated_at.desc(), Version.id.desc()).limit(1))
    if content is None:
        raise error("not_found", "Not found.", 404)
    return BaseOut(hash=hash_, text=zlib.decompress(content).decode("utf-8", errors="replace"))


# --- Sending ------------------------------------------------------------------------------------------------------

OpId = Annotated[str, Field(min_length=1, max_length=64)]
Hash = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
PathField = Annotated[str, Field(min_length=1, max_length=paths.MAX_PATH_CHARS)]


class CreateOp(BaseModel):
    type: Literal["create"]
    op_id: OpId
    space: str = Field(min_length=1, max_length=255)
    path: PathField
    text: str


class UpdateOp(BaseModel):
    type: Literal["update"]
    op_id: OpId
    id: int
    base_hash: Hash
    text: str


class MoveOp(BaseModel):
    type: Literal["move"]
    op_id: OpId
    id: int
    path: PathField


class DeleteOp(BaseModel):
    type: Literal["delete"]
    op_id: OpId
    id: int
    base_hash: Hash


class RestoreOp(BaseModel):
    type: Literal["restore"]
    op_id: OpId
    id: int


Op = Annotated[CreateOp | UpdateOp | MoveOp | DeleteOp | RestoreOp, Field(discriminator="type")]


class BatchIn(BaseModel):
    ops: list[Op] = Field(max_length=BATCH_OPS)


class ResultOut(BaseModel):
    op_id: str
    ok: bool
    #: Why it failed: ``exists``, ``stale``, ``in_trash``, ``forbidden``, ``too_large``, ``bad_path``,
    #: ``across_spaces``, ``not_found`` or ``skipped`` (an earlier operation on the same id failed).
    code: str | None = None
    id: int | None = None
    path: str | None = None
    hash: str | None = None
    #: ``move``: the notes whose links into the moved note were rewritten.
    touched: list[int] | None = None


class BatchOut(BaseModel):
    results: list[ResultOut]
    cursor: int


class OpFailed(Exception):
    def __init__(self, code: str, **values: Any) -> None:
        super().__init__(code)
        self.code = code
        self.values = values


def _from_vault(exc: VaultError) -> OpFailed:
    if exc.code in BAD_PATH:
        return OpFailed("bad_path")
    if exc.code == "move_across_spaces":
        return OpFailed("across_spaces")
    if exc.code == "quota_exceeded":
        # The account's space is full: for the app the file is too large to take.
        return OpFailed("too_large")
    return OpFailed(exc.code, **{key: value for key, value in exc.values.items() if key in ("id", "hash", "path")})


def _row_for(found: Caller, file_id: int, need: str) -> File:
    """The row behind an id with the right ``need`` in its space; in the trash too."""
    with SessionLocal() as db:
        row = db.get(File, file_id)
        role = rights.role_in(db, found.account, row.space_id) if row is not None else None
        if row is None or not rights.at_least(role, READ):
            raise OpFailed("not_found")
        if not rights.at_least(role, need):
            raise OpFailed("forbidden")
        db.expunge(row)
    return row


def _text(text: str) -> bytes:
    data = text.encode("utf-8")
    if len(data) > MAX_TEXT:
        raise OpFailed("too_large")
    return data


def _create(found: Caller, op: CreateOp) -> dict[str, Any]:
    try:
        rel = paths.parse(op.path)
    except paths.PathError as exc:
        raise OpFailed("bad_path") from exc
    if "/" not in rel or paths.space_of(rel) != op.space or not paths.is_note(rel):
        raise OpFailed("bad_path")
    with SessionLocal() as db:
        try:
            rights.check(db, found.account, rel, WRITE)
        except rights.RightsError as exc:
            raise OpFailed(exc.code) from exc
    data = _text(op.text)
    try:
        made = vault.create_at(rel, data, actor=_actor(found), source=index.APP)
    except VaultError as exc:
        if exc.code == "exists" and exc.values.get("id") is not None and exc.values.get("hash") == index.digest(data):
            # The same note made twice (an answer lost on the way): that is a success.
            row = _row_for(found, int(exc.values["id"]), READ)
            _remember(found.device_id, [(row.id, row.hash, data)])
            return {"id": row.id, "path": row.path, "hash": row.hash}
        raise _from_vault(exc) from exc
    _remember(found.device_id, [(made.id, made.hash, data)])
    return {"id": made.id, "path": made.path, "hash": made.hash}


def _update(found: Caller, op: UpdateOp) -> dict[str, Any]:
    row = _row_for(found, op.id, WRITE)
    if row.deleted_at is not None:
        raise OpFailed("in_trash")
    if not paths.is_note(row.path) and not paths.is_canvas(row.path):
        raise OpFailed("forbidden")
    data = _text(op.text)
    try:
        saved = vault.save(row.path, data, base_hash=op.base_hash, actor=_actor(found), source=index.APP,
                           strict=True)
    except VaultError as exc:
        raise _from_vault(exc) from exc
    _remember(found.device_id, [(row.id, saved.file.hash, data)])
    return {"hash": saved.file.hash}


def _move(found: Caller, op: MoveOp) -> dict[str, Any]:
    row = _row_for(found, op.id, WRITE)
    if row.deleted_at is not None:
        raise OpFailed("in_trash")
    try:
        destination = paths.parse(op.path)
    except paths.PathError as exc:
        raise OpFailed("bad_path") from exc
    if "/" not in destination:
        raise OpFailed("bad_path")
    if paths.space_of(destination) != paths.space_of(row.path):
        raise OpFailed("across_spaces")
    if destination == row.path:
        return {"path": row.path, "touched": []}
    try:
        moved = vault.move(row.path, destination, actor=_actor(found), ignore_locks=True)
    except VaultError as exc:
        raise _from_vault(exc) from exc
    readable = readable_spaces(found.account)
    # Other notes only, and only those it may read: a note elsewhere is none of its business.
    touched = [note_id for note_id, space_id in zip(moved.rewritten_ids, moved.rewritten_spaces, strict=True)
               if space_id in readable and note_id != row.id]
    return {"path": moved.path, "touched": list(dict.fromkeys(touched))}


def _delete(found: Caller, op: DeleteOp) -> dict[str, Any]:
    row = _row_for(found, op.id, WRITE)
    if row.deleted_at is not None:
        return {}
    try:
        vault.delete_path(row.path, actor=_actor(found), ignore_locks=True, base_hash=op.base_hash)
    except VaultError as exc:
        raise _from_vault(exc) from exc
    return {}


def _restore(found: Caller, op: RestoreOp) -> dict[str, Any]:
    row = _row_for(found, op.id, WRITE)
    if row.deleted_at is None:
        return {"path": row.path}
    try:
        restored = vault.restore_trash(f"f-{row.id}", actor=_actor(found))
    except VaultError as exc:
        raise _from_vault(exc) from exc
    if not restored:
        raise OpFailed("not_found")
    return {"path": restored[0]}


RUN = {"create": _create, "update": _update, "move": _move, "delete": _delete, "restore": _restore}


def _stored(device_id: int, op_id: str) -> dict[str, Any] | None:
    with SessionLocal() as db:
        return db.scalar(select(AppOp.result).where(AppOp.device_id == device_id, AppOp.op_id == op_id))


def _store(device_id: int, result: dict[str, Any]) -> None:
    with SessionLocal() as db:
        db.execute(sqlite_insert(AppOp).values(device_id=device_id, op_id=result["op_id"], result=result,
                                               created_at=utcnow()).on_conflict_do_nothing())
        db.commit()


class _OneAtATime:
    """The same ``op_id`` twice at once (the app retries after a timeout while the first request still runs): the
    second waits for the first and then finds its answer. One process serves nexlore (``index.guard`` too). Entered
    in one thread and left in another is fine: it is a plain lock."""

    #: The ``op_id``s running right now, each with its lock and how many requests hold or wait for it.
    running: ClassVar[dict[tuple[int, str], list[Any]]] = {}
    guard: ClassVar[threading.Lock] = threading.Lock()

    def __init__(self, device_id: int, op_id: str) -> None:
        self.key = (device_id, op_id)

    def __enter__(self) -> None:
        with self.guard:
            self.entry = self.running.setdefault(self.key, [threading.Lock(), 0])
            self.entry[1] += 1
        self.entry[0].acquire()

    def __exit__(self, *_exc: object) -> None:
        self.entry[0].release()
        with self.guard:
            self.entry[1] -= 1
            if not self.entry[1]:
                del self.running[self.key]


def _forget_old_ops() -> None:
    with SessionLocal() as db:
        db.execute(delete(AppOp).where(AppOp.created_at < utcnow() - timedelta(days=OP_DAYS)))
        db.commit()


def _run(found: Caller, op: Any) -> dict[str, Any]:
    try:
        done = RUN[op.type](found, op)
    except OpFailed as exc:
        return {"op_id": op.op_id, "ok": False, "code": exc.code, **exc.values}
    return {"op_id": op.op_id, "ok": True, **done}


@router.post("/batch", response_model=BatchOut, response_model_exclude_none=True,
             summary="Changes from the app, in order; each answered on its own")
def batch(body: BatchIn, found: Device) -> BatchOut:
    """A failed operation holds up only later ones on the same id (``skipped``), so that each note keeps its order.
    The same ``op_id`` again gets the answer it got, and nothing happens twice; a skipped one decided nothing and is
    not kept."""
    _not_scanning()
    _forget_old_ops()
    failed: set[int] = set()
    results: list[dict[str, Any]] = []
    for op in body.ops:
        target = getattr(op, "id", None)
        with _OneAtATime(found.device_id, op.op_id):
            result = _stored(found.device_id, op.op_id)
            if result is None:
                if target is not None and target in failed:
                    result = {"op_id": op.op_id, "ok": False, "code": "skipped"}
                else:
                    result = _run(found, op)
                    _store(found.device_id, result)
        if not result["ok"] and target is not None:
            failed.add(target)
        results.append(result)
    logger.info("App batch device_id=%s ops=%s failed=%s", found.device_id, len(results),
                sum(1 for result in results if not result["ok"]))
    return BatchOut(results=[ResultOut(**result) for result in results], cursor=_last())


@router.post("/files", response_model=ResultOut, response_model_exclude_none=True,
             summary="Upload a file; answered like a create")
async def upload(
    found: Device,
    space: Annotated[str, Form(min_length=1, max_length=255)],
    path: Annotated[str, Form(min_length=1, max_length=paths.MAX_PATH_CHARS)],
    op_id: Annotated[str, Form(min_length=1, max_length=64)],
    file: UploadFile,
) -> ResultOut:
    """The same file in the space already: its id, nothing stored twice. A name taken by another file: the upload
    gets the next free name beside it, both stay (attachments are never merged)."""
    _not_scanning()
    running = _OneAtATime(found.device_id, op_id)
    # Waiting for the same upload still running takes a thread, not the event loop.
    await run_in_threadpool(running.__enter__)
    try:
        stored = await run_in_threadpool(_stored, found.device_id, op_id)
        if stored is not None:
            return ResultOut(**stored)
        try:
            result = {"op_id": op_id, "ok": True, **await _upload(found, space, path, file)}
        except OpFailed as exc:
            result = {"op_id": op_id, "ok": False, "code": exc.code, **exc.values}
        await run_in_threadpool(_store, found.device_id, result)
        return ResultOut(**result)
    finally:
        running.__exit__(None, None, None)


async def _upload(found: Caller, space: str, path: str, file: UploadFile) -> dict[str, Any]:
    try:
        rel = paths.parse(path)
    except paths.PathError as exc:
        raise OpFailed("bad_path") from exc
    if rel.count("/") < 1 or paths.space_of(rel) != space:
        raise OpFailed("bad_path")
    folder, name = posixpath.split(rel)

    def plan() -> attachments.Plan:
        with SessionLocal() as db:
            try:
                rights.check(db, found.account, rel, WRITE)
            except rights.RightsError as exc:
                raise OpFailed(exc.code) from exc
        try:
            if "/" in folder:
                parent = space
                for part in folder.split("/")[1:]:
                    parent = vault.create_folder(parent, part, existing_ok=True)
            return attachments.plan(note=None, folder=folder, name=name, pasted=False, actor=_actor(found))
        except VaultError as exc:
            raise _from_vault(exc) from exc

    upload_plan = await run_in_threadpool(plan)
    received = attachments.temporary(upload_plan)
    size = 0
    try:
        async with await anyio.open_file(received, "wb") as handle:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                attachments.check_size(upload_plan, size)
                await handle.write(chunk)
            await handle.flush()
            await anyio.to_thread.run_sync(os.fsync, handle.wrapped.fileno())
        if not size:
            raise OpFailed("empty")
        stored = await run_in_threadpool(attachments.finish, upload_plan, received, size, _actor(found))
    except VaultError as exc:
        raise _from_vault(exc) from exc
    finally:
        received.unlink(missing_ok=True)
    kept = stored.original or stored.path
    with SessionLocal() as db:
        row = db.scalar(select(File).where(File.path == kept, File.deleted_at.is_(None)))
        if row is None:
            raise OpFailed("not_found")
        return {"id": row.id, "path": row.path, "hash": row.hash}


#: The module's routes new in 1.17.0, for apps on the module (``X-Nex-App``): ``GET devices``, ``DELETE devices/{id}``,
#: ``PATCH device``, ``PUT``/``DELETE push``, ``GET``/``PUT push/kinds``. Their shapes are the module's promise, kept by
#: its contract (``tests/nexgeraete``); they stay out of the description and of ``PROMISED``, whose imprint holds the
#: answers the published app reads.
module_router = APIRouter(dependencies=[Depends(_rate)])
for _route in _module.routes:
    _methods = set(getattr(_route, "methods", ()))
    if not _methods or any((method, _route.path) in _OWN for method in _methods):
        continue
    module_router.add_api_route(_route.path, _route.endpoint, methods=sorted(_methods), response_model=None,  # type: ignore[attr-defined]
                                status_code=_route.status_code, summary=_route.summary,  # type: ignore[attr-defined]
                                include_in_schema=False, tags=["app"])


#: Every address of the promise. A new one is added here; none is ever taken away (``/api/app/2`` instead).
PROMISED = (
    "/api/app/1/atlas",
    "/api/app/1/avatars/{account_id}",
    "/api/app/1/batch",
    "/api/app/1/changes",
    "/api/app/1/device",
    "/api/app/1/devices",
    "/api/app/1/fetch",
    "/api/app/1/files",
    "/api/app/1/files/{file_id}",
    "/api/app/1/me",
    "/api/app/1/notes/{file_id}/base",
    "/api/app/1/pairing/code",
    "/api/app/1/pairing/{pairing_id}/key",
    "/api/app/1/wait",
)
