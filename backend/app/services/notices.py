"""Spaces shared with an account, invitations of before, and what the operator did in spaces it does not manage
(``SpaceNotice``).

Since 1.20.0 a manager shares a space directly through the shared module teilen (``services/teilen_store.py``), as in
every nex app: the person has it at once and finds the notice ``shared`` under "New", with "Leave" beside it, so a
space nobody wanted goes again in one click. Until 1.19.0 naming an account only invited it (``invite``) and it
answered under "New"; such invitations still open can still be accepted or declined until they run out.

The operator may still set rights in any space (a manager left, an account was deleted). It never happens unseen:
every member of the space, and the account concerned, gets a notice.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import MANAGE, OPERATOR, Account, Membership, Space, SpaceNotice

INVITE = "invite"
SHARED = "shared"
OPERATOR_ADDED = "operator_added"
OPERATOR_ROLE = "operator_role"
OPERATOR_REMOVED = "operator_removed"
#: An invitation nobody answered goes after this long.
INVITE_DAYS = 30


class NoticeError(Exception):
    def __init__(self, code: str, status: int = 404) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


@dataclass
class NoticeView:
    id: int
    kind: str
    space: str
    role: str
    actor: str
    subject: str
    created_at: datetime


def invite(db: Session, space: Space, target: Account | None, role: str, by: Account) -> None:
    """An invitation for ``target``; one more for the same space replaces the open one (with the newer right).

    ``target`` None (an unknown name) asks the same question of the database and changes nothing, so that the answer
    takes about as long either way. Only a new invitation, or a new right in it, sends a notification.
    """
    open_ = db.scalar(
        select(SpaceNotice).where(
            SpaceNotice.account_id == (target.id if target is not None else -1), SpaceNotice.space_id == space.id,
            SpaceNotice.kind == INVITE, SpaceNotice.done_at.is_(None),
        )
    )
    if target is None:
        return
    news = open_ is None or open_.role != role
    if open_ is None:
        open_ = SpaceNotice(account_id=target.id, space_id=space.id, kind=INVITE)
        db.add(open_)
    open_.space_name = space.folder
    open_.role = role
    open_.actor = by.name
    open_.actor_id = by.id
    open_.created_at = datetime.now(UTC)
    if news:
        from . import notify

        notify.send(target.id, "invite", notify.words("invite", who=by.name, space=space.folder), "/")


def shared(db: Session, space: Space, target: Account, role: str, by: Account) -> None:
    """``target`` has the space now (shared by ``by``): a notice under "New" with "Leave", and its webhook hears of it
    (the occasion ``invite`` of its notifications; the mail comes from the module, ``TeilenStore.notify``). An
    invitation of before into the same space still open is answered by it."""
    for row in db.scalars(select(SpaceNotice).where(
        SpaceNotice.account_id == target.id, SpaceNotice.space_id == space.id, SpaceNotice.kind == INVITE,
        SpaceNotice.done_at.is_(None),
    )):
        row.done_at = datetime.now(UTC)
    db.add(SpaceNotice(account_id=target.id, space_id=space.id, space_name=space.folder, kind=SHARED, role=role,
                       actor=by.name, actor_id=by.id))
    from . import notify

    notify.send(target.id, "invite", notify.words("shared", who=by.display_name or by.name, space=space.folder), "/",
                mail=False)


def forget_shared(db: Session, space_id: int, account_id: int) -> None:
    """The share ended before the notice was seen: the notice goes with it."""
    for row in db.scalars(select(SpaceNotice).where(
        SpaceNotice.account_id == account_id, SpaceNotice.space_id == space_id, SpaceNotice.kind == SHARED,
        SpaceNotice.done_at.is_(None),
    )):
        row.done_at = datetime.now(UTC)


def tell(db: Session, space: Space, kind: str, actor: Account, subject: str, role: str = "",
         also: tuple[int, ...] = ()) -> None:
    """A notice about what the operator did, for every member of the space and for ``also`` (the account concerned)."""
    members = set(db.scalars(select(Membership.account_id).where(Membership.space_id == space.id)))
    for account_id in (members | set(also)) - {actor.id}:
        db.add(SpaceNotice(account_id=account_id, space_id=space.id, space_name=space.folder, kind=kind, role=role,
                           actor=actor.name, actor_id=actor.id, subject=subject))


def open_for(db: Session, account_id: int) -> list[NoticeView]:
    since = datetime.now(UTC) - timedelta(days=INVITE_DAYS)
    rows = db.scalars(
        select(SpaceNotice)
        .where(SpaceNotice.account_id == account_id, SpaceNotice.done_at.is_(None), SpaceNotice.created_at > since)
        .order_by(SpaceNotice.created_at.desc(), SpaceNotice.id.desc())
    )
    return [
        NoticeView(id=row.id, kind=row.kind, space=row.space_name, role=row.role, actor=row.actor,
                   subject=row.subject, created_at=row.created_at)
        for row in rows
    ]


def _own(db: Session, account: Account, notice_id: int) -> SpaceNotice:
    row = db.get(SpaceNotice, notice_id)
    if row is None or row.account_id != account.id or row.done_at is not None:
        raise NoticeError("not_found")
    return row


def _may_invite(db: Session, inviter: Account | None, space: Space) -> bool:
    """Whether whoever sent the invitation may still invite into the space: manages it, or is the operator."""
    if inviter is None:
        return False
    if inviter.role == OPERATOR:
        return True
    membership = db.get(Membership, (space.id, inviter.id))
    return membership is not None and membership.role == MANAGE


def leave(db: Session, account: Account, notice_id: int) -> str:
    """"Leave" beside the notice ``shared``: the account leaves the space through the module's rules (the last manager
    stays, ``share_last_manager``). The space's name; ``NoticeError`` for another notice."""
    from ..vendor import nexteilen
    from .teilen_store import KIND, space_store, viewer_of

    row = _own(db, account, notice_id)
    if row.kind != SHARED or row.space_id is None:
        raise NoticeError("not_found")
    store = space_store(db)
    try:
        nexteilen.leave(store, viewer_of(account), KIND, row.space_id)
    except nexteilen.ShareError as exc:
        if exc.code != "share_not_found":
            raise NoticeError(exc.code, exc.status) from exc
    row.done_at = datetime.now(UTC)
    db.commit()
    return row.space_name


def answer(db: Session, account: Account, notice_id: int, *, accept: bool) -> str | None:
    """Accept or decline an invitation; the space's name when accepted. Anything else: seen."""
    row = _own(db, account, notice_id)
    row.done_at = datetime.now(UTC)
    if row.kind != INVITE or not accept:
        db.commit()
        return None
    space = db.get(Space, row.space_id) if row.space_id is not None else None
    inviter = db.get(Account, row.actor_id) if row.actor_id is not None else None
    created = row.created_at if row.created_at.tzinfo else row.created_at.replace(tzinfo=UTC)
    # Still good only while it is not too old and its sender may still invite: a manager taken out or set down
    # could otherwise make an accomplice manager through an invitation sent before.
    too_old = created < datetime.now(UTC) - timedelta(days=INVITE_DAYS)
    if space is None or too_old or not _may_invite(db, inviter, space):
        db.commit()
        raise NoticeError("not_found")
    if db.get(Membership, (space.id, account.id)) is None:
        from . import rights

        members = rights.member_count(db, space.id)
        if members == 0 and inviter is not None and inviter.role == OPERATOR:
            # A space without members is the operator's; the operator who invited stays in it as manager.
            db.add(Membership(space_id=space.id, account_id=inviter.id, role=MANAGE))
        db.add(Membership(space_id=space.id, account_id=account.id, role=row.role))
    db.commit()
    return space.folder
