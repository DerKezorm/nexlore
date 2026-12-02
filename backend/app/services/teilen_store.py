"""The shared module teilen (``vendor/nexteilen``, 1.20.0) over nexlore's own tables: a space is the thing,
``memberships`` holds who has it at which right, the accounts are the people.

A space has **no owner** (``Thing.owner`` None): its managers share it, and the last of them stays while anybody else
is in it (the module refuses to lower, remove or let go the last one, ``share_last_manager``). The only person in a
space may leave it (``Kind.alone_may_leave``, since teilen 0.1.1), as until 1.19.0: without members it is the
operator's again (below). The rights are the module's names ``read``, ``edit``,
``manage``; ``edit`` was ``write`` until 1.19.0 (``db.rename_rights`` turns the rows of before).

A space **without members** belongs to the operator (``rights.role_in``): it came from the disk. Here every operator
then counts as one with ``manage`` (``shares``), so the operator shares it as before; sharing it with somebody keeps the
operator in it as a manager, as 1.19.0 did.

Sharing is **direct**, as in every nex app: the person has the space at once and finds a notice under "New" with
"Leave" beside it (``notices.SHARED``), the webhook of the account hears of it (occasion ``invite``), and the module's
mail "X shared Y with you" goes out unless the person switched it off (``share_mail``: ``Account.notify["share_mail"]``,
on from the start, apart from the switch "mail" of the other notifications, plan "Teilen – Modul", decision 8). Until
1.19.0 a manager only invited by name and the person accepted under "New"; open invitations of before can still be
accepted.

No link for guests over the module: nexlore's public pages (``routers/shares.py``: a note or a folder, password, end)
stay its own tool and would do the same twice.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, tzinfo
from typing import Any
from urllib.parse import quote

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import EDIT, MANAGE, OPERATOR, READ, Account, Membership, Space
from ..security import decrypt_secret, encrypt_secret
from ..vendor import nexpost, nexteilen
from . import kontenpost, paths, settings_service
from .post_store import PostStore

KIND = "space"
LEVELS = (READ, EDIT, MANAGE)
#: Where the button of the mail leads: the start page, whose "New" names the space.
LINK = "/"
#: The context of the sealing; unused while nexlore offers no guest link, kept for the module's ``Store``.
TOKEN_CONTEXT = "teilen-guest-link"


def configure() -> None:
    nexteilen.configure(nexteilen.AppConfig(
        app_name="nexlore",
        kinds=(nexteilen.Kind(
            KIND,
            levels=LEVELS,
            guest=False,
            # Alone in a space, one may leave it: it falls to the operator, as until 1.19.0 (``rights.role_in``).
            alone_may_leave=True,
            phrase={"de": "den Bereich „{name}“", "en": "the space “{name}”", "fr": "l’espace « {name} »"},
        ),),
    ))


def shown_name(row: Account) -> str:
    return row.display_name or row.name


def picture_of(row: Account, *, app: bool = False) -> str:
    """The address of the account's own picture with its stamp, "" without one; under ``/api/app/1`` the app's."""
    if row.avatar_at is None:
        return ""
    stamp = quote(row.avatar_at.isoformat(), safe="")
    return f"/api/app/1/avatars/{row.id}?v={stamp}" if app else f"/api/avatars/{row.id}?v={stamp}"


class TeilenStore:
    """``nexteilen.Store`` inside one session. ``app`` true under ``/api/app/1``: the pictures' addresses are the app's
    (a device opens no way of the browser)."""

    def __init__(self, db: Session, *, base: str = "", app: bool = False) -> None:
        self.db = db
        self.base = base.rstrip("/")
        self.app = app
        self._post: PostStore | None = None

    # --- Things and shares --------------------------------------------------------------------------------------

    def space(self, thing_id: Any) -> Space | None:
        try:
            space = self.db.get(Space, int(thing_id))
        except (TypeError, ValueError):
            return None
        # A deleted space keeps its row (its trash, its members for the way back); it is not there for anybody.
        if space is None or not paths.space_present(space.folder):
            return None
        return space

    def thing(self, kind: str, thing_id: Any) -> nexteilen.Thing | None:
        if kind != KIND:
            return None
        space = self.space(thing_id)
        if space is None:
            return None
        return nexteilen.Thing(kind=KIND, id=space.id, name=space.folder, owner=None, guest=False, link=LINK)

    def _members(self, space_id: int) -> list[Membership]:
        return list(self.db.scalars(
            select(Membership).join(Account, Account.id == Membership.account_id)
            .where(Membership.space_id == space_id, Account.deleted_at.is_(None))
            .order_by(Membership.created_at, Membership.account_id)
        ))

    def _operators(self) -> list[Account]:
        return list(self.db.scalars(select(Account).where(
            Account.role == OPERATOR, Account.deleted_at.is_(None), Account.blocked_at.is_(None)
        ).order_by(Account.id)))

    def shares(self, kind: str, thing_id: Any) -> list[nexteilen.Share]:
        if kind != KIND or self.space(thing_id) is None:
            # A deleted space keeps its members for its way back: none of them leaves it on the module's way for
            # things in the trash (teilen 0.1.1), and no operator counts as its manager.
            return []
        rows = self._members(int(thing_id))
        if not rows:
            # Without members the space is the operator's (it came from the disk): every operator manages it.
            return [nexteilen.Share(account=row.id, level=MANAGE) for row in self._operators()]
        from .rights import normal_role

        return [nexteilen.Share(account=row.account_id, level=normal_role(row.role) or READ, since=row.created_at)
                for row in rows]

    def set_share(self, kind: str, thing_id: Any, account: Any, level: str, change: nexteilen.Change) -> None:
        space_id, person = int(thing_id), int(account)
        membership = self.db.get(Membership, (space_id, person))
        if membership is not None:
            membership.role = level
            return
        if not self._members(space_id):
            # The operator's space given to somebody: the operator stays in it as a manager (as in 1.19.0).
            by = self.db.get(Account, int(change.by))
            if by is not None and by.role == OPERATOR and by.id != person \
                    and self.db.get(Membership, (space_id, by.id)) is None:
                self.db.add(Membership(space_id=space_id, account_id=by.id, role=MANAGE))
        self.db.add(Membership(space_id=space_id, account_id=person, role=level))
        space = self.db.get(Space, space_id)
        target = self.db.get(Account, person)
        actor = self.db.get(Account, int(change.by))
        if space is not None and target is not None and actor is not None:
            from . import notices

            notices.shared(self.db, space, target, level, actor)

    def remove_share(self, kind: str, thing_id: Any, account: Any, change: nexteilen.Change) -> None:
        membership = self.db.get(Membership, (int(thing_id), int(account)))
        if membership is not None:
            self.db.delete(membership)
        # A notice "shared with you" not seen yet goes with the share.
        from . import notices

        notices.forget_shared(self.db, int(thing_id), int(account))

    # --- People -----------------------------------------------------------------------------------------------

    def _person(self, row: Account) -> nexteilen.Person:
        gone = row.deleted_at is not None or row.blocked_at is not None
        return nexteilen.Person(id=row.id, name=shown_name(row), picture="" if gone else picture_of(row, app=self.app),
                                blocked=gone)

    def people(self) -> list[nexteilen.Person]:
        return [self._person(row) for row in self.db.scalars(select(Account).where(Account.deleted_at.is_(None)))]

    def person(self, account: Any) -> nexteilen.Person | None:
        row = self.db.get(Account, int(account)) if str(account).isdigit() else None
        return self._person(row) if row is not None else None

    def person_by_address(self, address: str) -> nexteilen.Person | None:
        """The account whose address counts is exactly this one (one waiting for its link counts for nothing)."""
        rows = self.db.scalars(select(Account).where(
            func.lower(Account.email) == address.strip().lower(), Account.email != "",
            Account.email_confirmed.is_(True),
            Account.deleted_at.is_(None),
        )).all()
        return self._person(rows[0]) if len(rows) == 1 else None

    # --- Guest links (none in nexlore: the public pages are its own tool) ----------------------------------------

    def guest_link(self, kind: str, thing_id: Any) -> nexteilen.GuestLink | None:
        return None

    def save_guest_link(self, kind: str, thing_id: Any, link: nexteilen.GuestLink) -> None:
        raise RuntimeError("nexlore offers no guest link through the module")

    def remove_guest_link(self, kind: str, thing_id: Any) -> None:
        return None

    def guest_link_by_hash(self, token_hash: str) -> tuple[str, Any, nexteilen.GuestLink] | None:
        return None

    def guest_links_allowed(self) -> bool:
        return False

    def seal(self, text: str) -> str:
        return encrypt_secret(text, TOKEN_CONTEXT)

    def unseal(self, sealed: str) -> str:
        try:
            return decrypt_secret(sealed, TOKEN_CONTEXT)
        except Exception:  # noqa: BLE001 (another key: unreadable is "")
            return ""

    def time_zone(self, account: Any) -> tzinfo:
        return UTC

    def base_url(self) -> str:
        return self.base or settings_service.public_url(self.db)

    # --- Mail ---------------------------------------------------------------------------------------------------

    def share_mail(self, account: Any) -> bool:
        """Whether the account wants the module's mail "X shared Y with you" (My account › Notifications): on until
        it switched it off, whatever it chose for the other notifications (until 1.19.0 only with mail and the
        occasion "invitations" on, both of which stay for the webhook and the other mails)."""
        from . import notify

        row = self.db.get(Account, int(account))
        return row is None or bool(notify.choices(row)["share_mail"])

    def notify(self, account: Any) -> Any:
        """Where the module's mail goes (the module asked ``share_mail`` before): to an account that is still there,
        when the operator set up a mail server; the webhook hears of a share in ``notices.shared``."""
        row = self.db.get(Account, int(account))
        if row is None or row.deleted_at is not None or row.blocked_at is not None:
            return None
        if not kontenpost.configured(self.db):
            return None
        self._post = self._post or PostStore(self.db)
        return nexpost.app_letters.recipient(self._post, row.id)

    def send(self, letter: Any) -> None:
        self._post = self._post or PostStore(self.db)
        nexpost.outbox.queue(self._post, letter)

    def commit(self) -> None:
        self.db.commit()


def request_store(request: Request) -> Iterator[TeilenStore]:
    """The dependency of the module's routes: a store over a session of its own, with the server's address as the
    request reached it (the public address first)."""
    from ..db import SessionLocal

    with SessionLocal() as db:
        base = settings_service.public_url(db) or str(request.base_url).rstrip("/")
        yield TeilenStore(db, base=base, app=request.url.path.startswith("/api/app/"))


def viewer_of(account: Account) -> nexteilen.Viewer:
    return nexteilen.Viewer(id=account.id, operator=account.role == OPERATOR, language=account.language or "")


def space_store(db: Session, base: str = "") -> TeilenStore:
    """A store over an open session, for nexlore's own routes and tools that share through the module (the members
    routes of before, MCP)."""
    return TeilenStore(db, base=base)
