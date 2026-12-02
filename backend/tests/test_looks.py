"""Symbols and colours of spaces and folders: who may set them, who sees them, and that they follow a folder that
moves and go with one that is trashed."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app

from .conftest import join, make_account, sign_in


def person(name: str) -> TestClient:
    client = TestClient(app, base_url="http://testserver", headers={"X-Nexlore-Client": f"tab-{name:0<8}"})
    sign_in(client, make_account(name))
    return client


@pytest.fixture
def people(client: TestClient, account: object, vault: Path) -> tuple[TestClient, TestClient, TestClient]:
    """anna manages "Garden" (with a folder "Beds/Roses"), bob reads it, carl has nothing to do with it."""
    anna, bob, carl = person("anna"), person("bob"), person("carl")
    assert anna.post("/api/spaces", json={"name": "Garden"}).status_code == 201
    assert anna.post("/api/folders", json={"parent": "Garden", "name": "Beds"}).status_code == 201
    assert anna.post("/api/folders", json={"parent": "Garden/Beds", "name": "Roses"}).status_code == 201
    join(anna, "Garden", "bob", "read")
    return anna, bob, carl


def looks_of(client: TestClient) -> dict:
    answer = client.get("/api/looks")
    assert answer.status_code == 200
    return answer.json()["looks"]


def test_a_writer_sets_symbol_and_colour_and_every_reader_sees_them(people: tuple[TestClient, TestClient, TestClient]) -> None:
    anna, bob, carl = people
    assert anna.put("/api/looks", json={"path": "Garden", "icon": "leaf", "color": "#a3e635"}).status_code == 204
    assert anna.put("/api/looks", json={"path": "Garden/Beds", "icon": "house", "color": None}).status_code == 204
    expected = {"": {"icon": "leaf", "color": "#a3e635"}, "Beds": {"icon": "house", "color": None}}
    assert looks_of(anna)["Garden"] == expected
    assert looks_of(bob)["Garden"] == expected
    # Not even the name of the space reaches somebody outside it.
    assert "Garden" not in looks_of(carl)
    # The choice comes with the lists to choose from.
    listed = anna.get("/api/looks").json()
    assert "leaf" in listed["icons"] and "#a3e635" in listed["colors"]
    assert len(listed["icons"]) == 272 and "l:car" not in listed["icons"]


def test_reading_is_not_enough_to_change_them_and_a_stranger_finds_nothing(people: tuple[TestClient, TestClient, TestClient]) -> None:
    anna, bob, carl = people
    assert bob.put("/api/looks", json={"path": "Garden/Beds", "icon": "star"}).status_code == 403
    assert carl.put("/api/looks", json={"path": "Garden/Beds", "icon": "star"}).status_code == 404
    assert "Beds" not in looks_of(anna).get("Garden", {})


def test_only_known_symbols_and_colours_and_only_folders_that_are_there(people: tuple[TestClient, TestClient, TestClient]) -> None:
    anna, _, _ = people
    # Since 1.22.0 the kit's catalogue by lucide names, and only those: a lucide name it lacks neither.
    assert anna.put("/api/looks", json={"path": "Garden", "icon": "skull"}).status_code == 422
    assert anna.put("/api/looks", json={"path": "Garden", "icon": "car"}).status_code == 204
    assert looks_of(anna)["Garden"][""]["icon"] == "car"
    assert anna.put("/api/looks", json={"path": "Garden", "icon": "test-tube-diagonal"}).status_code == 204
    assert anna.put("/api/looks", json={"path": "Garden", "icon": "l:no-such-symbol"}).status_code == 422
    assert anna.put("/api/looks", json={"path": "Garden", "icon": "l:"}).status_code == 422
    # A colour of one's own as #rrggbb, kept in lower case; nothing else.
    for wrong in ("red", "#abc", "#abcdeg", "#2dd4bf0"):
        assert anna.put("/api/looks", json={"path": "Garden", "color": wrong}).status_code == 422, wrong
    assert anna.put("/api/looks", json={"path": "Garden", "icon": "car", "color": "#12AB9f"}).status_code == 204
    assert looks_of(anna)["Garden"][""] == {"icon": "car", "color": "#12ab9f"}
    assert anna.put("/api/looks", json={"path": "Garden/Nowhere", "icon": "star"}).status_code == 404
    # A note is no folder: it has no look of its own.
    assert anna.post("/api/notes", json={"folder": "Garden", "title": "Seeds"}).status_code == 201
    assert anna.put("/api/looks", json={"path": "Garden/Seeds.md", "icon": "star"}).status_code == 404
    # Neither symbol nor colour: back to what nexlore works out.
    assert anna.put("/api/looks", json={"path": "Garden", "icon": "star"}).status_code == 204
    assert anna.put("/api/looks", json={"path": "Garden", "icon": None, "color": None}).status_code == 204
    assert looks_of(anna).get("Garden", {}) == {}


def test_they_follow_a_folder_that_moves_and_go_with_one_in_the_trash(people: tuple[TestClient, TestClient, TestClient]) -> None:
    anna, _, _ = people
    assert anna.post("/api/folders", json={"parent": "Garden", "name": "Sheds"}).status_code == 201
    # A neighbour whose name starts like the folder that moves: it stays where it is.
    assert anna.post("/api/folders", json={"parent": "Garden", "name": "Bedside"}).status_code == 201
    anna.put("/api/looks", json={"path": "Garden/Bedside", "icon": "star"})
    anna.put("/api/looks", json={"path": "Garden/Beds", "icon": "house"})
    anna.put("/api/looks", json={"path": "Garden/Beds/Roses", "icon": "heart", "color": "#fb7185"})
    anna.put("/api/looks", json={"path": "Garden/Sheds", "icon": "wrench"})
    assert anna.post("/api/move", json={"source": "Garden/Beds", "destination": "Garden/Plots"}).status_code == 200
    assert looks_of(anna)["Garden"] == {
        "Plots": {"icon": "house", "color": None},
        "Plots/Roses": {"icon": "heart", "color": "#fb7185"},
        "Sheds": {"icon": "wrench", "color": None},
        "Bedside": {"icon": "star", "color": None},
    }
    assert anna.delete("/api/files", params={"path": "Garden/Plots"}).status_code == 200
    assert anna.delete("/api/files", params={"path": "Garden/Bed"}).status_code == 404
    assert looks_of(anna)["Garden"] == {"Sheds": {"icon": "wrench", "color": None}, "Bedside": {"icon": "star", "color": None}}


def test_a_page_of_before_sends_its_names_and_they_arrive_as_it_meant_them(people: tuple[TestClient, TestClient, TestClient]) -> None:
    """1.22.0: a tab still open on the page of 1.21 sends ``l:<name>`` and the own names; ``book`` is the lucide name."""
    anna, _, _ = people
    for sent, stored in (("home", "house"), ("idea", "lightbulb"), ("template", "file-text"), ("l:server", "server"),
                         ("l:scan-box", "scan"), ("book", "book"), ("folder", "folder")):
        assert anna.put("/api/looks", json={"path": "Garden", "icon": sent}).status_code == 204, sent
        assert looks_of(anna)["Garden"][""]["icon"] == stored, sent


def test_a_symbol_moved_from_before_that_the_catalogue_lacks_may_stay(people: tuple[TestClient, TestClient, TestClient]) -> None:
    """A lucide name of before the catalogue does not hold (``sprout``) stays as it is when only the colour changes;
    it cannot be chosen anew, not even for the folder beside it."""
    from sqlalchemy import update

    from app.db import SessionLocal
    from app.models import Look

    anna, _, _ = people
    assert anna.put("/api/looks", json={"path": "Garden/Beds", "icon": "leaf"}).status_code == 204
    with SessionLocal() as db:
        db.execute(update(Look).values(icon="sprout"))
        db.commit()
    assert anna.put("/api/looks", json={"path": "Garden/Beds", "icon": "sprout", "color": "#fbbf24"}).status_code == 204
    assert looks_of(anna)["Garden"]["Beds"] == {"icon": "sprout", "color": "#fbbf24"}
    assert anna.put("/api/looks", json={"path": "Garden/Beds/Roses", "icon": "sprout"}).status_code == 422
    assert anna.put("/api/looks", json={"path": "Garden", "icon": "l:sprout"}).status_code == 422
