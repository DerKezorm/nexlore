"""The symbols of spaces and folders (``services/looks``): the catalogue of the kit (ui 1.7.0,
``frontend/src/vendor/nexui/symbolCatalogue.ts``), stored as lucide names (``house``, ``code-xml``). A test compares
the two lists.

Before 1.22.0 nexlore stored 24 short names of its own (``home``, ``idea``, ``template``), drawn by itself, or
``l:`` and any of Lucide's names (``l:server``). ``migrate`` moves the stored names once (the kit's
``symbolFromAppName(name, 'nexlore')``; a lucide name the catalogue lacks stays as a bare lucide name and is drawn as
nexlore's own mark). The published iPhone app still reads the names of before: ``/api/app/1`` answers it with ``l:``
and the lucide name, which its table draws, unless it says ``X-Nex-Symbols: lucide`` (``hello.features`` names
``lucide_symbols``)."""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

from sqlalchemy import Engine, inspect, text

logger = logging.getLogger(__name__)

SYMBOLS: tuple[str, ...] = (
    "list", "list-checks", "circle-check", "star", "heart", "bookmark", "flag", "bell", "inbox", "folder",
    "archive", "archive-x", "tag", "pin", "lightbulb", "lock", "key-round", "key", "search", "funnel", "target",
    "sparkles", "zap", "infinity", "puzzle", "gem", "crown", "shield", "link", "paperclip", "trash-2", "recycle",
    "info", "circle-help", "triangle-alert", "download", "upload", "send", "calendar-check", "house", "sofa",
    "bed-double", "bath", "shower-head", "toilet", "washing-machine", "refrigerator", "lamp", "spray-can", "hammer",
    "wrench", "paintbrush", "plug", "thermometer", "flame", "door-open", "package", "mail", "shirt", "scissors",
    "armchair", "fan", "blinds", "heater", "air-vent", "warehouse", "shopping-cart", "shopping-basket",
    "shopping-bag", "store", "receipt", "barcode", "truck", "chef-hat", "utensils", "coffee", "cooking-pot",
    "carrot", "apple", "fish", "wine", "beer", "cup-soda", "glass-water", "popcorn", "microwave", "briefcase",
    "layout-dashboard", "building-2", "file-text", "clipboard", "pen", "notebook-pen", "notepad-text", "printer",
    "chart-column", "chart-pie", "phone", "message-circle", "megaphone", "signature", "id-card", "landmark",
    "calculator", "presentation", "kanban", "scale", "graduation-cap", "book", "library-big", "backpack",
    "pencil-ruler", "brain", "languages", "flask-conical", "test-tube-diagonal", "atom", "glasses", "binoculars",
    "notebook", "book-open", "book-dashed", "users", "user", "users-round", "baby", "smile", "contact", "hand",
    "thumbs-up", "user-plus", "pill", "stethoscope", "hospital", "syringe", "heart-pulse", "bandage", "eye", "ear",
    "activity", "dumbbell", "footprints", "bike", "volleyball", "trophy", "medal", "mountain", "tent", "goal",
    "music", "headphones", "guitar", "mic", "gamepad-2", "dices", "film", "play", "tv", "ticket", "camera", "image",
    "palette", "drama", "newspaper", "clapperboard", "piano", "disc-3", "car", "plane", "train-front", "bus",
    "ship", "sailboat", "fuel", "square-parking", "map", "map-pin", "compass", "luggage", "globe", "tree-palm",
    "route", "tram-front", "car-taxi-front", "plug-zap", "signpost", "hotel", "leaf", "tree-pine", "flower", "sun",
    "moon", "cloud", "cloud-rain", "snowflake", "wind", "umbrella", "droplet", "earth", "rainbow", "waves", "bug",
    "sunrise", "sunset", "cloud-sun", "cloud-lightning", "tornado", "paw-print", "dog", "cat", "bird", "rabbit",
    "turtle", "laptop", "monitor", "smartphone", "tablet", "watch", "keyboard", "mouse", "wifi", "server", "cpu",
    "battery-full", "code", "code-xml", "terminal", "database", "database-backup", "settings", "speaker", "qr-code",
    "scan", "radio", "router", "network", "hard-drive", "git-branch", "banknote", "credit-card", "wallet", "euro",
    "trending-up", "percent", "dollar-sign", "bitcoin", "trending-down", "calendar", "clock", "alarm-clock",
    "timer", "hourglass", "history", "repeat", "cake", "party-popper", "gift", "circle", "square", "triangle",
    "hexagon", "plus", "hash", "at-sign", "pentagon", "octagon", "arrow-right", "arrow-up", "refresh-cw", "x",
    "minus", "equal",
)
CATALOGUE = frozenset(SYMBOLS)

#: The kit's ``NEXLORE_NAMES``: nexlore's own names of before 1.22.0, and one lucide name newer than the apps' lucide.
OLD_NAMES: dict[str, str] = {
    "l:scan-box": "scan",
    "archive": "archive", "book": "book-open", "calendar": "calendar", "code": "code", "cooking": "cooking-pot",
    "folder": "folder", "globe": "globe", "health": "pill", "heart": "heart", "home": "house", "idea": "lightbulb",
    "image": "image", "leaf": "leaf", "lock": "lock", "money": "banknote", "music": "music",
    "school": "graduation-cap", "server": "server", "star": "star", "template": "file-text", "tool": "wrench",
    "travel": "plane", "users": "users", "work": "briefcase",
}
#: For the iPhone app of before 1.22.0: the six names of the catalogue its table of Lucide (lucide-static, as the web
#: had it) knows under another name; every other one it knows as ``l:`` and the name.
OLD_APP_NAMES: dict[str, str] = {
    "trash-2": "l:trash", "circle-help": "l:circle-question-mark", "building-2": "l:building",
    "smile": "l:face-slightly-smiling", "waves": "l:waves-horizontal", "history": "l:rotate-ccw-clock",
}

#: The setting that says the stored names are lucide names (written by ``migrate``, once).
MIGRATED = "symbol_names"
LUCIDE = "lucide"
#: The header with which an app says it reads lucide names.
HEADER = "x-nex-symbols"
FEATURE = "lucide_symbols"


def from_old(name: str) -> str:
    """The lucide name of a stored name of before 1.22.0: an own one by the kit's table, ``l:<name>`` without its
    prefix (also one the catalogue lacks: nothing is lost, the mark of nexlore stands in for it)."""
    if name in OLD_NAMES:
        return OLD_NAMES[name]
    return name.removeprefix("l:")


def from_client(name: str) -> str:
    """A symbol as a client sends it: lucide names; ``l:<name>`` and the own names that are no lucide name of the
    catalogue (``home``, ``idea``) still come from a page or a client of before 1.22.0 and are taken as they meant it.
    ``book``, ``server`` and the like are lucide names now."""
    if name.startswith("l:") or (name in OLD_NAMES and name not in CATALOGUE):
        return from_old(name)
    return name


def to_old_app(name: str | None) -> str | None:
    """A stored symbol as the iPhone app of before 1.22.0 draws it (``l:`` and the name of its table)."""
    if not name:
        return name
    return OLD_APP_NAMES.get(name, "l:" + name)


def speaks_lucide(headers: Any) -> bool:
    """True when the caller said ``X-Nex-Symbols: lucide``."""
    return str(headers.get(HEADER, "")).strip().lower() == LUCIDE


def migrate(engine: Engine, backup: Callable[[], Any] | None = None) -> int:
    """1.22.0: the stored symbols become lucide names, once (``MIGRATED``). A database with a name to rename is backed
    up first (``backup``); a new one is only marked. Answers how many rows changed. A restored backup of an older
    version has no mark and is moved at the start that swaps it in."""
    inspector = inspect(engine)
    if not inspector.has_table("settings") or not inspector.has_table("looks"):
        return 0
    with engine.connect() as connection:
        if connection.execute(text("SELECT 1 FROM settings WHERE key = :key"), {"key": MIGRATED}).first() is not None:
            return 0
        rows = connection.execute(text("SELECT id, icon FROM looks WHERE icon IS NOT NULL")).all()
    moved = {row_id: from_old(icon) for row_id, icon in rows if from_old(icon) != icon}
    if moved and backup is not None:
        # The way back if the renaming goes wrong: the whole state before it.
        backup()
    with engine.begin() as connection:
        for row_id, icon in moved.items():
            connection.execute(text("UPDATE looks SET icon = :icon WHERE id = :id"), {"icon": icon, "id": row_id})
        connection.execute(text("INSERT INTO settings (key, value) VALUES (:key, :value)"),
                           {"key": MIGRATED, "value": '"' + LUCIDE + '"'})
    if moved:
        logger.info("Symbols renamed to lucide names count=%s", len(moved))
    return len(moved)
