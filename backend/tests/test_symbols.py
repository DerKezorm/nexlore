"""1.22.0: the symbols of spaces and folders are the kit's catalogue by lucide names (``services/symbols``): the
server's list is the kit's, the names of before move once with a backup first, and the iPhone app of before reads
them as its table knows them."""

from __future__ import annotations

import re
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.db import SessionLocal
from app.services import symbols

KIT = Path(__file__).resolve().parents[2] / "frontend" / "src" / "vendor" / "nexui" / "symbolCatalogue.ts"


def test_the_list_is_the_kits_catalogue_in_its_order_and_the_old_names_its_table() -> None:
    source = KIT.read_text(encoding="utf-8")
    assert list(symbols.SYMBOLS) == re.findall(r"^  \{ name: '([^']+)'", source, re.MULTILINE)
    block = source[source.index("export const NEXLORE_NAMES"):]
    block = block[:block.index("\n}\n")]
    kit = dict(re.findall(r"^  '?([a-z:-]+)'?: '([a-z0-9-]+)',$", block, re.MULTILINE))
    assert symbols.OLD_NAMES == kit
    assert all(name in symbols.CATALOGUE for name in symbols.OLD_NAMES.values())
    assert set(symbols.OLD_APP_NAMES) <= symbols.CATALOGUE


def test_names_of_before_are_read_as_they_were_meant() -> None:
    assert [symbols.from_old(name) for name in ("home", "book", "l:book", "l:server", "l:scan-box", "l:sprout")] == [
        "house", "book-open", "book", "server", "scan", "sprout"]
    # From a client: only what cannot be a lucide name of the catalogue is read the old way.
    assert [symbols.from_client(name) for name in ("home", "book", "server", "l:key", "skull")] == [
        "house", "book", "server", "key", "skull"]
    assert [symbols.to_old_app(name) for name in ("house", "trash-2", "circle-help", None, "")] == [
        "l:house", "l:trash", "l:circle-question-mark", None, ""]


def _database(tmp_path: Path, icons: list[str | None]):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE settings (key VARCHAR(64) PRIMARY KEY, value JSON)"))
        connection.execute(text("CREATE TABLE looks (id INTEGER PRIMARY KEY, space_id INT, folder TEXT, icon TEXT, color TEXT)"))
        for number, icon in enumerate(icons):
            connection.execute(text("INSERT INTO looks (id, space_id, folder, icon, color) VALUES (:id, 1, :f, :icon, NULL)"),
                               {"id": number + 1, "f": f"F{number}", "icon": icon})
    return engine


def _icons(engine) -> list[str | None]:
    with engine.connect() as connection:
        return [row[0] for row in connection.execute(text("SELECT icon FROM looks ORDER BY id"))]


def test_the_stored_names_move_once_after_a_backup(tmp_path: Path) -> None:
    engine = _database(tmp_path, ["home", "book", "l:book", "l:server", "l:scan-box", "l:sprout", None, "folder"])
    backups: list[int] = []
    assert symbols.migrate(engine, lambda: backups.append(1)) == 6
    assert backups == [1]
    assert _icons(engine) == ["house", "book-open", "book", "server", "scan", "sprout", None, "folder"]
    # Once only: the closed book chosen afterwards stays the closed book.
    assert symbols.migrate(engine, lambda: backups.append(2)) == 0
    assert _icons(engine)[2] == "book" and backups == [1]


def test_a_database_with_nothing_to_move_is_only_marked(tmp_path: Path) -> None:
    engine = _database(tmp_path, ["folder", None])
    backups: list[int] = []
    assert symbols.migrate(engine, lambda: backups.append(1)) == 0
    assert backups == []
    with engine.begin() as connection:
        connection.execute(text("UPDATE looks SET icon = 'home' WHERE id = 1"))
    # The mark stands: a later 'home' is not taken for a name of before.
    assert symbols.migrate(engine) == 0 and _icons(engine)[0] == "home"


def test_the_start_of_the_server_moves_them(client: TestClient) -> None:
    """``init_db`` runs ``migrate``: a started server carries the mark (a new database has nothing to move)."""
    with SessionLocal() as db:
        assert db.execute(text("SELECT value FROM settings WHERE key = :key"), {"key": symbols.MIGRATED}).scalar() == '"lucide"'
