""""Aus Immich" in nexlore beyond the module's contract (``tests/neximmich``): a file from Immich goes exactly the way
of ``POST /api/attachments``, into a note and onto a canvas.

- It lands in the attachment folder beside the note or the canvas, named by the pattern of an uploaded file
  (``uploaded_name``, ``{filename}`` is Immich's own name), and the note gets the upload's link text.
- Place and device come out of a photo, as on upload; the same content in the space is linked again.
- The limit per file, the account's storage and the right to write refuse before anything is loaded from Immich.
"""

from __future__ import annotations

import re
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.vendor.neximmich import client as immich_client

from .conftest import join
from .test_attachments import TAB, limit_of, photo, settings
from .test_profile import person

sys.path.insert(0, str(Path(__file__).resolve().parent / "neximmich"))
from fake_immich import Asset, FakeImmich, made_key

BASE = "/api/immich"


@pytest.fixture
def immich() -> Iterator[FakeImmich]:
    fake = FakeImmich()
    try:
        yield fake
    finally:
        fake.close()
        immich_client.forget()


def _open(operator: TestClient, immich: FakeImmich) -> None:
    answer = operator.put(f"{BASE}/admin", json={"allowed": True, "address": immich.address})
    assert answer.status_code == 200, answer.text


def _connect(who: TestClient, immich: FakeImmich, *assets: Asset) -> None:
    key = made_key()
    immich.library(key, *assets)
    answer = who.put(BASE, json={"key": key})
    assert answer.status_code == 200 and answer.json()["state"] == "connected", answer.text


def _take(who: TestClient, asset: Asset, **target: str) -> Any:
    return who.post(f"{BASE}/assets/{asset.id}/take", json={"form": "original", "target": target}, headers=TAB)


def _space(who: TestClient, name: str) -> str:
    assert who.post("/api/spaces", json={"name": name}).status_code == 201
    made = who.post("/api/notes", json={"folder": name, "title": "Beach"})
    assert made.status_code == 201, made.text
    return str(made.json()["path"])


def test_a_photo_lands_beside_the_note_like_an_upload_without_place_and_device(
    client: TestClient, operator: Any, vault: Path, immich: FakeImmich
) -> None:
    _open(client, immich)
    anna = person("anna")
    note = _space(anna, "Holiday")
    first = Asset(taken="2026-11-20T10:00:00+00:00", original=photo(), name="IMG_1234.JPG", mime="image/jpeg")
    again = Asset(taken="2026-11-21T10:00:00+00:00", original=photo(), name="IMG_9999.JPG", mime="image/jpeg")
    _connect(anna, immich, first, again)
    taken = _take(anna, first, note=note)
    assert taken.status_code == 201, taken.text
    body = taken.json()
    assert body["path"] == "Holiday/Attachments/IMG_1234.JPG"
    assert body["link"] == "Attachments/IMG_1234.JPG" and body["duplicate"] is False
    assert set(body["removed"]) >= {"location", "device"}
    assert b"PhoneMaker" not in (vault / "Holiday" / "Attachments" / "IMG_1234.JPG").read_bytes()
    # The same picture once more is linked again, as an upload of it would be.
    twin = _take(anna, again, note=note).json()
    assert twin["duplicate"] is True and twin["path"] == body["path"]


def test_the_pattern_of_an_uploaded_file_names_it(
    client: TestClient, operator: Any, vault: Path, immich: FakeImmich
) -> None:
    settings(uploaded_name="{note}/{filename}")
    _open(client, immich)
    anna = person("anna")
    note = _space(anna, "Holiday")
    picture = Asset(taken="2026-11-20T10:00:00+00:00", original=photo(), name="IMG_1234.JPG", mime="image/jpeg")
    _connect(anna, immich, picture)
    taken = _take(anna, picture, note=note)
    assert taken.status_code == 201, taken.text
    assert taken.json()["path"] == "Holiday/Attachments/Beach/IMG_1234.JPG"


def test_a_photo_lands_on_a_canvas_in_its_attachment_folder_without_a_link(
    client: TestClient, operator: Any, vault: Path, immich: FakeImmich
) -> None:
    _open(client, immich)
    anna = person("anna")
    _space(anna, "Holiday")
    board = anna.post("/api/canvases", json={"folder": "Holiday", "name": "Board"}).json()["path"]
    picture = Asset(taken="2026-11-20T10:00:00+00:00", original=photo(), name="IMG_1234.JPG", mime="image/jpeg")
    _connect(anna, immich, picture)
    taken = _take(anna, picture, canvas=board)
    assert taken.status_code == 201, taken.text
    assert taken.json()["path"] == "Holiday/Attachments/IMG_1234.JPG" and taken.json()["link"] == ""
    # A note is no canvas, and a place is named once.
    assert _take(anna, picture, canvas="Holiday/Beach.md").json()["detail"]["code"] == "not_a_canvas"
    both = _take(anna, picture, note="Holiday/Beach.md", canvas=board)
    assert both.status_code == 422 and both.json()["detail"]["code"] == "invalid_input"


def test_reading_only_too_large_or_storage_full_loads_nothing(
    client: TestClient, operator: Any, vault: Path, immich: FakeImmich
) -> None:
    _open(client, immich)
    anna, rita = person("anna"), person("rita")
    note = _space(anna, "Holiday")
    join(anna, "Holiday", "rita", "read")
    own = _space(rita, "Rita")
    picture = Asset(taken="2026-11-20T10:00:00+00:00", original=photo(), name="IMG_1234.JPG", mime="image/jpeg",
                    size=3 * 1024 * 1024)
    _connect(rita, immich, picture)
    refused = _take(rita, picture, note=note)
    assert refused.status_code == 403
    settings(upload_max_mb=2)
    larger = _take(rita, picture, note=own)
    assert larger.status_code == 413 and larger.json()["detail"]["code"] in {"too_large", "immich_over_limit"}
    settings(upload_max_mb=1024)
    limit_of("rita", 1)
    full = _take(rita, picture, note=own)
    assert full.status_code == 413 and full.json()["detail"]["code"] == "quota_exceeded"
    assert immich.calls("/original") == 0
    assert not (vault / "Holiday" / "Attachments").exists() and not (vault / "Rita" / "Attachments").exists()


def test_the_iphone_app_takes_into_a_note_as_the_device(
    client: TestClient, operator: Any, vault: Path, immich: FakeImmich
) -> None:
    _open(client, immich)
    anna = person("anna")
    note = _space(anna, "Holiday")
    picture = Asset(taken="2026-11-20T10:00:00+00:00", original=photo(), name="IMG_1234.JPG", mime="image/jpeg")
    _connect(anna, immich, picture)
    paired = anna.post("/api/app-pairing", json={"address": "https://lore.example.com"})
    assert paired.status_code == 201, paired.text
    secret = re.search(r"secret=([^&]+)", paired.json()["link"])
    assert secret is not None
    phone = TestClient(app, base_url="http://testserver")
    key = phone.post(f"/api/app/1/pairing/{paired.json()['id']}/key", json={"device": "Phone"},
                     headers={"X-Pairing-Secret": secret.group(1)})
    assert key.status_code == 200, key.text
    device = TestClient(app, base_url="http://testserver", headers={"Authorization": f"Bearer {key.json()['key']}"})
    assert "immich" in device.get("/api/app/1/hello").json()["features"]
    taken = device.post(f"/api/app/1/immich/assets/{picture.id}/take",
                        json={"form": "original", "target": {"note": note}})
    assert taken.status_code == 201, taken.text
    assert taken.json()["path"] == "Holiday/Attachments/IMG_1234.JPG"
