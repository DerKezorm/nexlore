"""nexlore reads designs at nexdesign (module verbinden 0.5.0, V67, purpose ``designs.read``; "Einfügen › Design"),
against a stand-in for nexdesign behind the module's own way of asking (``reach``), connected the way the module keeps
a connection after "Verbinden" and the consent. All designs, names and addresses are made up.
"""

from __future__ import annotations

import base64
import io
import json
import re
import secrets
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.db import SessionLocal
from app.models import Account
from app.services import designs, index
from app.services.verbinden_store import VerbindenStore
from app.vendor import nexverbinden
from app.vendor.nexverbinden import reach

from .test_profile import person

DESIGN_BASE = "https://design.example.com"
GOOD = "ndsa_" + "x" * 32
POSTER = "dsg_poster1"
HREF = re.compile(r"^https://design\.example\.com/design/dsg_poster1#nexlore-design=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")


def _jpeg(color: tuple[int, int, int] = (242, 193, 78)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (96, 64), color).save(out, "JPEG")
    return out.getvalue()


class FakeNexdesign:
    """nexdesign's routes for ``designs.read``: designs by words or by id, the picture as JSON; who asked and how."""

    def __init__(self) -> None:
        self.designs = {POSTER: {"id": POSTER, "name": "Summer <b>party</b>", "updated": "2026-12-07T10:00:00+00:00",
                                 "picture": f"/api/v1/design-cards/{POSTER}/picture", "open": f"/design/{POSTER}"}}
        self.picture = _jpeg()
        self.picture_type = "image/jpeg"
        self.requests: list[httpx.Request] = []
        self.down = False
        self.more = False

    def resolve(self, host: str, _port: int) -> list[str]:
        if host != "design.example.com":
            raise reach.outbound.Unreachable(host)
        return ["93.184.216.36"]

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.down:
            raise httpx.ConnectError("refused", request=request)
        if request.headers.get("authorization") != f"Bearer {GOOD}":
            return httpx.Response(401, json={"detail": {"code": "token_invalid"}})
        path = request.url.path
        query = parse_qs(urlsplit(str(request.url)).query)
        if path == "/api/v1/design-cards":
            if "id" in query:
                return httpx.Response(200, json={"designs": [self.designs[key] for key in query["id"]
                                                             if key in self.designs], "more": False})
            words = query.get("q", [""])[0].casefold()
            found = [one for one in self.designs.values() if words in one["name"].casefold()]
            return httpx.Response(200, json={"designs": found, "more": self.more})
        if path.startswith("/api/v1/design-cards/") and path.endswith("/picture"):
            if path.split("/")[4] not in self.designs:
                return httpx.Response(404, json={"detail": {"code": "not_found"}})
            return httpx.Response(200, json={"type": self.picture_type, "data": base64.b64encode(self.picture).decode(),
                                             "name": "x", "updated": "2026-12-07T10:00:00+00:00", "pages": 2})
        return httpx.Response(404, json={"detail": {"code": "not_found"}})


def connect_nexdesign(account_id: int) -> None:
    now = datetime.now(UTC)
    with SessionLocal() as db:
        store = VerbindenStore(db)
        held = json.dumps({"access": GOOD, "refresh": "ndsr_" + secrets.token_urlsafe(16),
                           "expires": (now + timedelta(hours=1)).isoformat(), "own": "https://lore.example.com"})
        store.save(nexverbinden.Connection(
            id=secrets.token_urlsafe(16), account_id=account_id, partner="nexdesign", partner_base=DESIGN_BASE,
            partner_account="kim", uses=("designs.read",), grants=(), areas_granted=None, areas_used=None,
            held=store.seal(held), issued_access_hash=secrets.token_hex(32), issued_refresh_hash=secrets.token_hex(32),
            issued_access_expires=now + timedelta(hours=1), created_at=now))
        store.commit()


@pytest.fixture
def nexdesign(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeNexdesign]:
    stand_in = FakeNexdesign()
    monkeypatch.setattr(reach, "RESOLVER", stand_in.resolve)
    monkeypatch.setattr(reach, "TRANSPORT", httpx.MockTransport(stand_in.handle))
    designs.forget()
    yield stand_in
    designs.forget()


@pytest.fixture
def home(client: TestClient, account: Account, vault: Path) -> Path:
    """A space ``Haus`` of the signed-in operator, with a page the designs go into."""
    (vault / "Haus").mkdir(parents=True)
    (vault / "Haus" / "Fest.md").write_bytes(b"# Fest\n")
    index.scan()
    return vault / "Haus"


@pytest.fixture
def linked(account: Account, home: Path, nexdesign: FakeNexdesign) -> FakeNexdesign:
    connect_nexdesign(account.id)
    return nexdesign


def test_without_nexdesign_the_dialog_hears_not_connected(client: TestClient, home: Path, nexdesign: FakeNexdesign):
    assert client.get("/api/nexdesign/status").json() == {"connected": False}
    for answer in (client.get("/api/nexdesign/designs", params={"q": "party"}),
                   client.get(f"/api/nexdesign/designs/{POSTER}/picture"),
                   client.post("/api/nexdesign/designs", json={"note": "Haus/Fest.md", "design": POSTER})):
        assert (answer.status_code, answer.json()["detail"]["code"]) == (409, "nexdesign_not_connected")
    assert nexdesign.requests == []


def test_the_search_lists_id_name_and_when_only(client: TestClient, linked: FakeNexdesign):
    assert client.get("/api/nexdesign/status").json() == {"connected": True}
    found = client.get("/api/nexdesign/designs", params={"q": "  party  "}).json()
    # The name is passed on as text; the page shows it as text.
    assert found == {"designs": [{"id": POSTER, "name": "Summer <b>party</b>",
                                  "updated": "2026-12-07T10:00:00+00:00"}], "more": False}
    assert parse_qs(urlsplit(str(linked.requests[-1].url)).query) == {"q": ["party"], "limit": ["20"]}
    # Without words: the ones changed last, no q at all; more is passed on.
    linked.more = True
    assert client.get("/api/nexdesign/designs").json()["more"] is True
    assert parse_qs(urlsplit(str(linked.requests[-1].url)).query) == {"limit": ["20"]}
    linked.down = True
    away = client.get("/api/nexdesign/designs", params={"q": "party"})
    assert (away.status_code, away.json()["detail"]["code"]) == (502, "nexdesign_unreachable")


def test_the_small_picture_is_a_jpeg_and_only_a_jpeg(client: TestClient, linked: FakeNexdesign):
    answer = client.get(f"/api/nexdesign/designs/{POSTER}/picture")
    assert answer.status_code == 200 and answer.headers["content-type"] == "image/jpeg"
    assert answer.content == linked.picture
    assert parse_qs(urlsplit(str(linked.requests[-1].url)).query) == {"width": ["240"]}
    gone = client.get("/api/nexdesign/designs/dsg_gone/picture")
    assert (gone.status_code, gone.json()["detail"]["code"]) == (404, "design_gone")
    # What says it is a JPEG but is none (or says something else) is not passed on.
    linked.picture = b"<svg onload='alert(1)'></svg>"
    assert client.get(f"/api/nexdesign/designs/{POSTER}/picture").json()["detail"]["code"] == "nexdesign_unreachable"
    linked.picture, linked.picture_type = _jpeg(), "image/svg+xml"
    assert client.get(f"/api/nexdesign/designs/{POSTER}/picture").json()["detail"]["code"] == "nexdesign_unreachable"


def test_a_design_goes_in_as_an_attachment_of_the_page_with_a_link(client: TestClient, home: Path,
                                                                     linked: FakeNexdesign):
    made = client.post("/api/nexdesign/designs", json={"note": "Haus/Fest.md", "design": POSTER})
    assert made.status_code == 200, made.text
    placed = made.json()
    assert placed["name"] == "Summer <b>party</b>"
    assert placed["path"] == "Haus/Attachments/Summer b party b.jpg"
    assert placed["embed"] == "![[Summer b party b.jpg]]"
    assert HREF.match(placed["href"]), placed["href"]
    moment = datetime.strptime(placed["href"].rsplit("=", 1)[1], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)
    assert abs((moment - datetime.now(UTC)).total_seconds()) < 60
    assert (home / "Attachments" / "Summer b party b.jpg").read_bytes()[:3] == b"\xff\xd8\xff"
    # The picture kept is the large one, asked once; nothing but questions went to nexdesign.
    asked = [request for request in linked.requests if request.url.path.endswith("/picture")]
    assert [parse_qs(urlsplit(str(request.url)).query) for request in asked] == [{"width": ["960"]}]
    assert {request.method for request in linked.requests} == {"GET"}
    # The page itself is the editor's to write.
    assert (home / "Fest.md").read_bytes() == b"# Fest\n"


def test_auffrischen_takes_a_new_picture_only_for_the_design_of_the_connected_nexdesign(
    client: TestClient, home: Path, linked: FakeNexdesign
):
    first = client.post("/api/nexdesign/designs", json={"note": "Haus/Fest.md", "design": POSTER}).json()
    linked.picture = _jpeg((20, 90, 200))
    again = client.post("/api/nexdesign/designs",
                        json={"note": "Haus/Fest.md", "design": POSTER, "href": first["href"]})
    assert again.status_code == 200, again.text
    assert again.json()["path"] == "Haus/Attachments/Summer b party b 2.jpg"
    assert HREF.match(again.json()["href"])
    # Unchanged, the same picture is linked again (a twin in the space), nothing stored twice.
    twin = client.post("/api/nexdesign/designs", json={"note": "Haus/Fest.md", "design": POSTER,
                                                       "href": again.json()["href"]}).json()
    assert twin["path"] == again.json()["path"]
    elsewhere = first["href"].replace("design.example.com", "other.example.com")
    refused = client.post("/api/nexdesign/designs", json={"note": "Haus/Fest.md", "design": POSTER, "href": elsewhere})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "design_elsewhere")
    mixed = client.post("/api/nexdesign/designs", json={"note": "Haus/Fest.md", "design": "dsg_other",
                                                        "href": first["href"]})
    assert (mixed.status_code, mixed.json()["detail"]["code"]) == (422, "invalid_input")
    # Gone in nexdesign (or no longer readable): said, and the page keeps its picture; nothing new is stored.
    del linked.designs[POSTER]
    files = sorted(path.name for path in (home / "Attachments").iterdir())
    gone = client.post("/api/nexdesign/designs", json={"note": "Haus/Fest.md", "design": POSTER, "href": first["href"]})
    assert (gone.status_code, gone.json()["detail"]["code"]) == (404, "design_gone")
    assert sorted(path.name for path in (home / "Attachments").iterdir()) == files


def test_only_who_may_write_the_page_puts_a_design_in(client: TestClient, home: Path, linked: FakeNexdesign):
    stranger = person("sam")
    with SessionLocal() as db:
        sam = db.query(Account).filter_by(name="sam").one()
    connect_nexdesign(sam.id)
    answer = stranger.post("/api/nexdesign/designs", json={"note": "Haus/Fest.md", "design": POSTER})
    assert answer.status_code == 404
    assert [request for request in linked.requests if request.url.path.endswith("/picture")] == []
    assert not (home / "Attachments").exists()


# --- The iPhone app: ``/api/app/1/designs`` with the device's key (1.24.1) ------------------------------------------


def _device_of(who: TestClient) -> TestClient:
    """A phone paired to ``who``'s account, speaking with its key only (no cookie)."""
    from app.main import app

    paired = who.post("/api/app-pairing", json={"address": "https://lore.example.com"})
    assert paired.status_code == 201, paired.text
    secret = re.search(r"secret=([^&]+)", paired.json()["link"])
    assert secret is not None
    phone = TestClient(app, base_url="http://testserver")
    key = phone.post(f"/api/app/1/pairing/{paired.json()['id']}/key", json={"device": "Phone"},
                     headers={"X-Pairing-Secret": secret.group(1)})
    assert key.status_code == 200, key.text
    return TestClient(app, base_url="http://testserver", headers={"Authorization": f"Bearer {key.json()['key']}"})


def test_the_app_is_told_designs_and_hears_not_connected_without_nexdesign(client: TestClient, home: Path,
                                                                            nexdesign: FakeNexdesign):
    phone = _device_of(client)
    assert "designs" in phone.get("/api/app/1/hello").json()["features"]
    assert "designs" in phone.get("/api/app/1/me").json()["features"]
    assert phone.get("/api/app/1/designs/status").json() == {"connected": False}
    for answer in (phone.get("/api/app/1/designs", params={"q": "party"}),
                   phone.get(f"/api/app/1/designs/{POSTER}/picture"),
                   phone.post("/api/app/1/designs", json={"note": "Haus/Fest.md", "design": POSTER})):
        assert (answer.status_code, answer.json()["detail"]["code"]) == (409, "nexdesign_not_connected")
    assert nexdesign.requests == []
    # Without a key nothing opens; a browser's cookie opens nothing here either.
    from app.main import app

    stranger = TestClient(app, base_url="http://testserver")
    assert stranger.get("/api/app/1/designs/status").status_code == 401
    assert client.get("/api/app/1/designs/status").status_code == 401


def test_the_app_finds_sees_puts_in_and_refreshes_a_design_as_the_device(client: TestClient, home: Path,
                                                                         linked: FakeNexdesign):
    phone = _device_of(client)
    assert phone.get("/api/app/1/designs/status").json() == {"connected": True}
    found = phone.get("/api/app/1/designs", params={"q": "party"}).json()
    assert found == {"designs": [{"id": POSTER, "name": "Summer <b>party</b>",
                                  "updated": "2026-12-07T10:00:00+00:00"}], "more": False}
    small = phone.get(f"/api/app/1/designs/{POSTER}/picture")
    assert small.status_code == 200 and small.headers["content-type"] == "image/jpeg"
    assert small.content == linked.picture
    made = phone.post("/api/app/1/designs", json={"note": "Haus/Fest.md", "design": POSTER})
    assert made.status_code == 200, made.text
    placed = made.json()
    assert placed["embed"] == "![[Summer b party b.jpg]]" and placed["path"] == "Haus/Attachments/Summer b party b.jpg"
    assert HREF.match(placed["href"]), placed["href"]
    # The picture comes at once from the app's own way for files.
    picture = phone.get(f"/api/app/1/files/{placed['file']}")
    assert picture.status_code == 200 and picture.content[:3] == b"\xff\xd8\xff"
    # The version of the picture names the app as its source; the page is the app's to write.
    assert (home / "Fest.md").read_bytes() == b"# Fest\n"
    linked.picture = _jpeg((20, 90, 200))
    again = phone.post("/api/app/1/designs", json={"note": "Haus/Fest.md", "design": POSTER, "href": placed["href"]})
    assert again.status_code == 200, again.text
    assert again.json()["path"] == "Haus/Attachments/Summer b party b 2.jpg"
    del linked.designs[POSTER]
    gone = phone.post("/api/app/1/designs", json={"note": "Haus/Fest.md", "design": POSTER, "href": placed["href"]})
    assert (gone.status_code, gone.json()["detail"]["code"]) == (404, "design_gone")
    linked.down = True
    away = phone.get("/api/app/1/designs", params={"q": "party"})
    assert (away.status_code, away.json()["detail"]["code"]) == (502, "nexdesign_unreachable")


def test_the_app_puts_a_design_only_into_a_page_its_account_may_write(client: TestClient, home: Path,
                                                                      linked: FakeNexdesign):
    sam = person("sam")
    with SessionLocal() as db:
        sams = db.query(Account).filter_by(name="sam").one()
    connect_nexdesign(sams.id)
    phone = _device_of(sam)
    answer = phone.post("/api/app/1/designs", json={"note": "Haus/Fest.md", "design": POSTER})
    assert answer.status_code == 404
    assert [request for request in linked.requests if request.url.path.endswith("/picture")] == []
    assert not (home / "Attachments").exists()


def test_the_app_routes_stay_out_of_the_promise_of_app_1():
    from app.main import app

    described = app.openapi()["paths"]
    assert not [path for path in described if path.startswith("/api/app/1/designs")]
