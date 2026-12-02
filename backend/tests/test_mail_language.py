"""The language of nexlore's mails since konten 1.2.0 and post 1.2.0, the same chain in every nex app: the receiver's
own language, else the language of the browser it was last seen with, else the operator's own, else the operator's
browser's (the oldest operator still active), else English.

Found 29.11.2026 in nexmail: "New sign-in" went out in English to an account whose page showed German. nexlore had
its own chain (``kontenpost.language_for``) and its own column ``browser_language`` since 1.17.0; the module takes
that very column now. An invitation to somebody without an account takes the inviter's chain, with the page it was
sent from right after the inviter's own language.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.db import SessionLocal
from app.main import app
from app.models import MANAGE, OPERATOR, Account
from app.services import kontenpost, settings_service
from app.services.konten_store import KontenStore
from app.services.post_store import PostStore
from app.vendor import nexgeraete
from app.vendor.nexkonten import sessions as konten_sessions
from app.vendor.nexpost import testing

from .conftest import PASSWORD, SETUP_CODE, join, make_account, sign_in

GERMAN = "de-DE,de;q=0.9,en;q=0.8"
FRENCH = "fr-CH,fr;q=0.9"
TAB = {"X-Nexlore-Client": "tab-tests000"}


@pytest.fixture
def mail() -> Iterator[testing.Caught]:
    """A mail server and the public address; every letter caught instead of sent."""
    with SessionLocal() as db:
        settings_service.save(db, {"smtp_host": "smtp.example.com", "smtp_from": "lore@example.com",
                                   "public_url": "https://lore.example.com"})
    with testing.catch_mail() as caught:
        yield caught


def _set(name: str, **values: object) -> int:
    with SessionLocal() as db:
        row = db.scalar(select(Account).where(Account.name == name))
        assert row is not None
        for key, value in values.items():
            setattr(row, key, value)
        db.commit()
        return row.id


def _language(letter: object) -> str:
    return dict(letter.headers)["Content-Language"]  # type: ignore[attr-defined]


def _browser(account: Account | None = None, *, language: str = "") -> TestClient:
    headers = {**TAB, **({"Accept-Language": language} if language else {})}
    browser = TestClient(app, base_url="http://testserver", headers=headers)
    if account is not None:
        sign_in(browser, account)
    return browser


def test_a_new_sign_in_tells_in_the_browsers_language_when_the_account_chose_none(mail: testing.Caught) -> None:
    """The case of 29.11.2026: the account chose no language ("As the browser"), its browser speaks German, the
    operator's English; the mail about the new sign-in comes in German, and the browser's language stays at the
    account."""
    make_account("boss", OPERATOR)
    _set("boss", language="en")
    make_account("kim")
    kim = _set("kim", email="kim@example.org", email_confirmed=True)
    answer = _browser(language=GERMAN).post("/api/auth/login", json={"name": "kim", "password": PASSWORD})
    assert answer.status_code == 200, answer.text
    with SessionLocal() as db:
        row = db.get(Account, kim)
        assert row is not None and (row.language, row.browser_language) == ("", "de")
    [letter] = mail.queued
    assert letter.to == "kim@example.org" and _language(letter) == "de"


def test_a_paired_device_tells_in_the_accounts_chain() -> None:
    """The mail "Neue Anmeldung" for a newly paired device (``routers/app1`` calls ``kontenpost.queue_device``): the
    account's browser before the operator's language."""
    make_account("boss", OPERATOR)
    _set("boss", language="fr")
    make_account("kim")
    kim = _set("kim", email="kim@example.org", email_confirmed=True, browser_language="de")
    with SessionLocal() as db:
        settings_service.save(db, {"smtp_host": "smtp.example.com", "smtp_from": "lore@example.com"})
    with testing.catch_mail() as caught, SessionLocal() as db:
        konto = KontenStore(db).get_account(kim)
        told = konten_sessions.new_sign_in(konto, known=False, wanted=True)
        device = nexgeraete.Device(id=1, account_id=kim, name="Kims iPhone", kind="ios", model="iPhone 16 Pro")
        assert kontenpost.queue_device(db, told, device)
    [letter] = caught.queued
    assert _language(letter) == "de"


def test_the_letters_of_the_app_follow_the_same_chain() -> None:
    """``PostStore.recipient`` (notifications, reports of nexlore): own, browser's, the operator's."""
    make_account("boss", OPERATOR)
    _set("boss", language="de")
    make_account("kim")
    kim = _set("kim", email="kim@example.org", email_confirmed=True)
    with SessionLocal() as db:
        assert PostStore(db).recipient(kim).language == "de"
    _set("kim", browser_language="fr")
    with SessionLocal() as db:
        assert PostStore(db).recipient(kim).language == "fr"
    _set("kim", language="en")
    with SessionLocal() as db:
        assert PostStore(db).recipient(kim).language == "en"


def test_the_operator_who_stands_for_the_server_is_the_oldest_still_active() -> None:
    make_account("first", OPERATOR)
    _set("first", language="fr")
    make_account("second", OPERATOR)
    _set("second", language="de")
    make_account("kim")
    kim = _set("kim")
    with SessionLocal() as db:
        assert kontenpost.mail_language(db, kim) == "fr"
    from app.models import utcnow

    _set("first", blocked_at=utcnow())
    with SessionLocal() as db:
        assert kontenpost.mail_language(db, kim) == "de"


def test_the_setup_keeps_the_browsers_language(client: TestClient) -> None:
    made = client.post("/api/setup", json={"code": SETUP_CODE, "name": "boss", "password": "a long enough password"},
                       headers={"Accept-Language": FRENCH})
    assert made.status_code == 200, made.text
    with SessionLocal() as db:
        row = db.scalar(select(Account).where(Account.name == "boss"))
        assert row is not None and (row.language, row.browser_language) == ("", "fr")


def test_an_invitation_keeps_the_browsers_language_and_chooses_none(operator: Account, client: TestClient) -> None:
    token = client.post("/api/invites", json={"days": 7}).json()["link"].rsplit("/", 1)[1]
    answer = _browser(language=GERMAN).post(f"/api/invite/{token}", json={
        "display_name": "Neu", "name": "neu", "password": PASSWORD, "password_confirm": PASSWORD})
    assert answer.status_code == 200, answer.text
    assert answer.json()["language"] == ""
    with SessionLocal() as db:
        row = db.get(Account, answer.json()["id"])
        assert row is not None and row.browser_language == "de"
        assert kontenpost.mail_language(db, row.id) == "de"


# --- The invitation mail ---------------------------------------------------------------------------------------------


def _invite(browser: TestClient, *, page: str, space: str | None = None, to: str = "dora@example.com") -> None:
    path = f"/api/spaces/{space}/invites" if space else "/api/invites"
    body: dict[str, object] = {"days": 7, "email": to, "send": True, "language": page}
    if space:
        body["role"] = "read"
    answer = browser.post(path, json=body)
    assert answer.status_code == 201, answer.text
    assert answer.json()["sent"] is True


@pytest.mark.parametrize(("own", "page", "browser", "said"), [
    # The inviter's own language comes first: the page only shows what the browser asked for.
    ("de", "en", "fr", "de"),
    # Without one of their own, the page the invitation is sent from.
    ("", "fr", "de", "fr"),
    # Neither: the inviter's browser, before the server's (the operator ``boss`` speaks English).
    ("", "", "de", "de"),
    # Nothing known of the inviter: the server's.
    ("", "", "", "en"),
])
def test_an_invitation_to_somebody_without_an_account_speaks_the_inviters_chain(
    mail: testing.Caught, own: str, page: str, browser: str, said: str,
) -> None:
    make_account("boss", OPERATOR)
    _set("boss", language="en")
    make_account("anna", OPERATOR)
    anna = _set("anna", language=own, browser_language=browser)
    with SessionLocal() as db:
        row = db.get(Account, anna)
        assert row is not None
        db.expunge(row)
    _invite(_browser(row), page=page)
    [letter] = mail.sent
    assert letter.to == "dora@example.com" and _language(letter) == said


def test_an_invitation_into_a_space_speaks_the_managers_chain_not_the_first_operators(
    mail: testing.Caught, operator: Account, client: TestClient,
) -> None:
    """Whoever invites knows the invited person's language best: a manager of a space, not the first operator."""
    _set(operator.name, language="fr")
    client.post("/api/spaces", json={"name": "Team"})
    make_account("anna")
    anna = _set("anna", browser_language="de")
    join(client, "Team", "anna", MANAGE)
    with SessionLocal() as db:
        row = db.get(Account, anna)
        assert row is not None
        db.expunge(row)
    _invite(_browser(row), page="", space="Team")
    [letter] = mail.sent
    assert _language(letter) == "de"


def test_an_invitation_into_a_space_to_an_account_speaks_that_accounts_chain(
    mail: testing.Caught, operator: Account, client: TestClient,
) -> None:
    """The address belongs to an account already (it joins with it): the mail goes to that account, in its chain."""
    _set(operator.name, language="de")
    client.post("/api/spaces", json={"name": "Team"})
    make_account("bob")
    _set("bob", email="bob@example.org", email_confirmed=True, browser_language="fr")
    _invite(client, page="de", space="Team", to="bob@example.org")
    [letter] = mail.sent
    assert letter.to == "bob@example.org" and _language(letter) == "fr"
