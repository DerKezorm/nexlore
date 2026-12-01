"""The contract of sharing, the same in every app (plan "Teilen – Modul"): the people of the server without addresses,
the dialog for who may share, sharing, changing, taking back and leaving with the app's own view following, the mail
of a new share, the guest link, and the same routes for the iPhone apps. Copied unchanged into every app."""

from __future__ import annotations

import json
from typing import Any

import pytest
from teilen_contract import catch_mail, code, package, path

LEVELS = ("busy", "read", "edit", "manage")


def _sharing(app: Any, client: Any, kind: str, thing_id: Any) -> dict[str, Any]:
    response = client.get(path(app.prefix, kind, thing_id))
    assert response.status_code == 200, response.text
    return response.json()


def _put(app: Any, client: Any, kind: str, thing_id: Any, role: str, level: str) -> Any:
    return client.put(path(app.prefix, kind, thing_id, f"/people/{app.account_id(role)}"), json={"level": level})


def _ids(answer: dict[str, Any]) -> list[str]:
    return [str(row["person"]["id"]) for row in answer["people"]]


# --- People ---------------------------------------------------------------------------------------------------------


def test_the_people_are_every_other_account_with_picture_and_name_and_never_an_address(app: Any, owner: Any) -> None:
    response = owner.get(f"{app.prefix}/people")
    assert response.status_code == 200
    people = response.json()["people"]
    ids = {str(person["id"]) for person in people}
    assert {str(app.account_id("friend")), str(app.account_id("other"))} <= ids
    assert str(app.account_id("owner")) not in ids
    for person in people:
        assert set(person) == {"id", "name", "picture", "letter", "hue", "color"}
        assert person["name"] and isinstance(person["letter"], str) and 0 <= person["hue"] < 360
    text = response.text.lower()
    assert app.address("friend").lower() not in text and app.address("other").lower() not in text


def test_a_blocked_account_is_not_offered(app: Any, owner: Any) -> None:
    app.block("other")
    ids = {str(person["id"]) for person in owner.get(f"{app.prefix}/people").json()["people"]}
    assert str(app.account_id("other")) not in ids
    assert str(app.account_id("friend")) in ids


def test_an_address_finds_exactly_its_account_without_naming_the_address(app: Any, owner: Any) -> None:
    address = app.address("friend")
    response = owner.get(f"{app.prefix}/people", params={"address": address.upper()})
    assert response.status_code == 200
    assert [str(person["id"]) for person in response.json()["people"]] == [str(app.account_id("friend"))]
    assert address.lower() not in response.text.lower()
    part = owner.get(f"{app.prefix}/people", params={"address": "x" + address})
    assert part.json()["people"] == []
    wrong = owner.get(f"{app.prefix}/people", params={"address": "no address"})
    assert wrong.status_code == 422 and code(wrong) == "share_address_invalid"


def test_nobody_signed_in_gets_nothing(app: Any, anonymous: Any) -> None:
    kind, thing_id = app.thing()
    assert anonymous.get(f"{app.prefix}/people").status_code in (401, 403)
    assert anonymous.get(path(app.prefix, kind, thing_id)).status_code in (401, 403)


# --- The dialog ----------------------------------------------------------------------------------------------------


def test_the_owner_sees_the_dialog_with_levels_of_the_module_and_itself_on_top(app: Any, owner: Any) -> None:
    kind, thing_id = app.thing()
    answer = _sharing(app, owner, kind, thing_id)
    assert answer["thing"]["kind"] == kind and str(answer["thing"]["id"]) == str(thing_id)
    assert len(answer["levels"]) >= 2 and set(answer["levels"]) <= set(LEVELS)
    assert answer["levels"] == sorted(answer["levels"], key=LEVELS.index)
    assert answer["default_level"] in answer["levels"]
    assert str(answer["owner"]["id"]) == str(app.account_id("owner"))
    assert answer["people"] == [] and answer["me"]["level"] == "owner"


def test_somebody_without_access_learns_nothing_of_the_thing(app: Any, friend: Any) -> None:
    kind, thing_id = app.thing()
    response = friend.get(path(app.prefix, kind, thing_id))
    assert response.status_code == 404 and code(response) == "share_not_found"
    assert friend.get(path(app.prefix, kind, "999999999")).status_code == 404


def test_a_thing_that_cannot_be_shared_says_so(app: Any, owner: Any) -> None:
    found = app.unshareable()
    if found is None:
        pytest.skip("the app has nothing that cannot be shared")
    response = owner.get(path(app.prefix, *found))
    assert response.status_code == 409 and code(response) == "share_not_shareable"


# --- Sharing ---------------------------------------------------------------------------------------------------------


def test_sharing_gives_access_in_the_app_and_mails_the_person_once(app: Any, owner: Any) -> None:
    kind, thing_id = app.thing()
    assert not app.sees("friend", kind, thing_id)
    level = _sharing(app, owner, kind, thing_id)["default_level"]
    with catch_mail(app) as caught:
        response = _put(app, owner, kind, thing_id, "friend", level)
        assert response.status_code == 200, response.text
        again = _put(app, owner, kind, thing_id, "friend", level)
        assert again.status_code == 200
    assert _ids(response.json()) == [str(app.account_id("friend"))]
    assert response.json()["people"][0]["level"] == level
    assert app.sees("friend", kind, thing_id)
    letters = [letter for letter in caught.letters if letter.kind == "share"]
    assert [letter.to.lower() for letter in letters] == [app.address("friend").lower()]
    assert app.address("owner").lower() not in (letters[0].text + letters[0].html).lower()


def test_a_changed_level_holds_and_mails_nothing(app: Any, owner: Any) -> None:
    kind, thing_id = app.thing()
    levels = _sharing(app, owner, kind, thing_id)["levels"]
    _put(app, owner, kind, thing_id, "friend", levels[0])
    with catch_mail(app) as caught:
        response = _put(app, owner, kind, thing_id, "friend", levels[-1])
    assert response.status_code == 200
    assert response.json()["people"][0]["level"] == levels[-1]
    assert [letter for letter in caught.letters if letter.kind == "share"] == []


def test_a_level_the_thing_does_not_offer_is_refused(app: Any, owner: Any) -> None:
    kind, thing_id = app.thing()
    offered = _sharing(app, owner, kind, thing_id)["levels"]
    for level in [*(level for level in LEVELS if level not in offered), "owner", "admin", ""]:
        response = _put(app, owner, kind, thing_id, "friend", level)
        assert response.status_code == 422 and code(response) == "share_level_invalid", level
    assert not app.sees("friend", kind, thing_id)


def test_nobody_shares_with_the_owner_or_a_blocked_or_unknown_account(app: Any, owner: Any) -> None:
    kind, thing_id = app.thing()
    level = _sharing(app, owner, kind, thing_id)["default_level"]
    mine = _put(app, owner, kind, thing_id, "owner", level)
    assert mine.status_code == 422 and code(mine) == "share_owner"
    app.block("other")
    blocked = _put(app, owner, kind, thing_id, "other", level)
    assert blocked.status_code == 404 and code(blocked) == "share_person_not_found"
    unknown = owner.put(path(app.prefix, kind, thing_id, "/people/999999999"), json={"level": level})
    assert unknown.status_code == 404 and code(unknown) == "share_person_not_found"


def test_a_person_without_manage_neither_sees_who_else_has_it_nor_shares(app: Any, owner: Any, friend: Any) -> None:
    kind, thing_id = app.thing()
    levels = [level for level in _sharing(app, owner, kind, thing_id)["levels"] if level != "manage"]
    _put(app, owner, kind, thing_id, "friend", levels[-1])
    _put(app, owner, kind, thing_id, "other", levels[0])
    seen = friend.get(path(app.prefix, kind, thing_id))
    assert seen.status_code == 403 and code(seen) == "share_not_allowed"
    assert app.address("other").lower() not in seen.text.lower()
    tried = friend.delete(path(app.prefix, kind, thing_id, f"/people/{app.account_id('other')}"))
    assert tried.status_code == 403
    assert app.sees("other", kind, thing_id)


def test_taking_a_share_back_ends_the_access_at_once(app: Any, owner: Any) -> None:
    kind, thing_id = app.thing()
    level = _sharing(app, owner, kind, thing_id)["default_level"]
    _put(app, owner, kind, thing_id, "friend", level)
    response = owner.delete(path(app.prefix, kind, thing_id, f"/people/{app.account_id('friend')}"))
    assert response.status_code == 200 and response.json()["people"] == []
    assert not app.sees("friend", kind, thing_id)
    again = owner.delete(path(app.prefix, kind, thing_id, f"/people/{app.account_id('friend')}"))
    assert again.status_code == 200


def test_a_person_leaves_on_its_own_and_the_owner_cannot(app: Any, owner: Any, friend: Any) -> None:
    kind, thing_id = app.thing()
    level = _sharing(app, owner, kind, thing_id)["default_level"]
    _put(app, owner, kind, thing_id, "friend", level)
    left = friend.delete(path(app.prefix, kind, thing_id, f"/people/{app.account_id('friend')}"))
    assert left.status_code == 204
    assert not app.sees("friend", kind, thing_id)
    stays = owner.delete(path(app.prefix, kind, thing_id, f"/people/{app.account_id('owner')}"))
    assert stays.status_code == 422 and code(stays) == "share_owner"


def test_no_answer_of_the_dialog_names_an_address(app: Any, owner: Any) -> None:
    kind, thing_id = app.thing()
    level = _sharing(app, owner, kind, thing_id)["default_level"]
    text = _put(app, owner, kind, thing_id, "friend", level).text
    text += _put(app, owner, kind, thing_id, "other", level).text
    for role in ("owner", "friend", "other"):
        assert app.address(role).lower() not in text.lower()


def test_the_checks_of_the_module_agree_with_the_app(app: Any, owner: Any) -> None:
    kind, thing_id = app.thing()
    nexteilen = package(app)
    store = app.store
    level = _sharing(app, owner, kind, thing_id)["default_level"]
    with store() as own:
        assert nexteilen.level_of(own, kind, thing_id, app.account_id("owner")) == "owner"
        assert nexteilen.level_of(own, kind, thing_id, app.account_id("friend")) is None
    _put(app, owner, kind, thing_id, "friend", level)
    with store() as own:
        assert nexteilen.level_of(own, kind, thing_id, app.account_id("friend")) == level
        assert nexteilen.may(own, kind, thing_id, app.account_id("friend"), "see")
        assert not nexteilen.may(own, kind, thing_id, app.account_id("friend"), "manage")


# --- Guest link ------------------------------------------------------------------------------------------------------


def test_a_guest_link_reads_until_it_is_revoked(app: Any, owner: Any) -> None:
    found = app.guest_thing()
    if found is None:
        pytest.skip("the app has no guest links")
    kind, thing_id = found
    app.allow_guest_links(True)
    first = _sharing(app, owner, kind, thing_id)["guest"]
    assert first["offered"] and first["allowed"] and first["link"] is None
    made = owner.put(path(app.prefix, kind, thing_id, "/guest-link"), json={"expires_on": None})
    assert made.status_code == 200, made.text
    url = made.json()["guest"]["link"]["url"]
    assert url and app.guest_opens(url)
    same = owner.put(path(app.prefix, kind, thing_id, "/guest-link"), json={"expires_on": None})
    assert same.json()["guest"]["link"]["url"] == url
    gone = owner.delete(path(app.prefix, kind, thing_id, "/guest-link"))
    assert gone.status_code == 200 and gone.json()["guest"]["link"] is None
    assert not app.guest_opens(url)
    renewed = owner.put(path(app.prefix, kind, thing_id, "/guest-link"), json={"expires_on": None})
    assert renewed.json()["guest"]["link"]["url"] != url


def test_guest_links_stop_while_the_operator_switches_them_off(app: Any, owner: Any) -> None:
    found = app.guest_thing()
    if found is None:
        pytest.skip("the app has no guest links")
    kind, thing_id = found
    app.allow_guest_links(True)
    url = owner.put(path(app.prefix, kind, thing_id, "/guest-link"), json={}).json()["guest"]["link"]["url"]
    app.allow_guest_links(False)
    assert not app.guest_opens(url)
    refused = owner.put(path(app.prefix, kind, thing_id, "/guest-link"), json={})
    assert refused.status_code == 403 and code(refused) == "share_guest_off"
    app.allow_guest_links(True)
    assert app.guest_opens(url)


def test_a_last_day_before_today_is_refused(app: Any, owner: Any) -> None:
    found = app.guest_thing()
    if found is None:
        pytest.skip("the app has no guest links")
    kind, thing_id = found
    app.allow_guest_links(True)
    past = owner.put(path(app.prefix, kind, thing_id, "/guest-link"), json={"expires_on": "2000-01-01"})
    assert past.status_code == 422 and code(past) == "share_date_past"
    wrong = owner.put(path(app.prefix, kind, thing_id, "/guest-link"), json={"expires_on": "2027-02-30"})
    assert wrong.status_code == 422 and code(wrong) == "share_date_invalid"
    later = owner.put(path(app.prefix, kind, thing_id, "/guest-link"), json={"expires_on": "2999-12-31"})
    assert later.status_code == 200 and later.json()["guest"]["link"]["expires_on"] == "2999-12-31"


def test_a_thing_without_guest_links_refuses_one(app: Any, owner: Any) -> None:
    kind, thing_id = app.thing()
    if _sharing(app, owner, kind, thing_id)["guest"]["offered"]:
        pytest.skip("the shared thing of the contract may have a guest link")
    refused = owner.put(path(app.prefix, kind, thing_id, "/guest-link"), json={})
    assert refused.status_code == 409 and code(refused) == "share_guest_not_offered"


# --- The iPhone apps ---------------------------------------------------------------------------------------------


def test_the_iphone_apps_find_the_same_routes_under_the_app_interface(app: Any, owner: Any) -> None:
    if app.app_prefix is None or app.hello is None:
        pytest.skip("the app has no app ways for sharing yet")
    device = app.device("owner")
    hello = device.get(app.hello)
    assert hello.status_code == 200 and "shares" in hello.json()["features"]
    kind, thing_id = app.thing()
    level = _sharing(app, owner, kind, thing_id)["default_level"]
    people = device.get(f"{app.app_prefix}/people")
    assert people.status_code == 200 and str(app.account_id("friend")) in json.dumps(people.json())
    shared = device.put(path(app.app_prefix, kind, thing_id, f"/people/{app.account_id('friend')}"),
                        json={"level": level})
    assert shared.status_code == 200, shared.text
    assert _sharing(app, owner, kind, thing_id) == shared.json()
    assert app.sees("friend", kind, thing_id)
    without = app.client("anonymous").get(path(app.app_prefix, kind, thing_id))
    assert without.status_code in (401, 403)
