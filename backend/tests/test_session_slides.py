""" "Stay signed in" lasts 30 days from the last use: what ``security.session_account`` writes down is still there for
the next request, not only for its own. The shared account module keeps its own clock, so the session grows older here
instead of the clock going on."""

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.db import SessionLocal
from app.models import Account, AuthSession, utcnow
from app.security import SESSION_COOKIE, session_account

MOMENT = timedelta(minutes=1)


def _row(account_id: int) -> AuthSession:
    with SessionLocal() as db:
        found = db.scalar(select(AuthSession).where(AuthSession.account_id == account_id))
        assert found is not None
        db.expunge(found)
        return found


def _account_seen(account_id: int) -> datetime:
    with SessionLocal() as db:
        seen = db.scalar(select(Account.last_seen_at).where(Account.id == account_id))
        assert seen is not None
        return seen


def _later(account_id: int, passed: timedelta, *, remember: bool = True) -> None:
    """``passed`` goes by without a request."""
    with SessionLocal() as db:
        row = db.scalar(select(AuthSession).where(AuthSession.account_id == account_id))
        owner = db.get(Account, account_id)
        assert row is not None and owner is not None
        row.remember = remember
        row.created_at -= passed
        row.last_seen_at -= passed
        row.expires_at -= passed
        owner.last_seen_at = row.last_seen_at
        db.commit()


def test_a_session_in_use_outlives_its_first_thirty_days(client: TestClient, account: Account) -> None:
    for _ in range(3):
        _later(account.id, timedelta(days=20))
        assert client.get("/api/auth/me").status_code == 200
        row = _row(account.id)
        assert utcnow() - row.last_seen_at < MOMENT
        assert row.expires_at - utcnow() > timedelta(days=29)
        assert utcnow() - _account_seen(account.id) < MOMENT


def test_one_that_is_not_used_still_ends(client: TestClient, account: Account) -> None:
    _later(account.id, timedelta(days=31))
    assert client.get("/api/auth/me").status_code == 401


def test_without_stay_signed_in_the_end_stays_where_it_was(client: TestClient, account: Account) -> None:
    _later(account.id, timedelta(minutes=6), remember=False)
    end = _row(account.id).expires_at
    assert client.get("/api/auth/me").status_code == 200
    row = _row(account.id)
    assert row.expires_at == end
    assert utcnow() - row.last_seen_at < MOMENT


def test_within_five_minutes_nothing_is_written(client: TestClient, account: Account) -> None:
    _later(account.id, timedelta(minutes=4))
    before = _row(account.id)
    assert client.get("/api/auth/me").status_code == 200
    after = _row(account.id)
    assert (after.last_seen_at, after.expires_at) == (before.last_seen_at, before.expires_at)


def test_many_requests_at_once_after_a_break_all_get_in(client: TestClient, account: Account) -> None:
    """A page that wakes up asks for several things at the same moment, and each of them writes the last use down."""
    _later(account.id, timedelta(minutes=6))
    token = client.cookies.get(SESSION_COOKIE)
    start = threading.Barrier(8)

    def ask(_number: int) -> int | None:
        with SessionLocal() as db:
            start.wait(10)
            found = session_account(db, token)
            return found.id if found is not None else None

    with ThreadPoolExecutor(8) as pool:
        assert list(pool.map(ask, range(8))) == [account.id] * 8
    assert utcnow() - _row(account.id).last_seen_at < MOMENT
