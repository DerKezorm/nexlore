"""Designs from nexdesign in pages ("Einfügen › Design", module verbinden 0.5.0, V67, purpose ``designs.read``): nexlore
is the guest, nexdesign the host. Modelled on nexnotes' "Einfügen › Board" (nexnotes 1.7.0):

* **A picture with a link, never a copy:** a design goes into a page as the picture of its first page, kept as an
  attachment of the page, and a link to the design in nexdesign. Nothing of what is on the design becomes text.
* **A snapshot:** the picture is taken when the design is put in and when somebody clicks "Auffrischen", never by
  itself, never live. When the design is gone or nexdesign cannot be reached, the page keeps the picture it had and
  says why.
* **Over the connection of the one who clicks**, who must be able to write the page; a design of another nexdesign
  than the one connected is refused (``design_elsewhere``).

In the Markdown a design is one paragraph, readable in Obsidian: the picture as a wiki embed, then the design's name
linking to it in nexdesign, the moment of the picture in the link's fragment::

    ![[Summer party.jpg]] [Summer party](https://design.example.com/design/abc123#nexlore-design=2026-12-07T13:30:05Z)

nexdesign sends the picture as a JPEG in JSON (the module reads JSON only); it is checked to be one and stored the way
``POST /api/attachments`` stores an upload (``attachments.plan`` and ``finish``: the attachment folder beside the
page, the account's limits, a twin in the space linked again).
"""

from __future__ import annotations

import base64
import binascii
import logging
import os
import re
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.orm import Session

from ..errors import error
from . import attachments, media
from .vault import Actor, VaultError

logger = logging.getLogger("nexlore.designs")

PARTNER = "nexdesign"
PURPOSE = "designs.read"
#: Where nexdesign answers for ``designs.read`` (its ``routers/design_cards.py``).
CARDS_PATH = "/api/v1/design-cards"
#: How many designs the dialog lists at once.
LIST_LIMIT = 20
#: Searches one account may start per minute (typing in the dialog asks as it goes), and small pictures for the list.
SEARCHES_PER_MINUTE = 60
THUMBS_PER_MINUTE = 240
#: The width of the picture kept in the page, and of the small ones in the dialog's list (nexdesign: 120 to 1600).
PICTURE_WIDTH = 960
THUMB_WIDTH = 240
#: The largest picture taken from nexdesign (decoded).
MAX_PICTURE = 8 * 1024 * 1024
MAX_NAME = 120
_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
#: The link of a design in a page: ``<nexdesign>/design/<id>#nexlore-design=<moment of the picture, UTC>``.
DESIGN_HREF = re.compile(
    r"^(https?://[^#\s]+?)/design/([A-Za-z0-9_-]{1,64})#nexlore-design=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$",
    re.IGNORECASE)
FRAGMENT = "nexlore-design"


class DesignsError(Exception):
    def __init__(self, code: str, message: str, status: int) -> None:
        super().__init__(message)
        self.code, self.message, self.status = code, message, status

    def http(self) -> Exception:
        return error(self.code, self.message, self.status)


def _not_connected() -> DesignsError:
    return DesignsError("nexdesign_not_connected", "nexdesign is not connected.", 409)


def _unreachable() -> DesignsError:
    return DesignsError("nexdesign_unreachable", "nexdesign cannot be reached right now.", 502)


def _refused() -> DesignsError:
    return DesignsError("nexdesign_refused", "nexdesign does not let nexlore read designs any more.", 409)


def _gone() -> DesignsError:
    return DesignsError("design_gone", "nexdesign has no such design for nexlore.", 404)


def _call(account_id: int, path: str, params: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """``GET <nexdesign><path>`` over the account's connection, in a session of its own (the module keeps the
    connection's state). Only ``GET``: nothing here changes a design. The JSON of a 200; ``None`` for a 404;
    ``DesignsError`` for everything else."""
    from ..db import SessionLocal
    from ..vendor import nexverbinden
    from .verbinden_store import CONFIG, VerbindenStore

    with SessionLocal() as db:
        try:
            answer = nexverbinden.call(VerbindenStore(db), CONFIG, account_id, PARTNER, "GET", path,
                                       datetime.now(UTC), params=params)
        except nexverbinden.Refused as refusal:
            if refusal.code == "not_connected":
                raise _not_connected() from None
            if refusal.code == "unreachable":
                raise _unreachable() from None
            raise _refused() from None
    if answer.status == 404:
        return None
    if answer.status == 403:
        # A connection without designs.read (its folders taken away, another version of nexdesign).
        raise _refused()
    if answer.status != 200 or not isinstance(answer.data, dict):
        # 503 ``render_failed`` too: the page keeps the picture it has.
        raise _unreachable()
    return answer.data


def connection(db: Session, account_id: int) -> Any:
    """The account's connection with nexdesign through the module, or ``None``."""
    from .verbinden_store import VerbindenStore

    return VerbindenStore(db).connection(account_id, PARTNER)


def _base(db: Session, account_id: int) -> str:
    found = connection(db, account_id)
    if found is None:
        raise _not_connected()
    return str(found.partner_base).rstrip("/")


def _text(value: Any, limit: int) -> str:
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def _open_path(raw: Any, design_id: str) -> str:
    """The design's path in nexdesign as it names it; ``/design/<id>`` for anything else."""
    path = raw if isinstance(raw, str) else ""
    plain = path.startswith("/") and not path.startswith("//") and len(path) <= 300
    if plain and path.endswith(f"/design/{design_id}"):
        return path
    return f"/design/{design_id}"


def design_of(raw: Any) -> dict[str, Any] | None:
    """A design as nexdesign sent it, cut to what nexlore shows (V67); ``None`` for anything that is no design."""
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not _ID.match(raw["id"]):
        return None
    updated = raw.get("updated")
    return {
        "id": raw["id"],
        "name": _text(raw.get("name"), MAX_NAME),
        "updated": updated if isinstance(updated, str) and len(updated) <= 40 else None,
        "open": _open_path(raw.get("open"), raw["id"]),
    }


# --- The account's brake ------------------------------------------------------------------------------------------

_asked: dict[tuple[str, int], list[float]] = {}
_brake_lock = threading.Lock()


def _allowed(kind: str, account_id: int, per_minute: int, now: float) -> bool:
    with _brake_lock:
        recent = [moment for moment in _asked.get((kind, account_id), []) if now - moment < 60]
        allowed = len(recent) < per_minute
        if allowed:
            recent.append(now)
        _asked[(kind, account_id)] = recent
        return allowed


def forget() -> None:
    with _brake_lock:
        _asked.clear()


def _slow_down() -> DesignsError:
    return DesignsError("slow_down", "Too many requests; wait a moment.", 429)


# --- Finding, the small pictures of the list ------------------------------------------------------------------------


def search(db: Session, account_id: int, words: str) -> dict[str, Any]:
    """The designs the connection may read that hold the words; without words the ones changed last."""
    _base(db, account_id)
    if not _allowed("search", account_id, SEARCHES_PER_MINUTE, time.monotonic()):
        raise _slow_down()
    words = " ".join(words.split())[:200]
    params = {"limit": str(LIST_LIMIT)}
    if words:
        params["q"] = words
    answer = _call(account_id, CARDS_PATH, params) or {}
    raws = answer.get("designs")
    found = [design for design in (design_of(raw) for raw in (raws if isinstance(raws, list) else [])) if design]
    shown = [{"id": one["id"], "name": one["name"], "updated": one["updated"]} for one in found[:LIST_LIMIT]]
    return {"designs": shown, "more": bool(answer.get("more"))}


def _jpeg(answer: dict[str, Any] | None) -> bytes:
    """The picture in nexdesign's answer, only when it is a JPEG."""
    if answer is None:
        raise _gone()
    data = answer.get("data")
    if answer.get("type") != "image/jpeg" or not isinstance(data, str) or len(data) > MAX_PICTURE * 4 // 3 + 4:
        raise _unreachable()
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        raise _unreachable() from None
    if media.sniff(raw[:64]) != "jpeg":
        raise _unreachable()
    return raw


def picture(db: Session, account_id: int, design_id: str, width: int = THUMB_WIDTH, *,
            braked: bool = True) -> tuple[bytes, dict[str, Any]]:
    """The JPEG of the design's first page as nexdesign draws it now, and what came with it."""
    _base(db, account_id)
    if not _ID.match(design_id or ""):
        raise _gone()
    if braked and not _allowed("thumb", account_id, THUMBS_PER_MINUTE, time.monotonic()):
        raise _slow_down()
    answer = _call(account_id, f"{CARDS_PATH}/{design_id}/picture", {"width": str(width)})
    return _jpeg(answer), answer or {}


# --- Putting in, taking a new picture -------------------------------------------------------------------------------


@dataclass
class Placed:
    #: The embed of the picture in the page: ``![[Summer party.jpg]]``.
    embed: str
    #: The picture's path in the vault (the page shows it at once, without asking where the embed leads).
    path: str
    #: The design's name, the words of the link.
    name: str
    #: The link to the design, with the moment of the picture.
    href: str
    #: The picture's id in the index (the app fetches it at ``/api/app/1/files/{id}`` at once).
    file_id: int | None = None


def design_href(base: str, open_path: str, at: datetime) -> str:
    return f"{base}{open_path}#{FRAGMENT}={at.astimezone(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')}"


def place(db: Session, account_id: int, actor: Actor, note: str, design_id: str, href: str | None = None) -> Placed:
    """A design into a page the account may write (the caller checked the right), or a new picture of one in it
    (``href``: the link of the design in the page, "Auffrischen"). The picture becomes an attachment of the page;
    the page itself is written by the editor, as after an upload."""
    base = _base(db, account_id)
    if not _ID.match(design_id or ""):
        raise _gone()
    if href is not None:
        known = DESIGN_HREF.match(href.strip())
        if known is None or known.group(2) != design_id:
            raise DesignsError("invalid_input", "The input is not valid.", 422)
        if known.group(1).rstrip("/").lower() != base.lower():
            raise DesignsError("design_elsewhere", "The design is in another nexdesign than the one connected.", 409)
    found = _call(account_id, CARDS_PATH, {"id": [design_id]}) or {}
    raws = found.get("designs")
    design = next((one for one in (design_of(raw) for raw in (raws if isinstance(raws, list) else []))
                   if one and one["id"] == design_id), None)
    if design is None:
        raise _gone()
    raw, _answer = picture(db, account_id, design_id, PICTURE_WIDTH, braked=False)
    name = design["name"] or "Design"
    db.rollback()  # ``plan`` and ``finish`` open sessions of their own
    try:
        plan = attachments.plan(note=note, folder=None, name=f"{name}.jpg", pasted=False, actor=actor)
        created = not plan.directory.exists()
        attachments.check_size(plan, len(raw))
        received = attachments.temporary(plan)
        try:
            with open(received, "wb") as handle:
                handle.write(raw)
                handle.flush()
                os.fsync(handle.fileno())
            stored = attachments.finish(plan, received, len(raw), actor)
        finally:
            received.unlink(missing_ok=True)
            if created:
                try:
                    plan.directory.rmdir()  # only when nothing landed in it
                except OSError:
                    pass
    except VaultError as exc:
        raise DesignsError(exc.code, exc.text, exc.status) from exc
    from ..db import SessionLocal

    with SessionLocal() as own:
        file = attachments.index_live(own, stored.path)
        if file is None:
            raise DesignsError("not_found", "Not found.", 404)
        embed = attachments.ink_embed(file, plan.note or note)
        file_id = file.id
    logger.info("A design from nexdesign went into a page again=%s duplicate=%s", href is not None, stored.duplicate)
    return Placed(embed=embed, path=stored.path, name=name,
                  href=design_href(base, design["open"], datetime.now(UTC)), file_id=file_id)
