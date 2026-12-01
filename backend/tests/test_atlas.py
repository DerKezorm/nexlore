"""The atlas of one space: what the browser packs and draws (``/api/graph/atlas``), and the chooser's counts."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models import MEMBER
from app.services import index

from .conftest import join, make_account, sign_in


def put(root: Path, rel: str, content: str) -> None:
    path = root.joinpath(*rel.split("/"))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content.encode())


@pytest.fixture
def garden(vault: Path, account: object) -> Path:
    put(vault, "Garden/Beds/Tomatoes.md", "---\ntags: [summer, plants]\n---\nTomatoes like [[Basil]]. #veg")
    put(vault, "Garden/Beds/Basil.md", "Basil next to [[Tomatoes]] #herbs/kitchen")
    put(vault, "Garden/Tools/Spade.md", "A spade for the [[Tomatoes]] and a [[photo.png]].")
    put(vault, "Garden/Tools/photo.png", "not really a picture")
    put(vault, "Garden/Plan.md", "The plan: [[Spade]] and [[Basil]] and [[Basil]] again, see [[Home/Kitchen]].")
    put(vault, "Garden/Inbox.md", "- later [[Plan]]")
    put(vault, "Home/Kitchen.md", "Herbs from [[Garden/Beds/Basil]].")
    put(vault, "Home/Hall.md", "nothing")
    put(vault, "Home/Rooms/Inbox.md", "an inbox only at the top of a space")
    put(vault, "Shed/Rake.md", "For the [[Garden/Plan]].")
    index.scan()
    return vault


def by_title(answer: dict) -> dict[str, list]:
    return {row[2]: row for row in answer["notes"]}


def test_the_atlas_has_every_note_its_links_and_where_it_leads(client: TestClient, garden: Path) -> None:
    answer = client.get("/api/graph/atlas", params={"space": "Garden"}).json()
    assert answer["space"] == "Garden" and answer["status"] == "ready" and answer["groups"] == []
    notes = by_title(answer)
    assert set(notes) == {"Tomatoes", "Basil", "Spade", "Plan", "Inbox"}, "the inbox comes, the browser leaves it off"
    assert all(len(row) == 4 for row in notes.values()), "folders: no group, the browser reads the paths"
    assert notes["Basil"][1] == "Garden/Beds/Basil.md"
    ids = {title: row[0] for title, row in notes.items()}
    pair = lambda a, b: sorted([ids[a], ids[b]])
    # Each pair once, whichever way and however often it is linked; a link to a picture is none.
    assert sorted(answer["links"]) == sorted(
        [pair("Tomatoes", "Basil"), pair("Spade", "Tomatoes"), pair("Plan", "Spade"), pair("Plan", "Basil"),
         pair("Inbox", "Plan")]
    )
    # Neighbours, other spaces too: Basil has Tomatoes, Plan and Kitchen.
    assert notes["Basil"][3] == 3 and notes["Plan"][3] == 5 and notes["Spade"][3] == 2
    assert answer["elsewhere"] == [["Home", 2], ["Shed", 1]], "Plan to Kitchen, Kitchen to Basil; Rake to Plan"


def test_tags_and_topics_say_each_note_its_group(client: TestClient, garden: Path) -> None:
    answer = client.get("/api/graph/atlas", params={"space": "Garden", "cloud": "tags"}).json()
    notes = by_title(answer)
    assert notes["Tomatoes"][4] == "t:summer", "the first tag, front matter first"
    assert notes["Basil"][4] == "t:herbs/kitchen" and notes["Spade"][4] == "untagged"
    groups = {row[0]: row for row in answer["groups"]}
    assert groups["t:herbs/kitchen"][1] == "t:herbs" and groups["t:herbs"][1] is None
    assert groups["t:herbs/kitchen"][3] == "herbs/kitchen"
    assert groups["untagged"][4] == -1 and groups["t:summer"][4] >= 0
    assert groups["t:herbs/kitchen"][4] == groups["t:herbs"][4], "a nested tag in its top tag's colour"
    topics = client.get("/api/graph/atlas", params={"space": "Garden", "cloud": "topics"}).json()
    assert topics["status"] == "ready"
    keys = {row[0] for row in topics["groups"]}
    assert all(row[4] in keys for row in topics["notes"]), "every note in a topic the answer names"


def test_the_chooser_counts_notes_without_the_inbox(client: TestClient, garden: Path) -> None:
    assert client.get("/api/graph/atlas/spaces").json()["counts"] == {"Garden": 4, "Home": 3, "Shed": 1}


def test_a_space_one_may_not_read_shows_nowhere(client: TestClient, garden: Path) -> None:
    reader = make_account("reader", MEMBER)
    other = TestClient(app, base_url="http://testserver", headers={"X-Nexlore-Client": "tab-reader00"})
    sign_in(other, reader)
    join(client, "Garden", "reader", "read")
    join(client, "Shed", "reader", "read")
    answer = other.get("/api/graph/atlas", params={"space": "Garden"}).json()
    assert answer["elsewhere"] == [["Shed", 1]], "Home is not the reader's"
    notes = by_title(answer)
    assert notes["Basil"][3] == 2 and notes["Plan"][3] == 4, "not even in the size of a dot"
    assert other.get("/api/graph/atlas/spaces").json()["counts"] == {"Garden": 4, "Shed": 1}
    shed = other.get("/api/graph/atlas", params={"space": "Shed"}).json()
    assert shed["elsewhere"] == [["Garden", 1]] and by_title(shed)["Rake"][3] == 1
    foreign = other.get("/api/graph/atlas", params={"space": "Home"})
    missing = other.get("/api/graph/atlas", params={"space": "Nowhere"})
    assert foreign.status_code == missing.status_code == 404 and foreign.json() == missing.json()
    assert "Kitchen" not in foreign.text


def test_a_paired_device_gets_the_groups_by_path_as_the_browser_has_them(client: TestClient, garden: Path) -> None:
    """1.19.0: the app lays the atlas out from its own copy; by tags or topics it asks ``GET /api/app/1/atlas`` for the
    browser's groups and each note's group by its path."""
    from .test_app_pairing import bearer, pair, phone

    key = pair(client)
    device = phone()
    assert "atlas" in device.get("/api/app/1/me", headers=bearer(key)).json()["features"]
    tags = device.get("/api/app/1/atlas", params={"space": "Garden", "cloud": "tags"}, headers=bearer(key))
    assert tags.status_code == 200, tags.text
    body = tags.json()
    assert body["space"] == "Garden" and body["cloud"] == "tags" and body["status"] == "ready"
    web = client.get("/api/graph/atlas", params={"space": "Garden", "cloud": "tags"}).json()
    assert [[g["key"], g["parent"], g["kind"], g["name"], g["slot"]] for g in body["groups"]] == web["groups"]
    placed = {row["path"]: row["group"] for row in body["notes"]}
    assert placed == {row[1]: row[4] for row in web["notes"]}, "the same group per note as in the browser"
    assert placed["Garden/Beds/Basil.md"] == "t:herbs/kitchen" and placed["Garden/Tools/Spade.md"] == "untagged"
    topics = device.get("/api/app/1/atlas", params={"space": "Garden", "cloud": "topics"}, headers=bearer(key)).json()
    assert topics["status"] == "ready"
    keys = {g["key"] for g in topics["groups"]}
    assert {row["path"] for row in topics["notes"]} == set(placed) and all(row["group"] in keys for row in topics["notes"])
    # Folders are no cloud here, a browser's cookie opens nothing, a space nobody has looks like a foreign one.
    assert device.get("/api/app/1/atlas", params={"space": "Garden", "cloud": "folders"},
                      headers=bearer(key)).status_code == 422
    assert client.get("/api/app/1/atlas", params={"space": "Garden", "cloud": "tags"}).status_code == 401
    reader = make_account("reader", MEMBER)
    other = TestClient(app, base_url="http://testserver", headers={"X-Nexlore-Client": "tab-reader00"})
    sign_in(other, reader)
    join(client, "Shed", "reader", "read")
    theirs = pair(other, "Reader's iPhone")
    foreign = device.get("/api/app/1/atlas", params={"space": "Garden", "cloud": "tags"}, headers=bearer(theirs))
    missing = device.get("/api/app/1/atlas", params={"space": "Nowhere", "cloud": "tags"}, headers=bearer(theirs))
    assert foreign.status_code == missing.status_code == 404 and foreign.json() == missing.json()
    assert device.get("/api/app/1/atlas", params={"space": "Shed", "cloud": "tags"},
                      headers=bearer(theirs)).json()["notes"] == [{"path": "Shed/Rake.md", "group": "untagged"}]
