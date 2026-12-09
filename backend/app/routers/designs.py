"""Designs from nexdesign in pages over HTTP ("Einfügen › Design", verbinden 0.5.0, ``services/designs.py``): whether
nexdesign is connected, the search of the dialog with the small picture of each design, and putting a design into a
page or taking a new picture of one ("Auffrischen"). The page's text is written by the editor, as after an upload."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from fastapi import Path as PathParam
from fastapi.responses import Response
from pydantic import BaseModel, Field

from ..deps import Account, DbSession, need
from ..models import WRITE
from ..services import designs, paths
from ..services.designs import DesignsError
from . import app1
from .vault import ActorDep

router = APIRouter(prefix="/api/nexdesign", tags=["designs"])

DesignId = Annotated[str, PathParam(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]


class DesignsStatus(BaseModel):
    connected: bool


class FoundDesign(BaseModel):
    id: str
    name: str
    updated: str | None


class FoundDesigns(BaseModel):
    designs: list[FoundDesign]
    #: More designs hold the words than the list shows.
    more: bool


@router.get("/status", response_model=DesignsStatus, summary="Whether nexdesign is connected to the account")
def status(account: Account, db: DbSession) -> DesignsStatus:
    return DesignsStatus(connected=designs.connection(db, account.id) is not None)


@router.get("/designs", response_model=FoundDesigns, summary="The designs in nexdesign the connection may read")
def search(account: Account, db: DbSession, q: Annotated[str, Query(max_length=200)] = "") -> Any:
    """By words; without, the ones changed last."""
    try:
        return designs.search(db, account.id, q)
    except DesignsError as exc:
        raise exc.http() from None


@router.get("/designs/{design_id}/picture", response_class=Response,
            summary="The small picture of a design's first page, for the dialog")
def picture(design_id: DesignId, account: Account, db: DbSession) -> Response:
    """A JPEG (checked to be one); kept by the browser for a few minutes, never by nexlore."""
    try:
        raw, _answer = designs.picture(db, account.id, design_id)
    except DesignsError as exc:
        raise exc.http() from None
    return Response(raw, media_type="image/jpeg",
                    headers={"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff"})


class DesignIn(BaseModel):
    #: The page the design goes into (or is in).
    note: str = Field(min_length=1, max_length=paths.MAX_PATH_CHARS)
    #: The design's id in nexdesign, as the search gave it.
    design: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    #: "Auffrischen": the link of the design in the page, whose picture is taken anew.
    href: str | None = Field(default=None, max_length=2000)


class DesignPlaced(BaseModel):
    #: The picture's embed for the page (``![[Summer party.jpg]]``).
    embed: str
    #: The picture's path in the vault.
    path: str
    #: The design's name, the words of the link.
    name: str
    #: The link to the design in nexdesign, with the moment of the picture in its fragment.
    href: str


@router.post("/designs", response_model=DesignPlaced, summary="Put a design into a page, or take a new picture of one")
def place(body: DesignIn, account: Account, who: ActorDep, db: DbSession) -> DesignPlaced:
    note = need(account, body.note, WRITE)
    try:
        made = designs.place(db, account.id, who, note, body.design, body.href)
    except DesignsError as exc:
        raise exc.http() from None
    return DesignPlaced(embed=made.embed, path=made.path, name=made.name, href=made.href)


# --- The iPhone app: the same under ``/api/app/1/designs`` with the device's key ----------------------------------
#
# Named by ``hello.features`` and ``me.features`` ``designs`` (1.24.1). Connecting stays in the browser (Mein Konto ›
# Verbindungen); the app asks, finds, shows the small pictures and puts a design in or takes a new picture of it over
# the connection of the device's account, with the rights of a browser session of that account. These stay out of
# the description of ``/api/app/1`` like the routes of the shared modules beside them (``test_app1_contract``).
# The page itself the app writes on its copy and sends it as any change; the picture it fetches at ``files/{id}``.


class AppDesignPlaced(DesignPlaced):
    #: The picture's id, for ``GET /api/app/1/files/{id}``.
    file: int | None = None


def app_router() -> APIRouter:
    out = APIRouter(prefix="/api/app/1/designs", tags=["app"], include_in_schema=False,
                    dependencies=[Depends(app1.rate)])

    @out.get("/status", response_model=DesignsStatus)
    def app_status(found: app1.Device, db: DbSession) -> DesignsStatus:
        return DesignsStatus(connected=designs.connection(db, found.account.id) is not None)

    @out.get("", response_model=FoundDesigns)
    def app_search(found: app1.Device, db: DbSession, q: Annotated[str, Query(max_length=200)] = "") -> Any:
        try:
            return designs.search(db, found.account.id, q)
        except DesignsError as exc:
            raise exc.http() from None

    @out.get("/{design_id}/picture", response_class=Response)
    def app_picture(design_id: DesignId, found: app1.Device, db: DbSession) -> Response:
        try:
            raw, _answer = designs.picture(db, found.account.id, design_id)
        except DesignsError as exc:
            raise exc.http() from None
        return Response(raw, media_type="image/jpeg",
                        headers={"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff"})

    @out.post("", response_model=AppDesignPlaced)
    def app_place(body: DesignIn, found: app1.Device, db: DbSession) -> AppDesignPlaced:
        note = need(found.account, body.note, WRITE)
        try:
            made = designs.place(db, found.account.id, app1._actor(found), note, body.design, body.href)
        except DesignsError as exc:
            raise exc.http() from None
        return AppDesignPlaced(embed=made.embed, path=made.path, name=made.name, href=made.href, file=made.file_id)

    return out
