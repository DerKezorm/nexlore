"""SQLite connection and the addition of new columns at start.

There is no Alembic. New tables come from ``create_all``, new columns from ``_add_missing_columns``.
Renaming or dropping never happens automatically.
"""

from __future__ import annotations

import logging
import re
import unicodedata
from collections.abc import Iterator
from enum import Enum
from typing import Any

from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import NullPool

from . import (
    models_accounts,  # noqa: F401  (its tables belong to the schema of every start)
    models_immich,  # noqa: F401  (the table of the shared module immich)
    models_verbinden,  # noqa: F401  (the tables of the shared module verbinden)
)
from .config import get_settings
from .models import FTS_CREATE, TRI_CREATE, TRI_TABLE, Base

logger = logging.getLogger("nexlore.db")

_settings = get_settings()
_settings.data_dir.mkdir(parents=True, exist_ok=True)

#: How long a write waits for another one to finish. Every writer keeps its transactions short (a scan too, see
#: ``services/index.py``); this is the margin for a slow disk, not a wait anybody should see.
BUSY_SECONDS = 15

# No pool with an upper bound: with the default pool the sixteenth concurrent request would block the event
# loop waiting for a connection. Opening a SQLite connection costs a fraction of a millisecond.
engine = create_engine(
    f"sqlite:///{_settings.database_path}",
    connect_args={"check_same_thread": False, "timeout": BUSY_SECONDS},
    poolclass=NullPool,
    # A failed statement names its values in the exception, and exceptions reach the log: never note texts or hashes.
    hide_parameters=True,
)


@event.listens_for(engine, "connect")
def _pragmas(dbapi_connection: Any, _record: Any) -> None:
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute(f"PRAGMA busy_timeout={BUSY_SECONDS * 1000}")
    cursor.execute("PRAGMA synchronous=NORMAL")
    cursor.close()
    # SQLite's own lower() and LIKE fold only ASCII: "Ä" never met "ä". This folds like ``paths.fold``.
    dbapi_connection.create_function("nx_fold", 1, _fold, deterministic=True)
    dbapi_connection.create_function("nx_sort", 1, _sort, deterministic=True)


def _fold(value: Any) -> str | None:
    return None if value is None else unicodedata.normalize("NFC", str(value)).casefold()


#: A run of digits, compared by its value.
_DIGITS = re.compile(r"\d+")


def sort_key(value: str) -> str:
    """A text as a reader sorts it: case and accents only break ties (`Ärger` with the A, not after `Zodiac`), and
    numbers as numbers (`Topic 2` before `Topic 10`, review P4.15)."""
    folded = unicodedata.normalize("NFKD", value.casefold())
    plain = "".join(char for char in folded if not unicodedata.combining(char)).replace("ß", "ss")
    natural = _DIGITS.sub(lambda found: found.group().zfill(20), plain)
    return f"{natural}\x00{value.casefold()}"


def _sort(value: Any) -> str | None:
    return None if value is None else sort_key(str(value))


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    with SessionLocal() as session:
        yield session


def init_db() -> None:
    from .services import cursor, midword

    Base.metadata.create_all(engine)
    _add_missing_columns()
    with engine.begin() as connection:
        connection.execute(text(FTS_CREATE))
        # A trigram index of another shape (with positions and its own copy of the text) goes: it doubled the database.
        shape = connection.execute(
            text("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = :name"), {"name": TRI_TABLE}
        ).scalar()
        if shape is not None and "detail" not in shape:
            connection.execute(text(f"DROP TABLE {TRI_TABLE}"))
        connection.execute(text(TRI_CREATE))
        midword.rebuild_if_needed(connection)
        # Rows from before the change counter get their number (``services/cursor.py``).
        cursor.number_existing(connection)
    # create_all makes the indexes of new tables only; one added to an existing table comes here.
    for table in Base.metadata.sorted_tables:
        for table_index in table.indexes:
            table_index.create(engine, checkfirst=True)
    # The rights by the names of the shared module teilen (1.20.0): ``write`` is ``edit``.
    rename_rights(engine, backup=True)
    # The symbols of spaces and folders by the lucide names of the kit's catalogue (1.22.0), once, a backup first.
    from .services import backups, symbols

    symbols.migrate(engine, lambda: backups.create(kind=backups.UPDATE, note="before renaming the symbols to lucide"))
    # What the shared account module needs of a database of an older version (only adding).
    from .services import konten_wanderung

    konten_wanderung.run(engine)
    # The keys and connectors of an older version keep the rights nexlore gave them (the shared module mcp 1.1.0).
    from .routers.mcp import GROUPS
    from .services import mcp_store

    mcp_store.migrate(engine, GROUPS)


#: Where a right in a space is kept, as (table, column): the memberships, the invitations into a space, the notices
#: under "New" that name a right.
RIGHT_COLUMNS = (("memberships", "role"), ("invites", "space_role"), ("space_notices", "role"))


def rename_rights(target: Any, *, backup: bool = False) -> int:
    """The middle right of a space is ``edit`` since 1.20.0 (the names of the shared module teilen), ``write`` before.
    Turns every row of before, once; a second start finds none. Returns how many rows changed. With ``backup`` (the
    start) a backup comes first when there is something to turn: the way back to 1.19.0, which knows only ``write``."""
    if backup:
        with target.connect() as connection:
            known = set(inspect(connection).get_table_names())
            waiting = sum(
                int(connection.execute(text(f'SELECT COUNT(*) FROM "{table}" WHERE "{column}" = :old'),  # noqa: S608
                                       {"old": "write"}).scalar() or 0)
                for table, column in RIGHT_COLUMNS if table in known
            )
        if waiting:
            from .services import backups

            backups.create(kind=backups.UPDATE, note="before renaming the right write to edit")
    changed = 0
    with target.begin() as connection:
        known = set(inspect(connection).get_table_names())
        for table, column in RIGHT_COLUMNS:
            if table in known:
                # Table and column from RIGHT_COLUMNS above, never from outside.
                done = connection.execute(text(f'UPDATE "{table}" SET "{column}" = :new WHERE "{column}" = :old'),  # noqa: S608
                                          {"new": "edit", "old": "write"})
                changed += int(done.rowcount or 0)
    if changed:
        logger.info("Rights renamed write to edit rows=%s", changed)
    return changed


def _sql_literal(value: Any) -> str:
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, int | float):
        return str(value)
    if isinstance(value, Enum):
        value = value.value
    return "'" + str(value).replace("'", "''") + "'"


def _add_missing_columns() -> None:
    inspector = inspect(engine)
    missing = [
        column
        for table in Base.metadata.sorted_tables
        if inspector.has_table(table.name)
        for column in table.columns
        if column.name not in {existing["name"] for existing in inspector.get_columns(table.name)}
    ]
    if missing:
        # A schema change is the moment a backup is worth most: the way back if the new version goes wrong.
        from .services import backups

        backups.create(kind=backups.UPDATE, note="before adding columns")
    with engine.begin() as connection:
        for table in Base.metadata.sorted_tables:
            existing = {column["name"] for column in inspector.get_columns(table.name)}
            for column in table.columns:
                if column.name in existing:
                    continue
                default = None
                if column.default is not None and not callable(column.default.arg):
                    default = column.default.arg
                if not column.nullable and default is None:
                    raise RuntimeError(
                        f"Column {table.name}.{column.name} is required but has no default. "
                        "Give it a default before starting."
                    )
                column_type = column.type.compile(dialect=engine.dialect)
                statement = f'ALTER TABLE "{table.name}" ADD COLUMN "{column.name}" {column_type}'
                if default is not None:
                    statement += f" DEFAULT {_sql_literal(default)}"
                connection.execute(text(statement))
                logger.info("Added column %s.%s", table.name, column.name)
