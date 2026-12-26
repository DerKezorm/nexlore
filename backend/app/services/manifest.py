"""The manifest of the installed app, in the language of the browser.

A long press on the app's symbol (Android) or a right click on it (a desktop) shows its shortcuts, "Quick
capture", "Calendar" and "Tasks"; those names and the description come in the first language of the browser's
``Accept-Language`` that nexlore has: the ones it ships and those the operator added (``services/locales.py``).
Anything else gets English. The rest of the manifest is the file of the built interface, unchanged.

The words for the shipped languages are the ones under ``manifest`` in the interface's ``de.json``, ``en.json`` and
``fr.json`` (a test holds them the same). A language file of the operator may bring its own ``manifest`` texts, also
for a shipped language, as for every other text; what it leaves out comes from English (or from the shipped language
it lays itself over).
"""

from __future__ import annotations

import copy
from typing import Any

from . import locales

FALLBACK = "en"
KEYS = ("description", "capture", "calendar", "tasks")
SHIPPED: dict[str, dict[str, str]] = {
    "de": {"description": "Notizen als Markdown-Dateien, mit einem Graphen zum Hineinzoomen.",
           "capture": "Schnell erfassen", "calendar": "Kalender", "tasks": "Aufgaben"},
    "en": {"description": "Notes as Markdown files, with a graph to zoom into.",
           "capture": "Quick capture", "calendar": "Calendar", "tasks": "Tasks"},
    "fr": {"description": "Des notes en fichiers Markdown, avec un graphe dans lequel zoomer.",
           "capture": "Saisie rapide", "calendar": "Calendrier", "tasks": "Tâches"},
}
#: The shortcuts by their address: which word names them.
SHORTCUTS = {"/capture": "capture", "/calendar": "calendar", "/tasks": "tasks"}
#: A name on the home screen; longer is no name but a mistake in a file.
MAX_TEXT = 120


def choose(accept_language: str) -> str:
    """The first language of the browser that nexlore has (``pt-BR``, else ``pt``), else English."""
    return locales.best_match(accept_language, locales.codes()) or FALLBACK


def texts(language: str) -> dict[str, str]:
    """The words for ``language``: the operator's file over the shipped words, English for what neither has."""
    words = {**SHIPPED[FALLBACK], **SHIPPED.get(language, {})}
    try:
        section = locales.load(language).get("manifest")
    except (OSError, ValueError):  # no file of the operator for it, or none that can be used
        return words
    if isinstance(section, dict):
        for key in KEYS:
            value = section.get(key)
            if isinstance(value, str) and value.strip() and len(value) <= MAX_TEXT:
                words[key] = value.strip()
    return words


def localized(base: dict[str, Any], language: str) -> dict[str, Any]:
    """The manifest of the built interface with the words of ``language``."""
    words = texts(language)
    manifest = copy.deepcopy(base)
    manifest["lang"] = language
    manifest["description"] = words["description"]
    for shortcut in manifest.get("shortcuts") or []:
        key = SHORTCUTS.get(shortcut.get("url", "")) if isinstance(shortcut, dict) else None
        if key:
            shortcut["name"] = words[key]
            if "short_name" in shortcut:
                shortcut["short_name"] = words[key]
    return manifest
