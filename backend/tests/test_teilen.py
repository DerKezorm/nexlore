"""Sharing a space through the shared module teilen (1.20.0): what goes beyond the module's contract for a thing without
an owner (``tests/nexteilen``, since teilen 0.1.1), the operator's space from the disk, leaving alone (the space falls
to the operator, as until 1.19.0), a deleted space, the mail and the webhook, the right ``write`` of before as
``edit``, and the ways of before that nexlore-ios and programs read.

The world: ``anna`` made ``Garden`` and manages it alone; ``bob`` and ``carl`` are members of the server; the operator
``tester`` has the space ``Disk`` from the disk (no members).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.db import SessionLocal, engine, rename_rights
from app.models import Account, Invite, Membership, Space, SpaceNotice, utcnow
from app.services import index, rights, settings_service, teilen_store
from app.vendor import nexteilen
from app.vendor.nexpost import testing

from .test_app_pairing import bearer, pair, phone
from .test_mcp import person

BASE = "/api/sharing"


def _id(name: str) -> int:
    with SessionLocal() as db:
        found = db.query(Account).filter_by(name=name).one_or_none()
        if found is not None:
            return int(found.id)
        return int(db.query(Space).filter_by(folder=name).one().id)


def _ids(answer: dict[str, Any]) -> dict[int, str]:
    return {int(row["person"]["id"]): row["level"] for row in answer["people"]}


@pytest.fixture
def world(client: TestClient, operator: object, vault: Path) -> dict[str, TestClient]:
    anna, bob, carl = person("anna"), person("bob"), person("carl")
    assert anna.post("/api/spaces", json={"name": "Garden"}).status_code == 201
    (vault / "Disk").mkdir()
    index.scan()
    return {"operator": client, "anna": anna, "bob": bob, "carl": carl}


def test_a_space_has_no_owner_and_its_manager_stands_among_those_with_access(world: dict[str, TestClient]) -> None:
    garden = _id("Garden")
    answer = world["anna"].get(f"{BASE}/space/{garden}").json()
    assert answer["thing"] == {"kind": "space", "id": garden, "name": "Garden"}
    assert answer["levels"] == ["read", "edit", "manage"] and answer["default_level"] == "read"
    assert answer["owner"] is None and answer["me"]["level"] == "manage"
    assert _ids(answer) == {_id("anna"): "manage"}
    # nexlore's public pages are its own tool: no guest link over the module.
    assert answer["guest"] == {"offered": False, "allowed": False, "link": None}
    refused = world["anna"].put(f"{BASE}/space/{garden}/guest-link", json={})
    assert refused.json()["detail"]["code"] == "share_guest_not_offered"


def test_sharing_a_space_gives_it_at_once_with_a_notice_and_the_mail_where_it_is_wanted(
    world: dict[str, TestClient],
) -> None:
    garden = _id("Garden")
    with SessionLocal() as db:
        settings_service.save(db, {"smtp_host": "smtp.example.com", "smtp_from": "lore@example.com"})
        # bob chose nothing for it, but switched mail and "Shared spaces" off; carl switched the mail of a share off.
        for name, choices in (("bob", {"email": False, "invite": False}),
                              ("carl", {"email": True, "share_mail": False})):
            row = db.query(Account).filter_by(name=name).one()
            row.email, row.notify = f"{name}@example.com", choices
        db.commit()
    with testing.catch_mail() as caught:
        for name in ("bob", "carl"):
            shared = world["anna"].put(f"{BASE}/space/{garden}/people/{_id(name)}", json={"level": "edit"})
            assert shared.status_code == 200, shared.text
    assert _ids(shared.json()) == {_id("anna"): "manage", _id("bob"): "edit", _id("carl"): "edit"}
    assert "Garden" in [row["name"] for row in world["bob"].get("/api/spaces").json()]
    # The mail of a share is on from the start, apart from the switch "Mail" and the occasion "Shared spaces" (since
    # 1.20.0, decision 8); only its own switch (My account › Notifications) stops it. Until 1.19.0 it went only with both.
    letters = [letter for letter in caught.letters if letter.kind == "share"]
    assert [letter.to for letter in letters] == ["bob@example.com"]
    assert "Garden" in letters[0].subject + letters[0].text
    [notice] = world["carl"].get("/api/notices").json()
    assert (notice["kind"], notice["space"], notice["role"]) == ("shared", "Garden", "edit")


def test_the_last_manager_stays_while_others_are_in_and_nobody_changes_the_own_right(
    world: dict[str, TestClient],
) -> None:
    garden, anna = _id("Garden"), world["anna"]
    own = anna.put(f"{BASE}/space/{garden}/people/{_id('anna')}", json={"level": "read"})
    assert (own.status_code, own.json()["detail"]["code"]) == (422, "share_self")
    anna.put(f"{BASE}/space/{garden}/people/{_id('carl')}", json={"level": "edit"})
    stays = anna.delete(f"{BASE}/space/{garden}/people/{_id('anna')}")
    assert (stays.status_code, stays.json()["detail"]["code"]) == (409, "share_last_manager")
    assert anna.get(f"{BASE}/space/{garden}").json()["me"]["leave_refused"] == "share_last_manager"
    anna.put(f"{BASE}/space/{garden}/people/{_id('bob')}", json={"level": "manage"})
    # Two managers: one may go; then the other is the last while carl is in it.
    assert anna.delete(f"{BASE}/space/{garden}/people/{_id('anna')}").status_code == 204
    last = world["bob"].delete(f"{BASE}/space/{garden}/people/{_id('bob')}")
    assert last.json()["detail"]["code"] == "share_last_manager"
    assert "Garden" not in [row["name"] for row in anna.get("/api/spaces").json()]


def test_the_only_person_leaves_a_space_and_it_falls_to_the_operator(world: dict[str, TestClient]) -> None:
    """L3: until 1.19.0 the only member could leave a space; without members it is the operator's. teilen 0.1.1 lets
    it again (``alone_may_leave``)."""
    garden, anna, operator = _id("Garden"), world["anna"], world["operator"]
    me = anna.get(f"{BASE}/space/{garden}").json()["me"]
    assert (me["may_leave"], me["leave_refused"]) == (True, None)
    assert anna.delete(f"{BASE}/space/{garden}/people/{_id('anna')}").status_code == 204
    assert "Garden" not in [row["name"] for row in anna.get("/api/spaces").json()]
    assert anna.get(f"{BASE}/space/{garden}").json()["detail"]["code"] == "share_not_found"
    with SessionLocal() as db:
        assert db.query(Membership).filter_by(space_id=garden).count() == 0
    # Without members the space is the operator's, who shares it from here as from the disk.
    assert "Garden" in [row["name"] for row in operator.get("/api/spaces").json()]
    answer = operator.get(f"{BASE}/space/{garden}").json()
    assert answer["me"]["level"] == "manage" and _ids(answer) == {_id("tester"): "manage"}
    # The operator's own "leave" of a space without members changes nothing: it stays the operator's.
    assert operator.delete(f"{BASE}/space/{garden}/people/{_id('tester')}").status_code == 204
    assert "Garden" in [row["name"] for row in operator.get("/api/spaces").json()]


def test_a_deleted_space_keeps_its_members_for_the_way_back(world: dict[str, TestClient]) -> None:
    garden, anna, bob = _id("Garden"), world["anna"], world["bob"]
    anna.put(f"{BASE}/space/{garden}/people/{_id('bob')}", json={"level": "read"})
    assert anna.delete("/api/files", params={"path": "Garden"}).status_code == 200
    # Nobody leaves it on the module's way for things in the trash, and nobody learns it is there.
    gone = bob.delete(f"{BASE}/space/{garden}/people/{_id('bob')}")
    assert (gone.status_code, gone.json()["detail"]["code"]) == (404, "share_not_found")
    assert world["operator"].delete(f"{BASE}/space/{garden}/people/{_id('tester')}").status_code == 404
    with SessionLocal() as db:
        assert {row.account_id for row in db.query(Membership).filter_by(space_id=garden)} == {_id("anna"), _id("bob")}


def test_the_checks_of_the_module_agree_with_the_rights_of_nexlore(world: dict[str, TestClient]) -> None:
    garden = _id("Garden")
    world["anna"].put(f"{BASE}/space/{garden}/people/{_id('bob')}", json={"level": "edit"})
    with SessionLocal() as db:
        store = teilen_store.space_store(db)
        for name in ("anna", "bob", "carl", "tester"):
            account = db.query(Account).filter_by(name=name).one()
            level = nexteilen.level_of(store, "space", garden, account.id)
            assert level == rights.role_in(db, account, garden), name
        assert nexteilen.may(store, "space", garden, _id("bob"), "edit")
        assert not nexteilen.may(store, "space", garden, _id("bob"), "manage")


def test_the_operators_space_from_the_disk_is_shared_by_the_operator_who_stays_in_it(
    world: dict[str, TestClient],
) -> None:
    disk = _id("Disk")
    answer = world["operator"].get(f"{BASE}/space/{disk}").json()
    assert answer["me"]["level"] == "manage" and _ids(answer) == {_id("tester"): "manage"}
    # Nobody else sees it, or learns that it is there.
    assert world["anna"].get(f"{BASE}/space/{disk}").json()["detail"]["code"] == "share_not_found"
    shared = world["operator"].put(f"{BASE}/space/{disk}/people/{_id('bob')}", json={"level": "read"})
    assert _ids(shared.json()) == {_id("tester"): "manage", _id("bob"): "read"}
    # A space with members is no longer the operator's to read, unless it is one of them; the operator of a foreign
    # space never sees its dialog.
    garden = world["operator"].get(f"{BASE}/space/{_id('Garden')}")
    assert garden.status_code == 404


def test_leaving_from_the_notice_under_new(world: dict[str, TestClient]) -> None:
    garden = _id("Garden")
    world["anna"].put(f"{BASE}/space/{garden}/people/{_id('bob')}", json={"level": "read"})
    [notice] = world["bob"].get("/api/notices").json()
    assert world["bob"].post(f"/api/notices/{notice['id']}/leave").json() == {"space": "Garden"}
    assert "Garden" not in [row["name"] for row in world["bob"].get("/api/spaces").json()]
    with SessionLocal() as db:
        assert db.get(Membership, (garden, _id("bob"))) is None


def test_a_new_right_of_the_same_person_brings_no_second_notice(world: dict[str, TestClient]) -> None:
    garden = _id("Garden")
    for level in ("read", "edit", "read"):
        world["anna"].put(f"{BASE}/space/{garden}/people/{_id('bob')}", json={"level": level})
    assert [row["kind"] for row in world["bob"].get("/api/notices").json()] == ["shared"]


def test_the_right_write_of_before_becomes_edit_once(world: dict[str, TestClient]) -> None:
    garden, bob, carl = _id("Garden"), _id("bob"), _id("carl")
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO memberships (space_id, account_id, role, created_at) "
                                "VALUES (:space, :account, 'write', CURRENT_TIMESTAMP)"),
                           {"space": garden, "account": bob})
    with SessionLocal() as db:
        db.add(Invite(token_hash="a" * 64, space_id=garden, space_role="write", created_by=_id("anna"),
                      expires_at=utcnow()))
        db.add(SpaceNotice(account_id=carl, space_id=garden, space_name="Garden", kind="invite", role="write",
                           actor="anna", actor_id=_id("anna")))
        db.commit()
    # Read before the renaming: a "write" of before already counts as "edit".
    with SessionLocal() as db:
        account = db.get(Account, bob)
        assert rights.at_least(rights.role_in(db, account, garden), "edit")
    assert rename_rights(engine) == 3
    assert rename_rights(engine) == 0
    with SessionLocal() as db:
        assert db.get(Membership, (garden, bob)).role == "edit"  # type: ignore[union-attr]
        assert db.query(Invite).one().space_role == "edit"
        assert db.query(SpaceNotice).filter_by(account_id=carl).one().role == "edit"


def test_the_ways_of_before_say_write_and_the_new_ones_edit(world: dict[str, TestClient]) -> None:
    """nexlore-ios decodes ``read``, ``write``, ``manage`` and takes anything else for ``read``: ``/api/app/1`` keeps
    saying ``write``; so does ``role`` in ``/api/v1/spaces``, beside the new ``level``. The browser says ``edit``."""
    garden = _id("Garden")
    world["anna"].put(f"{BASE}/space/{garden}/people/{_id('bob')}", json={"level": "edit"})
    assert {row["name"]: row["role"] for row in world["bob"].get("/api/spaces").json()} == {"Garden": "edit"}
    key = pair(world["bob"])
    me = phone().get("/api/app/1/me", headers=bearer(key)).json()
    assert [(space["name"], space["role"]) for space in me["spaces"]] == [("Garden", "write")]
    changes = phone().get("/api/app/1/changes", headers=bearer(key)).json()
    assert [(space["name"], space["role"]) for space in changes["spaces"]] == [("Garden", "write")]
    hello = phone().get("/api/app/1/hello", headers=bearer(key)).json()
    assert "shares" in hello["features"]
    with SessionLocal() as db:
        settings_service.save(db, {"api_tokens_allowed": True})
    token = world["bob"].post("/api/api-tokens", json={"name": "n8n", "level": "read"}).json()["secret"]
    spaces = phone().get("/api/v1/spaces", headers=bearer(token)).json()
    assert [(row["name"], row["role"], row["level"]) for row in spaces] == [("Garden", "write", "edit")]


def test_the_app_shares_with_pictures_the_app_may_open(world: dict[str, TestClient]) -> None:
    """Every account of the server is offered with its picture (decision 2); a device opens the picture of any of
    them, as the browser does, not only of those sharing a space (1.18.0)."""
    with SessionLocal() as db:
        row = db.query(Account).filter_by(name="carl").one()
        row.avatar, row.avatar_at = b"RIFF0000WEBP", utcnow()
        db.commit()
    key = pair(world["anna"])
    people = phone().get("/api/app/1/sharing/people", headers=bearer(key)).json()["people"]
    carl = next(entry for entry in people if entry["id"] == _id("carl"))
    assert carl["picture"].startswith(f"/api/app/1/avatars/{_id('carl')}?v=")
    assert "@" not in str(people)
    assert phone().get(carl["picture"], headers=bearer(key)).status_code == 200


def test_an_address_finds_only_an_account_whose_address_counts(world: dict[str, TestClient]) -> None:
    """An address waiting for its link counts for nothing (konten): typed into the search it finds nobody."""
    with SessionLocal() as db:
        for name, confirmed in (("bob", True), ("carl", False)):
            row = db.query(Account).filter_by(name=name).one()
            row.email, row.email_confirmed = f"{name}@example.com", confirmed
        db.commit()
    found = world["anna"].get(f"{BASE}/people", params={"address": "BOB@example.com"}).json()["people"]
    assert [entry["id"] for entry in found] == [_id("bob")]
    assert world["anna"].get(f"{BASE}/people", params={"address": "carl@example.com"}).json()["people"] == []
