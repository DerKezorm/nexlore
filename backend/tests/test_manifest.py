"""The manifest of the installed app: its shortcuts in the language of the browser (``services/manifest.py``), and a
service worker that keeps no copy of it, which would hold them in the language of before."""

from __future__ import annotations

import json
import os
import re
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.main import _mount_frontend
from app.services import locales
from app.services import manifest as manifest_service

WEB = Path(__file__).resolve().parents[2] / "frontend"
PUBLIC = WEB / "public"


def _served(tmp_path: Path) -> TestClient:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_bytes(b"<!doctype html><title>nexlore</title>")
    shutil.copy(PUBLIC / "manifest.webmanifest", dist / "manifest.webmanifest")
    served = FastAPI()
    _mount_frontend(served, dist)
    return TestClient(served)


def test_the_service_worker_does_not_keep_the_manifest() -> None:
    worker = (PUBLIC / "sw.js").read_text(encoding="utf-8")
    shell = re.search(r"^const SHELL = \[(.*)\]$", worker, re.MULTILINE)
    assert shell and "'/theme.js'" in shell[1]
    assert "webmanifest" not in shell[1]


# --- The manifest in the language of the browser ------------------------------------------------------------

I18N = WEB / "src" / "i18n"


@pytest.fixture
def home_screen(tmp_path: Path) -> Iterator[TestClient]:
    """The built app with the real manifest, and an empty folder of the operator's languages."""
    folder = locales.locales_dir()
    folder.mkdir(parents=True, exist_ok=True)
    assert Path(os.environ["NEXLORE_LOCALES_DIR"]) == folder, "never empty a directory that is not the test's own"

    def empty() -> None:
        for old in folder.iterdir():
            old.unlink()
        locales.forget()

    empty()
    yield _served(tmp_path)
    empty()


def shortcuts(browser: TestClient, accept: str | None) -> tuple[str, list[str], dict[str, Any]]:
    answer = browser.get("/manifest.webmanifest", headers={} if accept is None else {"Accept-Language": accept})
    assert answer.status_code == 200
    manifest = answer.json()
    assert answer.headers["content-type"] == "application/manifest+json"
    assert answer.headers["cache-control"] == "no-cache" and answer.headers["vary"] == "Accept-Language"
    assert answer.headers["content-language"] == manifest["lang"]
    return manifest["lang"], [item["name"] for item in manifest["shortcuts"]], manifest


GERMAN = ("de", ["Schnell erfassen", "Kalender", "Aufgaben"])
ENGLISH = ("en", ["Quick capture", "Calendar", "Tasks"])
FRENCH = ("fr", ["Saisie rapide", "Calendrier", "Tâches"])


@pytest.mark.parametrize(("accept", "wanted"), [
    ("de", GERMAN),
    ("de-DE,de;q=0.9,en;q=0.8", GERMAN),
    ("DE-at", GERMAN),
    ("en-US,en;q=0.9,de;q=0.8", ENGLISH),
    ("fr-FR,fr;q=0.9", FRENCH),
    # The weight counts, in any case and wherever it stands; a language nexlore does not have is passed over.
    ("en;q=0.2, es;q=1, de;q=0.7", GERMAN),
    ("de;level=1;Q=0.2, en;q=0.5", ENGLISH),
    # Every entry counts; a weight that is no number from 0 to 1 makes its entry broken.
    (", ".join(f"x{i:02d}" for i in range(30)) + ", de", GERMAN),
    ("de;q=abc, de;q=2, de;q=nan, fr;q=0.1", FRENCH),
    # Unknown, none, any, refused: English.
    ("ja,zh;q=0.9", ENGLISH),
    ("", ENGLISH),
    (None, ENGLISH),
    ("*", ENGLISH),
    ("de;q=0", ENGLISH),
])
def test_the_manifest_names_the_shortcuts_in_the_language_of_the_browser(
        home_screen: TestClient, accept: str | None, wanted: tuple[str, list[str]]) -> None:
    base = json.loads((PUBLIC / "manifest.webmanifest").read_text(encoding="utf-8"))
    language, names, manifest = shortcuts(home_screen, accept)
    assert (language, names) == wanted
    assert manifest["description"] == manifest_service.SHIPPED[language]["description"]
    # Everything else is the file as it was built: the icons, the addresses.
    own = ("lang", "description", "shortcuts")
    assert {k: v for k, v in manifest.items() if k not in own} == {k: v for k, v in base.items() if k not in own}
    for now, before in zip(manifest["shortcuts"], base["shortcuts"], strict=True):
        assert {k: v for k, v in now.items() if k not in ("name", "short_name")} == {
            k: v for k, v in before.items() if k not in ("name", "short_name")}
        assert now.keys() == before.keys() and now.get("short_name", now["name"]) == now["name"]


def test_every_shortcut_of_the_manifest_has_its_words() -> None:
    """A shortcut added to the file without words here would stay English everywhere."""
    base = json.loads((PUBLIC / "manifest.webmanifest").read_text(encoding="utf-8"))
    assert {item["url"] for item in base["shortcuts"]} == set(manifest_service.SHORTCUTS)
    # The file speaks English, the words of the fallback.
    english = manifest_service.SHIPPED["en"]
    assert base["description"] == english["description"]
    assert [item["name"] for item in base["shortcuts"]] == [
        english[manifest_service.SHORTCUTS[item["url"]]] for item in base["shortcuts"]]


def test_a_language_the_operator_added_names_the_shortcuts_too(home_screen: TestClient) -> None:
    folder = locales.locales_dir()

    def put(name: str, content: str) -> None:
        (folder / name).write_text(content, encoding="utf-8")

    # A key left out: English; a name far too long is no name.
    put("es.json", json.dumps({"_meta": {"name": "Español"}, "manifest": {"capture": "Uno", "calendar": "x" * 500}}))
    put("pt.json", json.dumps({"manifest": {"capture": "Um"}}))
    put("pt-BR.json", json.dumps({"manifest": {"capture": "Um BR"}}))
    put("de.json", json.dumps({"manifest": {"capture": "Eigenes"}}))
    put("nl.json", "{ broken")
    locales.forget()
    rest = ENGLISH[1][1:]
    assert shortcuts(home_screen, "es-ES,es;q=0.9")[:2] == ("es", ["Uno", *rest])
    # A region with a file of its own comes before the language alone and does not leak to other regions.
    assert shortcuts(home_screen, "pt-br,pt;q=0.9")[:2] == ("pt-BR", ["Um BR", *rest])
    assert shortcuts(home_screen, "pt-PT")[:2] == ("pt", ["Um", *rest])
    # A file for a shipped language lays itself over the shipped words.
    assert shortcuts(home_screen, "de")[:2] == ("de", ["Eigenes", *GERMAN[1][1:]])
    # A broken file is no language nexlore has.
    assert shortcuts(home_screen, "nl")[:2] == ENGLISH


def test_the_words_of_the_server_are_those_of_the_interface() -> None:
    """The template of a new language is the interface's en.json: its ``manifest`` section is what a translator sees."""
    assert set(manifest_service.SHIPPED) == set(locales.nexsprachen.current().built_in)
    for language, words in manifest_service.SHIPPED.items():
        shipped = json.loads((I18N / f"{language}.json").read_text(encoding="utf-8"))["manifest"]
        assert shipped == words and set(words) == set(manifest_service.KEYS), language
