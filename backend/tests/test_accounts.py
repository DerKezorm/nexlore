"""Accounts: the first one, signing in, the brake and the lock, the own password and language, the operator's list."""

from __future__ import annotations

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import get_settings
from app.db import SessionLocal
from app.main import app
from app.models import OPERATOR, Account, AuthSession, utcnow
from app.security import MAX_FAILURES, SESSION_COOKIE, decrypt_secret, encrypt_secret, hash_token
from app.services import settings_service

from .conftest import PASSWORD, SETUP_CODE, make_account, sign_in

GOOD = "a long enough password"


def test_the_first_account_is_the_operator_and_only_the_first(client: TestClient) -> None:
    assert client.get("/api/setup").json()["needs_setup"] is True
    short = client.post("/api/setup", json={"code": SETUP_CODE, "name": "boss", "password": "short"})
    assert short.status_code == 422 and short.json()["detail"]["code"] == "password_too_short"
    made = client.post("/api/setup", json={"code": SETUP_CODE, "name": "Boss", "password": GOOD, "language": "de"})
    assert made.status_code == 200
    assert made.json()["name"] == "boss" and made.json()["role"] == OPERATOR and made.json()["language"] == "de"
    # Signed in right away.
    assert client.get("/api/auth/me").json()["name"] == "boss"
    assert client.get("/api/setup").json()["needs_setup"] is False
    again = client.post("/api/setup", json={"code": SETUP_CODE, "name": "other", "password": GOOD})
    assert again.status_code == 409 and again.json()["detail"]["code"] == "already_set_up"


def test_setup_refuses_a_language_nexlore_does_not_have(client: TestClient) -> None:
    refused = client.post("/api/setup", json={"code": SETUP_CODE, "name": "boss", "password": GOOD, "language": "xx"})
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "unknown_language"


def test_sign_in_and_out(client: TestClient) -> None:
    make_account("anna")
    assert client.get("/api/auth/me").status_code == 401
    assert client.get("/api/setup").json()["signed_in"] is False
    wrong = client.post("/api/auth/login", json={"name": "anna", "password": "wrong password here"})
    unknown = client.post("/api/auth/login", json={"name": "nobody", "password": "wrong password here"})
    # The same answer for a wrong password and an unknown name.
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json()["detail"] == unknown.json()["detail"]
    signed = client.post("/api/auth/login", json={"name": "ANNA ", "password": PASSWORD})
    assert signed.status_code == 200 and signed.json()["name"] == "anna"
    cookie = signed.headers["set-cookie"]
    assert "HttpOnly" in cookie and "SameSite=lax" in cookie and "Secure" not in cookie
    token = client.cookies.get(SESSION_COOKIE)
    with SessionLocal() as db:
        # The database knows the hash only.
        assert db.scalar(select(AuthSession).where(AuthSession.token_hash == token)) is None
        assert db.scalar(select(AuthSession).where(AuthSession.token_hash == hash_token(token))) is not None
    assert client.get("/api/auth/me").json()["name"] == "anna"
    assert client.get("/api/setup").json()["signed_in"] is True
    assert client.post("/api/auth/logout").status_code == 204
    client.cookies.set(SESSION_COOKIE, token)
    assert client.get("/api/auth/me").status_code == 401


PROXY = "10.9.0.5"


def _session_cookie_secure(peer: str, *protos: str) -> bool:
    """Whether the session cookie of a sign-in through ``peer`` is ``Secure``; each of ``protos`` is one line of
    ``X-Forwarded-Proto`` (none: no such header)."""
    browser = TestClient(app, base_url="http://testserver", client=(peer, 50000),
                         headers={"X-Nexlore-Client": "tab-tests000"})
    signed = browser.post("/api/auth/login", json={"name": "anna", "password": PASSWORD},
                          headers=[("X-Forwarded-Proto", proto) for proto in protos])
    assert signed.status_code == 200, signed.text
    cookies = [line for line in signed.headers.get_list("set-cookie") if line.startswith(f"{SESSION_COOKIE}=")]
    assert len(cookies) == 1
    return "secure" in [part.strip().lower() for part in cookies[0].split(";")]


def test_the_cookie_takes_https_from_a_trusted_proxy_and_from_nobody_else(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    make_account("anna")
    # Nobody is trusted from the start: the header of the proxy counts for nothing yet.
    assert get_settings().trusted_proxies == ""
    assert not _session_cookie_secure(PROXY, "https")
    monkeypatch.setattr(get_settings(), "trusted_proxies", "10.9.0.0/16")
    assert _session_cookie_secure(PROXY, "https")
    assert _session_cookie_secure(PROXY, "HTTPS")
    assert not _session_cookie_secure(PROXY, "http")
    assert not _session_cookie_secure(PROXY)
    # Not a scheme of a plain request, from the proxy neither.
    assert not _session_cookie_secure(PROXY, "wss")
    # Anybody else may write the header all day.
    assert not _session_cookie_secure("203.0.113.9", "https")
    assert not _session_cookie_secure("10.8.0.5", "https")


def test_the_cookie_goes_by_the_rightmost_value_of_the_last_header_line(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    make_account("anna")
    monkeypatch.setattr(get_settings(), "trusted_proxies", "10.9.0.0/16")
    # A visitor wrote "https" itself, the proxy appended what it saw: the proxy's value counts.
    assert not _session_cookie_secure(PROXY, "https, http")
    assert _session_cookie_secure(PROXY, "http, https")
    assert not _session_cookie_secure(PROXY, "https, gopher")
    # Of several header lines the last one.
    assert not _session_cookie_secure(PROXY, "https", "http")
    assert _session_cookie_secure(PROXY, "http", "https")


def test_cookie_secure_on_and_off_overrule_the_scheme(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    make_account("anna")
    monkeypatch.setattr(get_settings(), "trusted_proxies", "10.9.0.0/16")
    monkeypatch.setattr(get_settings(), "cookie_secure", "on")
    assert _session_cookie_secure("203.0.113.9")
    monkeypatch.setattr(get_settings(), "cookie_secure", "off")
    assert not _session_cookie_secure(PROXY, "https")


def test_an_expired_session_is_gone(client: TestClient) -> None:
    anna = make_account("anna")
    sign_in(client, anna)
    with SessionLocal() as db:
        for row in db.scalars(select(AuthSession)):
            row.expires_at = utcnow() - timedelta(seconds=1)
        db.commit()
    assert client.get("/api/auth/me").status_code == 401
    with SessionLocal() as db:
        assert db.scalar(select(AuthSession)) is None


def test_the_brake_holds_a_guesser_back(client: TestClient) -> None:
    make_account("anna")
    for _ in range(5):
        assert client.post("/api/auth/login", json={"name": "anna", "password": "wrong password"}).status_code == 401
    held = client.post("/api/auth/login", json={"name": "anna", "password": PASSWORD})
    # Even the right password is not checked while the account's count waits (the shared module, konten 0.3.10): the
    # answer is the one of a wrong password, which tells nobody that the name exists or that a guess was right.
    assert held.status_code == 401 and held.json()["detail"]["code"] == "wrong_credentials"


def test_the_account_locks_after_ten_failures_from_anywhere(client: TestClient) -> None:
    from app.security import brake

    make_account("anna")
    for number in range(MAX_FAILURES):
        # Every guess from another address: the brake per sender does not help, the lock per account does.
        brake.forget()
        response = client.post(
            "/api/auth/login", json={"name": "anna", "password": "wrong password"},
            headers={"X-Forwarded-For": f"10.0.0.{number}"},
        )
        assert response.status_code == 401
    brake.forget()
    # Locked, and saying so no more than a wrong password does (review before 1.0.0): the name stays unconfirmed.
    locked = client.post("/api/auth/login", json={"name": "anna", "password": PASSWORD})
    assert locked.status_code == 401 and locked.json()["detail"]["code"] == "wrong_credentials"
    with SessionLocal() as db:
        row = db.scalar(select(Account).where(Account.name == "anna"))
        assert row is not None
        row.locked_until = utcnow() - timedelta(seconds=1)
        db.commit()
    assert client.post("/api/auth/login", json={"name": "anna", "password": PASSWORD}).status_code == 200


def test_forwarded_for_counts_only_from_a_trusted_proxy(client: TestClient, monkeypatch) -> None:
    from app.deps import client_ip

    class Fake:
        def __init__(self, peer: str, forwarded: str) -> None:
            self.client = type("C", (), {"host": peer})()
            self.headers = {"x-forwarded-for": forwarded}

    assert client_ip(Fake("10.1.1.1", "1.2.3.4")) == "10.1.1.1"  # type: ignore[arg-type]
    monkeypatch.setattr(get_settings(), "trusted_proxies", "10.1.1.0/24")
    # The rightmost hop that is not a proxy: whatever the sender wrote left of it does not count.
    assert client_ip(Fake("10.1.1.1", "6.6.6.6, 1.2.3.4")) == "1.2.3.4"  # type: ignore[arg-type]
    assert client_ip(Fake("10.1.1.1", "1.2.3.4, 10.1.1.2")) == "1.2.3.4"  # type: ignore[arg-type]
    assert client_ip(Fake("9.9.9.9", "1.2.3.4")) == "9.9.9.9"  # type: ignore[arg-type]


def test_password_sign_in_off_keeps_the_operator_in(client: TestClient) -> None:
    make_account("anna")
    make_account("boss", OPERATOR)
    with SessionLocal() as db:
        settings_service.save(db, {"password_login": False})
    refused = client.post("/api/auth/login", json={"name": "anna", "password": PASSWORD})
    assert refused.status_code == 403 and refused.json()["detail"]["code"] == "password_login_off"
    assert client.post("/api/auth/login", json={"name": "boss", "password": PASSWORD}).status_code == 200
    assert client.get("/api/auth/methods").json() == {"password": False, "providers": [], "passkeys": True,
                                                       "forgot_mail": False}


def test_changing_the_password_ends_the_other_sessions(client: TestClient) -> None:
    anna = make_account("anna")
    other = TestClient(client.app, headers={"X-Nexlore-Client": "tab-other0000"})
    sign_in(other, anna)
    sign_in(client, anna)
    wrong = client.put("/api/auth/password", json={"current": "not the password", "new": GOOD})
    assert wrong.status_code == 401
    too_short = client.put("/api/auth/password", json={"current": PASSWORD, "new": "short"})
    assert too_short.status_code == 422
    assert client.put("/api/auth/password", json={"current": PASSWORD, "new": GOOD}).status_code == 204
    assert client.get("/api/auth/me").status_code == 200
    assert other.get("/api/auth/me").status_code == 401
    client.cookies.clear()
    assert client.post("/api/auth/login", json={"name": "anna", "password": GOOD}).status_code == 200


def test_a_wrong_current_password_counts_like_a_wrong_sign_in(client: TestClient) -> None:
    anna = make_account("anna")
    sign_in(client, anna)
    for _ in range(5):
        client.put("/api/auth/password", json={"current": "guess guess guess", "new": GOOD})
    held = client.put("/api/auth/password", json={"current": PASSWORD, "new": GOOD})
    assert held.status_code == 429


def test_the_own_language(client: TestClient) -> None:
    sign_in(client, make_account("anna"))
    assert client.put("/api/me/language", json={"language": "de"}).json()["language"] == "de"
    assert client.get("/api/auth/me").json()["language"] == "de"
    assert client.put("/api/me/language", json={"language": "fr"}).json()["language"] == "fr"
    assert client.put("/api/me/language", json={"language": "xx"}).status_code == 422
    assert client.put("/api/me/language", json={"language": ""}).json()["language"] == ""


def test_the_operator_manages_accounts(client: TestClient, operator: Account) -> None:
    anna = make_account("anna")
    listed = client.get("/api/accounts").json()
    assert [row["name"] for row in listed] == ["tester", "anna"]
    assert "password_hash" not in listed[0]
    assert client.put(f"/api/accounts/{operator.id}/role", json={"role": "member", "current_password": PASSWORD}).status_code == 409
    assert client.request("DELETE", f"/api/accounts/{operator.id}", json={"current_password": PASSWORD}).status_code == 409
    anna_client = TestClient(client.app, headers={"X-Nexlore-Client": "tab-anna00000"})
    sign_in(anna_client, anna)
    assert anna_client.get("/api/accounts").status_code == 403
    # The operator no longer sets a password (one version long 410 with the way to go), it makes a link.
    gone = client.put(f"/api/accounts/{anna.id}/password", json={"password": GOOD, "current_password": PASSWORD})
    assert gone.status_code == 410 and gone.json()["detail"]["code"] == "use_reset_link"
    made = client.post(f"/api/accounts/{anna.id}/reset-link", json={"current_password": PASSWORD})
    assert made.status_code == 201 and "/reset/" in made.json()["link"] and made.json()["sent"] is False
    assert anna_client.get("/api/auth/me").status_code == 200
    assert client.post(f"/api/accounts/{anna.id}/sign-out").status_code == 204
    assert anna_client.get("/api/auth/me").status_code == 401
    assert client.put(f"/api/accounts/{anna.id}/role", json={"role": "operator", "current_password": PASSWORD}).json()["role"] == OPERATOR
    assert client.request("DELETE", f"/api/accounts/{anna.id}", json={"current_password": PASSWORD}).status_code == 204
    # Deleted with 30 days to bring her back (the shared account module 1.1.0): listed as deleted, out at once.
    assert [(row["name"], row["deleted"]) for row in client.get("/api/accounts").json()] == [
        ("tester", False), ("anna", True)]
    assert anna_client.get("/api/auth/me").status_code == 401


def test_changes_without_the_tab_header_are_refused_even_with_a_session(client: TestClient) -> None:
    anna = make_account("anna")
    bare = TestClient(client.app)
    sign_in(bare, anna)
    # A form from another site carries the cookie but cannot add a header.
    refused = bare.put("/api/me/language", json={"language": "de"})
    assert refused.status_code == 400 and refused.json()["detail"]["code"] == "client_required"


def test_server_secrets_are_encrypted_and_bound_to_the_key(monkeypatch) -> None:
    from app.config import get_settings

    sealed = encrypt_secret("smtp password")
    assert "smtp password" not in sealed and decrypt_secret(sealed) == "smtp password"
    monkeypatch.setattr(get_settings(), "secret_key", "another key entirely")
    assert decrypt_secret(sealed) == ""


def test_a_name_is_taken_once_whatever_its_case(client: TestClient, operator: Account) -> None:
    link = client.post("/api/invites", json={}).json()["link"]
    token = link.rsplit("/", 1)[1]
    stranger = TestClient(client.app, headers={"X-Nexlore-Client": "tab-stranger0"})
    taken = stranger.post(f"/api/invite/{token}", json={"name": "Tester", "password": GOOD})
    assert taken.status_code == 409 and taken.json()["detail"]["code"] == "name_taken"
    bad = stranger.post(f"/api/invite/{token}", json={"name": "a b", "password": GOOD})
    assert bad.status_code == 422 and bad.json()["detail"]["code"] == "invalid_name"
    # The invitation is still there after both refusals.
    assert stranger.post(f"/api/invite/{token}", json={"name": "dora", "password": GOOD}).status_code == 200
