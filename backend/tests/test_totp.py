"""The second factor (taken over from nextrmnl): RFC vectors, enrolment, the two-step sign-in, replay, recovery codes,
limits, the lockout that the password step does not undo, the operator's reset, the required mode, MCP keys. Nothing
secret reaches the log."""

from __future__ import annotations

import logging
import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.db import SessionLocal
from app.main import app
from app.models import SESSION_VIA_PASSWORD, SESSION_VIA_PROVIDER, SIGN_IN_OIDC, Account
from app.security import MAX_FAILURES, SESSION_COOKIE, brake, start_session
from app.services import settings_service, totp
from app.vendor.nexkonten import factor

from .conftest import PASSWORD, make_account, sign_in

#: RFC 6238, appendix B: the ASCII seed "12345678901234567890", HMAC-SHA1, eight digits; the last six taken.
RFC_SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
RFC_VECTORS = {59: "287082", 1111111109: "081804", 1234567890: "005924", 2000000000: "279037"}


class Clock:
    """The clock the second factor sees. Advancing it is how a test reaches the next code; the pending store keeps
    its own monotonic clock and is not touched."""

    def __init__(self) -> None:
        self.offset = 0.0

    def time(self) -> float:
        return time.time() + self.offset

    def monotonic(self) -> float:
        return time.monotonic()

    def advance(self, seconds: float) -> None:
        self.offset += seconds


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    fake = Clock()
    monkeypatch.setattr(totp, "time", fake)
    # The code step checks through the shared account module, which reads the same clock.
    from app.vendor.nexkonten import factor

    monkeypatch.setattr(factor, "time", fake)
    return fake


def person(name: str) -> TestClient:
    client = TestClient(app, base_url="http://testserver", headers={"X-Nexlore-Client": f"tab-{name:0<8}"})
    sign_in(client, make_account(name))
    return client


def current_code(secret: str) -> str:
    return totp.code_at(secret, totp.time.time())


def fresh_code(secret: str, clock: Clock) -> str:
    """The code of the next time step: the one used before counts as spent."""
    clock.advance(totp.STEP_SECONDS)
    return current_code(secret)


def enrol(client: TestClient) -> tuple[str, list[str]]:
    """Enrols the signed-in account; returns the seed and the recovery codes."""
    begun = client.post("/api/auth/totp/begin")
    assert begun.status_code == 200, begun.text
    secret = begun.json()["secret"]
    assert begun.json()["uri"].startswith("otpauth://totp/nexlore:")
    # Shown as a data: image, and a browser draws an SVG there only with its namespace.
    assert begun.json()["qr_svg"].startswith('<svg xmlns="http://www.w3.org/2000/svg"')
    confirmed = client.post("/api/auth/totp/confirm", json={"code": current_code(secret), "password": PASSWORD})
    assert confirmed.status_code == 200, confirmed.text
    codes = confirmed.json()["recovery_codes"]
    assert len(codes) == factor.RECOVERY_CODES and confirmed.json()["account"]["two_factor"] is True
    return secret, codes


def password_step(client: TestClient, name: str = "tester") -> None:
    response = client.post("/api/auth/login", json={"name": name, "password": PASSWORD})
    assert response.status_code == 200, response.text
    assert response.json() == {"second_factor": True}
    cookie = response.headers.get("set-cookie", "")
    assert "nexlore_2fa=" in cookie and "HttpOnly" in cookie and "Path=/api/auth" in cookie
    assert f"{SESSION_COOKIE}=" not in cookie


def code_step(client: TestClient, code: str):
    return client.post("/api/auth/login/totp", json={"code": code})


def sign_out(client: TestClient) -> None:
    client.post("/api/auth/logout")
    client.cookies.clear()


# --- The algorithm ----------------------------------------------------------------------------------------------------


def test_codes_match_the_rfc_vectors() -> None:
    for moment, expected in RFC_VECTORS.items():
        assert totp.code_at(RFC_SEED, moment) == expected


def test_a_code_is_accepted_in_the_window_and_only_after_the_last_used_step() -> None:
    now = 1234567890
    step = now // totp.STEP_SECONDS
    assert totp.verify_code(RFC_SEED, "005924", now=now) == step
    # A step earlier and a step later still pass; two steps do not.
    assert totp.verify_code(RFC_SEED, totp.code_at(RFC_SEED, now - 30), now=now) == step - 1
    assert totp.verify_code(RFC_SEED, totp.code_at(RFC_SEED, now + 30), now=now) == step + 1
    assert totp.verify_code(RFC_SEED, totp.code_at(RFC_SEED, now + 60), now=now) is None
    assert totp.verify_code(RFC_SEED, totp.code_at(RFC_SEED, now - 60), now=now) is None
    # Replay: at or before the last accepted step is refused.
    assert totp.verify_code(RFC_SEED, "005924", after_step=step, now=now) is None
    assert totp.verify_code(RFC_SEED, "005924", after_step=step - 1, now=now) == step
    assert totp.verify_code(RFC_SEED, "00592", now=now) is None
    assert totp.verify_code(RFC_SEED, "abcdef", now=now) is None
    # An empty seed verifies nothing, not even the code everybody could work out from it.
    with pytest.raises(totp.SeedUnreadable):
        totp.verify_code("", "123456", now=now)


def test_recovery_codes_are_typed_from_paper() -> None:
    codes = totp.generate_recovery_codes()
    assert len(codes) == 8 and len(set(codes)) == 8
    for code in codes:
        head, tail = code.split("-")
        assert len(head) == 5 and len(tail) == 5
        assert not set(code.replace("-", "")) & set("0o1liO")
    stored = totp.recovery_hashes(codes)
    assert codes[0] not in stored
    remaining = totp.use_recovery(stored, codes[2].upper().replace("-", " "))
    assert remaining is not None and len(totp.load_recovery(remaining)) == 7
    assert totp.use_recovery(remaining, codes[2]) is None


# --- Enrolment --------------------------------------------------------------------------------------------------------


def test_enrolment_needs_the_password_and_a_matching_code(client: TestClient, operator: Account, clock: Clock) -> None:
    secret = client.post("/api/auth/totp/begin").json()["secret"]
    wrong_password = client.post("/api/auth/totp/confirm", json={"code": current_code(secret), "password": "not it"})
    assert wrong_password.status_code == 401 and wrong_password.json()["detail"]["code"] == "wrong_password"
    wrong_code = client.post("/api/auth/totp/confirm", json={"code": "000000", "password": PASSWORD})
    assert wrong_code.status_code == 422 and wrong_code.json()["detail"]["code"] == "totp_code_wrong"
    assert client.get("/api/auth/me").json()["two_factor"] is False

    confirmed = client.post("/api/auth/totp/confirm", json={"code": current_code(secret), "password": PASSWORD})
    assert confirmed.status_code == 200, confirmed.text
    me = client.get("/api/auth/me").json()
    assert me["two_factor"] is True and me["two_factor_recovery_left"] == factor.RECOVERY_CODES
    # On already: a second enrolment is refused until it is turned off.
    assert client.post("/api/auth/totp/begin").status_code == 409
    # The seed is stored sealed, not in the clear.
    with SessionLocal() as db:
        row = db.get(Account, operator.id)
        assert row is not None and row.totp_secret_enc and secret not in row.totp_secret_enc
        assert totp.open_seed(row.totp_secret_enc) == secret


def test_an_enrolment_runs_out(client: TestClient, operator: Account, monkeypatch: pytest.MonkeyPatch) -> None:
    secret = client.post("/api/auth/totp/begin").json()["secret"]
    monkeypatch.setattr(factor, "ENROLMENT_SECONDS", 0)
    client.post("/api/auth/totp/begin")
    late = client.post("/api/auth/totp/confirm", json={"code": current_code(secret), "password": PASSWORD})
    assert late.status_code == 410 and late.json()["detail"]["code"] == "totp_enrolment_expired"


def test_nothing_secret_reaches_the_log(
    client: TestClient, operator: Account, clock: Clock, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG):
        secret, codes = enrol(client)
        sign_out(client)
        password_step(client)
        assert code_step(client, fresh_code(secret, clock)).status_code == 200
    assert secret not in caplog.text
    for code in codes:
        assert code not in caplog.text and code.replace("-", "") not in caplog.text
    assert "Second factor turned on name=tester" in caplog.text


# --- Signing in -------------------------------------------------------------------------------------------------------


def test_sign_in_takes_two_steps(client: TestClient, operator: Account, clock: Clock) -> None:
    secret, _codes = enrol(client)
    sign_out(client)
    password_step(client)
    # The password alone signs nobody in.
    assert client.get("/api/auth/me").status_code == 401
    wrong = code_step(client, "000000")
    assert wrong.status_code == 401 and wrong.json()["detail"]["code"] == "totp_code_wrong"
    code = fresh_code(secret, clock)
    right = code_step(client, code)
    assert right.status_code == 200, right.text
    assert right.json()["name"] == "tester"
    assert client.get("/api/auth/me").status_code == 200
    # The pending cookie is gone; the code step cannot be repeated.
    assert code_step(client, code).status_code == 401


def test_the_enrolment_code_is_spent_and_a_code_works_once(client: TestClient, operator: Account, clock: Clock) -> None:
    secret, _codes = enrol(client)
    sign_out(client)
    password_step(client)
    # The code that confirmed the enrolment belongs to a step used already.
    spent = code_step(client, current_code(secret))
    assert spent.status_code == 401 and spent.json()["detail"]["code"] == "totp_code_wrong"
    code = fresh_code(secret, clock)
    assert code_step(client, code).status_code == 200
    sign_out(client)
    password_step(client)
    replayed = code_step(client, code)
    assert replayed.status_code == 401 and replayed.json()["detail"]["code"] == "totp_code_wrong"
    assert code_step(client, fresh_code(secret, clock)).status_code == 200


def test_five_wrong_codes_end_the_pending_sign_in(client: TestClient, operator: Account, clock: Clock) -> None:
    secret, _codes = enrol(client)
    sign_out(client)
    password_step(client)
    for _ in range(totp.MAX_ATTEMPTS - 1):
        assert code_step(client, "000000").json()["detail"]["code"] == "totp_code_wrong"
    last = code_step(client, "000000")
    assert last.status_code == 401 and last.json()["detail"]["code"] == "second_factor_expired"
    # Even the right code is refused now: the password has to be given again.
    code = fresh_code(secret, clock)
    again = code_step(client, code)
    assert again.status_code == 401 and again.json()["detail"]["code"] == "second_factor_expired"
    # The sender's brake is a guard of its own; lifted here to see the rest.
    brake.forget()
    password_step(client)
    assert code_step(client, code).status_code == 200


def test_the_brake_slows_a_guessing_sender(client: TestClient, operator: Account, clock: Clock) -> None:
    enrol(client)
    sign_out(client)
    password_step(client)
    for _ in range(totp.MAX_ATTEMPTS):
        code_step(client, "000000")
    password_step(client)
    # The shared module counts every code of the account (``code:<account>``, konten 0.3.10): five free, the fifth
    # starts the wait, so the next code waits.
    braked = code_step(client, "000000")
    assert braked.status_code == 429 and braked.json()["detail"]["code"] == "too_many_attempts"
    assert "retry-after" in braked.headers


def test_knowing_the_password_is_no_way_around_the_lockout(client: TestClient, operator: Account, clock: Clock) -> None:
    """A password step before every few wrong codes must not reset the count: the account locks after as many wrong
    codes as it would after wrong passwords, and then even the right code is refused."""
    secret, _codes = enrol(client)
    sign_out(client)
    wrong = 0
    while wrong < MAX_FAILURES:
        brake.forget()  # a guesser with many addresses: the brake per sender does not hold them
        password_step(client)
        for _ in range(min(totp.MAX_ATTEMPTS - 1, MAX_FAILURES - wrong)):
            code_step(client, "000000")
            wrong += 1
    brake.forget()
    locked = client.post("/api/auth/login", json={"name": "tester", "password": PASSWORD})
    # Locked, and saying no more than a wrong password does (review before 1.0.0).
    assert locked.status_code == 401 and locked.json()["detail"]["code"] == "wrong_credentials"
    with SessionLocal() as db:
        row = db.get(Account, operator.id)
        assert row is not None and row.locked_until is not None
    # A passed code is what resets the count.
    with SessionLocal() as db:
        row = db.get(Account, operator.id)
        assert row is not None
        row.locked_until = None
        row.failed_logins = 3
        db.commit()
    password_step(client)
    with SessionLocal() as db:
        row = db.get(Account, operator.id)
        assert row is not None and row.failed_logins == 3
    assert code_step(client, fresh_code(secret, clock)).status_code == 200
    with SessionLocal() as db:
        row = db.get(Account, operator.id)
        assert row is not None and row.failed_logins == 0


def test_a_recovery_code_signs_in_once(client: TestClient, operator: Account, clock: Clock) -> None:
    _secret, codes = enrol(client)
    sign_out(client)
    password_step(client)
    used = code_step(client, codes[0])
    assert used.status_code == 200, used.text
    assert used.json()["two_factor_recovery_left"] == factor.RECOVERY_CODES - 1
    sign_out(client)
    password_step(client)
    assert code_step(client, codes[0]).status_code == 401
    assert code_step(client, codes[1]).status_code == 200


def test_new_recovery_codes_replace_the_old_ones(client: TestClient, operator: Account, clock: Clock) -> None:
    _secret, old = enrol(client)
    assert client.post("/api/auth/totp/recovery", json={"password": "wrong one"}).status_code == 401
    renewed = client.post("/api/auth/totp/recovery", json={"password": PASSWORD})
    assert renewed.status_code == 200
    new = renewed.json()["recovery_codes"]
    assert len(new) == factor.RECOVERY_CODES and not set(new) & set(old)
    sign_out(client)
    password_step(client)
    assert code_step(client, old[0]).status_code == 401
    assert code_step(client, new[0]).status_code == 200


def test_turning_it_off_needs_the_password(client: TestClient, operator: Account, clock: Clock) -> None:
    enrol(client)
    assert client.post("/api/auth/totp/disable", json={"password": "wrong one"}).status_code == 401
    off = client.post("/api/auth/totp/disable", json={"password": PASSWORD})
    assert off.status_code == 200 and off.json()["two_factor"] is False
    sign_out(client)
    # One step again.
    one = client.post("/api/auth/login", json={"name": "tester", "password": PASSWORD})
    assert one.status_code == 200 and one.json()["name"] == "tester"


def test_a_seed_sealed_with_another_secret_fails_closed(
    client: TestClient, operator: Account, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    secret, _codes = enrol(client)
    sign_out(client)
    password_step(client)
    monkeypatch.setattr(totp, "decrypt_secret", lambda _stored: "")
    refused = code_step(client, fresh_code(secret, clock))
    assert refused.status_code == 401 and refused.json()["detail"]["code"] == "second_factor_unavailable"
    assert client.get("/api/auth/me").status_code == 401


def test_the_operator_resets_a_member_but_not_the_other_way_round(
    client: TestClient, operator: Account, clock: Clock
) -> None:
    anna = person("anna")
    enrol(anna)
    anna_id = anna.get("/api/auth/me").json()["id"]
    assert anna.post(f"/api/accounts/{operator.id}/totp/reset").status_code == 403
    # The operator turns their own off on the account page, not here.
    assert client.post(f"/api/accounts/{operator.id}/totp/reset", json={"current_password": PASSWORD}).status_code == 409
    reset = client.post(f"/api/accounts/{anna_id}/totp/reset", json={"current_password": PASSWORD})
    assert reset.status_code == 200 and reset.json()["two_factor"] is False
    assert client.post(f"/api/accounts/{anna_id}/totp/reset", json={"current_password": PASSWORD}).status_code == 409
    # Every session of the account ended with it.
    assert anna.get("/api/auth/me").status_code == 401
    listed = {row["name"]: row["two_factor"] for row in client.get("/api/accounts").json()}
    assert listed["anna"] is False


# --- Required by the operator ----------------------------------------------------------------------------------------


def test_required_mode_lets_an_account_without_a_second_factor_only_enrol(
    client: TestClient, operator: Account, clock: Clock
) -> None:
    anna = person("anna")
    assert anna.get("/api/spaces").status_code == 200
    # The operator switches it on only with a factor of their own: else they would lock themselves out first.
    refused = client.put("/api/settings", json={"two_factor_required": True})
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "own_second_factor_first"
    enrol(client)
    assert client.put("/api/settings", json={"two_factor_required": True}).json()["two_factor_required"] is True
    me = anna.get("/api/auth/me")
    assert me.status_code == 200 and me.json()["second_factor_setup_required"] is True
    for method, path in (("GET", "/api/spaces"), ("GET", "/api/mcp/keys"), ("PUT", "/api/me/language")):
        blocked = anna.request(method, path, json={"language": ""})
        assert blocked.status_code == 403 and blocked.json()["detail"]["code"] == "second_factor_setup_required", path
    enrol(anna)
    assert anna.get("/api/auth/me").json()["second_factor_setup_required"] is False
    assert anna.get("/api/spaces").status_code == 200


def test_an_mcp_key_waits_while_its_account_must_set_up_a_second_factor(
    client: TestClient, operator: Account, clock: Clock
) -> None:
    with SessionLocal() as db:
        settings_service.save(db, {"mcp_allowed": True})
    anna = person("anna")
    token = anna.post("/api/mcp/keys", json={"name": "agent", "level": "read"}).json()["token"]
    ping = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    program = TestClient(app, base_url="http://testserver")
    assert program.post("/api/mcp", json=ping, headers={"Authorization": f"Bearer {token}"}).status_code == 200
    enrol(client)
    client.put("/api/settings", json={"two_factor_required": True})
    assert program.post("/api/mcp", json=ping, headers={"Authorization": f"Bearer {token}"}).status_code == 401
    enrol(anna)
    assert program.post("/api/mcp", json=ping, headers={"Authorization": f"Bearer {token}"}).status_code == 200


def test_accounts_from_a_provider_set_up_no_app_and_are_spared_without_a_way_to_a_passkey(
    client: TestClient, operator: Account
) -> None:
    """konten 1.4.0: an account without a password gets no authenticator app; without a public https address no
    passkey can be added here either, so "second factor for everybody" leaves it in (nobody is shut out)."""
    with SessionLocal() as db:
        row = Account(name="idp-user", role="member", sign_in=SIGN_IN_OIDC, oidc_subject="sub-1", email="u@example.com")
        db.add(row)
        db.commit()
        token = start_session(db, row, "127.0.0.1", "tests")
    other = TestClient(app, base_url="http://testserver", headers={"X-Nexlore-Client": "tab-idpuser0"})
    other.cookies.set(SESSION_COOKIE, token)
    refused = other.post("/api/auth/totp/begin")
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "oidc_account"
    # No public address: no passkey possible, so required mode does not lock such an account out.
    enrol(client)
    assert client.put("/api/settings", json={"two_factor_required": True}).status_code == 200
    assert other.get("/api/spaces").status_code == 200
    with SessionLocal() as db:
        assert db.scalar(select(Account.totp_secret_enc).where(Account.name == "idp-user")) == ""


def test_a_waiting_setup_shows_the_same_qr_code_again(client: TestClient, operator: Account) -> None:
    """konten 0.3.4 (``factor.pending_setup``): after a reload the page gets the same secret and QR code back, until
    a code confirms it; nothing waits before ``begin`` and after the confirmation."""
    assert client.get("/api/auth/totp/setup").json() == {"waiting": False}
    begun = client.post("/api/auth/totp/begin").json()
    again = client.get("/api/auth/totp/setup").json()
    assert again["waiting"] is True
    assert (again["secret"], again["uri"], again["qr_svg"]) == (begun["secret"], begun["uri"], begun["qr_svg"])
    assert again["expires_at"] == begun["expires_at"] and begun["expires_at"]
    confirmed = client.post("/api/auth/totp/confirm", json={"code": current_code(begun["secret"]), "password": PASSWORD})
    assert confirmed.status_code == 200, confirmed.text
    assert client.get("/api/auth/totp/setup").json() == {"waiting": False}


def test_turning_it_off_goes_through_the_module_with_its_brake(client: TestClient, operator: Account) -> None:
    """konten 0.3.5 (``factor.disable_totp``): a wrong password counts at the module's brake, the right one turns
    the factor off and the next sign-in asks no code."""
    enrol(client)
    wrong = client.post("/api/auth/totp/disable", json={"password": "not the password at all"})
    assert wrong.status_code == 401 and wrong.json()["detail"]["code"] == "wrong_password"
    done = client.post("/api/auth/totp/disable", json={"password": PASSWORD})
    assert done.status_code == 200 and done.json()["two_factor"] is False
    sign_out(client)
    answer = client.post("/api/auth/login", json={"name": "tester", "password": PASSWORD})
    assert answer.status_code == 200 and "second_factor" not in answer.json()


# --- The same in every nex app (konten 1.4.0) -------------------------------------------------------------------------


def _passkey_person(name: str, *, sign_in_kind: str = "") -> TestClient:
    """A signed-in account on localhost, where the server adds passkeys without a public https address. With
    ``sign_in_kind`` an account without a password (only at its provider), its session just begun (fresh)."""
    client = TestClient(app, base_url="http://localhost", headers={"X-Nexlore-Client": f"tab-{name:0<8}"})
    if sign_in_kind:
        with SessionLocal() as db:
            row = Account(name=name, role="member", sign_in=sign_in_kind, oidc_subject=f"sub-{name}",
                          email=f"{name}@example.com")
            db.add(row)
            db.commit()
            db.expunge(row)
        sign_in(client, row)
    else:
        sign_in(client, make_account(name))
    return client


def _add_passkey(client: TestClient, password: str = PASSWORD, name: str = "Phone"):
    from .nexkonten.webauthn_device import Device

    begun = client.post("/api/auth/passkeys/begin", json={"password": password})
    assert begun.status_code == 200, begun.text
    device = Device("http://localhost", "localhost")
    return client.post("/api/auth/passkeys/finish", json={
        "token": begun.json()["token"], "credential": device.create(begun.json()["options"]), "name": name})


def _seal_app(name: str) -> None:
    """An authenticator app set up before (as an older version let an account without a password do)."""
    with SessionLocal() as db:
        row = db.scalar(select(Account).where(Account.name == name))
        assert row is not None
        row.totp_secret_enc = totp.seal_seed(RFC_SEED)
        db.commit()


def test_an_account_without_a_password_sets_up_no_app_but_turns_off_one_from_before(operator: Account) -> None:
    """Point 1: begin and confirm refuse it (``oidc_account``); an app it has from before it turns off with a fresh
    sign-in at its provider (no password), not with an older session."""
    other = _passkey_person("idp-anna", sign_in_kind=SIGN_IN_OIDC)
    for path, body in (("/api/auth/totp/begin", None), ("/api/auth/totp/confirm", {"code": "123456", "password": ""})):
        refused = other.post(path, json=body)
        assert refused.status_code == 409 and refused.json()["detail"]["code"] == "oidc_account", path
    _seal_app("idp-anna")
    from app.models import AuthSession

    with SessionLocal() as db:
        for row in db.scalars(select(AuthSession)):
            row.created_at = row.created_at.replace(year=row.created_at.year - 1)
        db.commit()
    stale = other.post("/api/auth/totp/disable", json={"password": ""})
    assert stale.status_code == 403 and stale.json()["detail"]["code"] == "fresh_sign_in_required"
    fresh = _passkey_person("idp-anna2", sign_in_kind=SIGN_IN_OIDC)
    _seal_app("idp-anna2")
    done = fresh.post("/api/auth/totp/disable", json={"password": ""})
    assert done.status_code == 200 and done.json()["two_factor"] is False


def test_new_codes_with_any_second_factor_a_passkey_alone_too(operator: Account) -> None:
    """Point 2: new codes need a second factor (``factor_missing`` without), not the app; confirmed with the password,
    an account without one with a fresh sign-in at its provider."""
    anna = _passkey_person("anna-keys")
    missing = anna.post("/api/auth/totp/recovery", json={"password": PASSWORD})
    assert missing.status_code == 409 and missing.json()["detail"]["code"] == "factor_missing"
    first = _add_passkey(anna).json()["recovery_codes"]
    assert anna.post("/api/auth/totp/recovery", json={"password": "not the password"}).status_code == 401
    renewed = anna.post("/api/auth/totp/recovery", json={"password": PASSWORD})
    assert renewed.status_code == 200, renewed.text
    codes = renewed.json()["recovery_codes"]
    assert len(codes) == factor.RECOVERY_CODES and set(codes).isdisjoint(first)
    assert renewed.json()["account"]["two_factor_recovery_left"] == factor.RECOVERY_CODES
    idp = _passkey_person("idp-keys", sign_in_kind=SIGN_IN_OIDC)
    assert _add_passkey(idp, password="").status_code == 200
    without = idp.post("/api/auth/totp/recovery", json={"password": ""})
    assert without.status_code == 200 and len(without.json()["recovery_codes"]) == factor.RECOVERY_CODES


def test_the_first_passkey_brings_the_codes_a_later_one_keeps_them(operator: Account) -> None:
    """Point 3: the first second factor brings recovery codes, also a passkey; the next passkey keeps them, and
    removing the last factor takes them along."""
    anna = _passkey_person("anna-first")
    first = _add_passkey(anna)
    assert first.status_code == 200, first.text
    assert first.json()["name"] == "Phone" and len(first.json()["recovery_codes"]) == factor.RECOVERY_CODES
    second = _add_passkey(anna, name="Laptop")
    assert second.status_code == 200 and second.json()["recovery_codes"] is None
    # An account that has the app (and its codes) gets no new ones from a passkey either.
    with_app = _passkey_person("anna-app")
    enrol(with_app)
    assert _add_passkey(with_app).json()["recovery_codes"] is None
    for key in anna.get("/api/auth/passkeys").json():
        gone = anna.request("DELETE", f"/api/auth/passkeys/{key['uid']}", json={"password": PASSWORD})
        assert gone.status_code == 200, gone.text
    assert gone.json()["two_factor_recovery_left"] == 0 and gone.json()["passkeys"] == 0


def test_a_passkey_account_with_codes_gets_the_code_field_at_sign_in(client: TestClient, operator: Account) -> None:
    """Point 4: where the operator requires a second factor (a passkey is then the second step), after the password an
    account with a passkey alone gets the code field while it has codes, and the code step takes a recovery code;
    ``code: false`` only when none are left."""
    anna = _passkey_person("anna-sign")
    codes = _add_passkey(anna).json()["recovery_codes"]
    enrol(client)
    assert client.put("/api/settings", json={"two_factor_required": True}).status_code == 200
    browser = TestClient(app, base_url="http://localhost", headers={"X-Nexlore-Client": "tab-browser0"})
    answer = browser.post("/api/auth/login", json={"name": "anna-sign", "password": PASSWORD})
    assert answer.status_code == 200 and answer.json() == {"second_factor": True, "passkey": True}
    assert code_step(browser, "000000").status_code == 401
    signed = code_step(browser, codes[0])
    assert signed.status_code == 200, signed.text
    assert browser.get("/api/auth/me").json()["two_factor_recovery_left"] == factor.RECOVERY_CODES - 1
    with SessionLocal() as db:
        row = db.scalar(select(Account).where(Account.name == "anna-sign"))
        assert row is not None
        row.totp_recovery = ""
        db.commit()
    late = TestClient(app, base_url="http://localhost", headers={"X-Nexlore-Client": "tab-browser1"})
    answer = late.post("/api/auth/login", json={"name": "anna-sign", "password": PASSWORD})
    assert answer.json() == {"second_factor": True, "passkey": True, "code": False}


def test_me_names_the_number_of_passkeys(operator: Account) -> None:
    """Point 5: ``me`` counts the passkeys (``SecurityAccount.passkeys``) and the codes of a passkey alone."""
    anna = _passkey_person("anna-count")
    me = anna.get("/api/auth/me").json()
    assert me["passkeys"] == 0 and me["two_factor_recovery_left"] == 0
    _add_passkey(anna)
    _add_passkey(anna, name="Laptop")
    me = anna.get("/api/auth/me").json()
    assert me["passkeys"] == 2 and me["two_factor"] is False and me["two_factor_recovery_left"] == factor.RECOVERY_CODES


def test_an_account_on_the_required_page_adds_a_passkey_and_is_free_then(client: TestClient, operator: Account) -> None:
    """E70: where the operator requires a second factor, the page that asks for it offers a passkey beside the app.
    Its calls answer while the session may only set a factor up; the first passkey brings the codes and ends the duty.
    (An account without a password: ``test_an_account_without_a_password_owes_a_passkey_where_one_can_be_added``.)"""
    enrol(client)
    assert client.put("/api/settings", json={"two_factor_required": True}).status_code == 200
    anna = _passkey_person("anna-owed")
    me = anna.get("/api/auth/me").json()
    assert me["second_factor_setup_required"] is True and me["factor_state"] == "required"
    assert anna.get("/api/spaces").json()["detail"]["code"] == "second_factor_setup_required"
    assert anna.get("/api/auth/passkeys").json() == []
    added = _add_passkey(anna)
    assert added.status_code == 200, added.text
    assert len(added.json()["recovery_codes"]) == factor.RECOVERY_CODES
    me = anna.get("/api/auth/me").json()
    assert me["second_factor_setup_required"] is False and me["factor_state"] == "passkey"
    assert me["passkeys"] == 1 and me["two_factor_recovery_left"] == factor.RECOVERY_CODES
    assert anna.get("/api/spaces").status_code == 200


# --- konten 1.4.0: the duty for an account without a password -----------------------------------------------------------

PUBLIC = "https://lore.example.com"


def _idp_person(name: str, *, via: str = SESSION_VIA_PASSWORD, base: str = PUBLIC) -> TestClient:
    """An account without a password (only at its provider), its session just begun (fresh): ``via`` says whether
    the provider of that sign-in is trusted with the second factor (``SESSION_VIA_PROVIDER``) or not."""
    client = TestClient(app, base_url=base, headers={"X-Nexlore-Client": f"tab-{name:0<8}"})
    with SessionLocal() as db:
        row = Account(name=name, role="member", sign_in=SIGN_IN_OIDC, oidc_subject=f"sub-{name}",
                      email=f"{name}@example.com")
        db.add(row)
        db.commit()
        client.cookies.set(SESSION_COOKIE, start_session(db, row, "127.0.0.1", "tests", via))
    return client


def _server(**values: object) -> None:
    with SessionLocal() as db:
        settings_service.save(db, values)


def _locked(client: TestClient) -> bool:
    """What ``me`` says and what the lock does, which must agree."""
    me = client.get("/api/auth/me").json()
    refused = client.get("/api/spaces")
    locked = refused.status_code == 403 and refused.json()["detail"]["code"] == "second_factor_setup_required"
    assert me["second_factor_setup_required"] is locked, me
    assert (me["factor_state"] == "required") is locked, me
    return locked


def test_an_account_without_a_password_owes_a_passkey_where_one_can_be_added(
    client: TestClient, operator: Account
) -> None:
    """konten 1.4.0 (a): the operator asks a factor of everybody, the provider is not trusted with it, the app has a
    public https address and passkeys are on: the account lands on the required page until it adds a passkey, which
    it does without a password (a fresh sign-in at its provider); then it is free."""
    enrol(client)
    _server(two_factor_required=True, public_url=PUBLIC)
    idp = _idp_person("idp-owed")
    assert _locked(idp) is True
    added = idp.post("/api/auth/passkeys/begin", json={"password": ""})
    assert added.status_code == 200, added.text
    from .nexkonten.webauthn_device import Device

    finished = idp.post("/api/auth/passkeys/finish", json={
        "token": added.json()["token"], "name": "Phone",
        "credential": Device(PUBLIC, "lore.example.com").create(added.json()["options"])})
    assert finished.status_code == 200, finished.text
    assert len(finished.json()["recovery_codes"]) == factor.RECOVERY_CODES
    assert _locked(idp) is False
    assert idp.get("/api/auth/me").json()["factor_state"] == "passkey"
    assert idp.get("/api/spaces").status_code == 200


@pytest.mark.parametrize("setting", [
    {"public_url": ""}, {"public_url": "http://lore.example.com"}, {"public_url": PUBLIC, "passkeys_allowed": False}])
def test_an_account_without_a_password_is_spared_where_no_passkey_can_be_added(
    client: TestClient, operator: Account, setting: dict[str, object]
) -> None:
    """konten 1.4.0 (b): no public address, only an http one, or passkeys switched off: no passkey can be added here,
    so the account is not shut out (``common.factor_spared``)."""
    enrol(client)
    _server(two_factor_required=True, **setting)
    idp = _idp_person("idp-spared", base="http://localhost")
    assert _locked(idp) is False
    assert idp.get("/api/auth/me").json()["factor_state"] == "none"


def test_a_sign_in_through_a_trusted_provider_is_not_locked(client: TestClient, operator: Account) -> None:
    """konten 1.4.0 (c): the same account, passkeys possible, in a session through a provider the entry trusts with
    the second factor: nothing to set up (``provider_checked``). A session through an untrusted one is locked."""
    enrol(client)
    _server(two_factor_required=True, public_url=PUBLIC)
    trusted = _idp_person("idp-trusted", via=SESSION_VIA_PROVIDER)
    assert _locked(trusted) is False
    assert trusted.get("/api/auth/me").json()["factor_state"] == "none"
    untrusted = TestClient(app, base_url=PUBLIC, headers={"X-Nexlore-Client": "tab-untrust0"})
    with SessionLocal() as db:
        row = db.scalar(select(Account).where(Account.name == "idp-trusted"))
        assert row is not None
        untrusted.cookies.set(SESSION_COOKIE, start_session(db, row, "127.0.0.1", "tests", SESSION_VIA_PASSWORD))
    assert _locked(untrusted) is True
