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
