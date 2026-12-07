"""Designs from nexdesign in pages over HTTP ("Einfügen › Design", verbinden 0.5.0, ``services/designs.py``): whether
nexdesign is connected, the search of the dialog with the small picture of each design, and putting a design into a
page or taking a new picture of one ("Auffrischen"). The page's text is written by the editor, as after an upload."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Query
from fastapi import Path as PathParam
from fastapi.responses import Response
from pydantic import BaseModel, Field

from ..deps import Account, DbSession, need
from ..models import WRITE
from ..services import designs, paths
from ..services.designs import DesignsError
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
