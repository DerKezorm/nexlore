"""The atlas of one space (01.12.2026, the map of nexlore-ios drawn the same in the browser).

The browser packs and draws the space itself (``frontend/src/graph/atlas.ts``, the same rules as the app's
``AreaTree``/``AreaLayout``/``Pack``), so the server only says what the space holds: every note with its path, title
and number of neighbours, the links between the notes of the space, how many links lead to each other space, and for
the tag and topic clouds which group each note belongs in. Folders the browser reads from the paths.

Rights as everywhere on the map: a note's neighbours and the links to other spaces count only where the account may
read the other end, so a space it may not read shows in nothing, not even in the size of a dot.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from ..models import File, GraphGroup, GraphNode, Link, Space
from . import graphstore

#: A note of this name right at the top of a space is its inbox: a list, not a thought, so it stays off the map (as
#: in the app, ``AtlasModel.isInbox``).
INBOX_TITLES = ("Eingang", "Inbox")


def is_inbox(path: str, title: str) -> bool:
    return title in INBOX_TITLES and path.count("/") == 1


def counts(db: Session, readable: set[int]) -> dict[str, int]:
    """Notes of every readable space, the inbox left out: what the chooser shows."""
    out: dict[str, int] = {}
    if not readable:
        return out
    for name, total in db.execute(
        select(Space.folder, func.count(File.id))
        .join(File, File.space_id == Space.id)
        .where(Space.id.in_(readable), File.is_note.is_(True), File.deleted_at.is_(None))
        .group_by(Space.folder)
    ):
        out[name] = total
    for name, path, title in db.execute(
        select(Space.folder, File.path, File.title)
        .join(File, File.space_id == Space.id)
        .where(Space.id.in_(readable), File.is_note.is_(True), File.deleted_at.is_(None),
               File.title.in_(INBOX_TITLES))
    ):
        if is_inbox(path, title):
            out[name] -= 1
    return out


def _tag_groups(db: Session, space_id: int, space_name: str) -> tuple[list[list[Any]], dict[int, str]]:
    """The tag cloud as the map has it: each note under its first tag, nested tags within, the rest „untagged“."""
    notes = graphstore._load_notes(db, space_id, with_tags=True)
    root, placed = graphstore._tree("tags", space_name, notes)
    groups: list[list[Any]] = []

    def walk(group: Any, parent: str | None, slot: int) -> None:
        groups.append([group.key, parent, group.kind, group.name, slot])
        for child in group.children:
            walk(child, group.key, slot)

    # A top group picks its colour as the map's (``graphstore._colour``); the groups within it keep it.
    for child in root.children:
        walk(child, None, -1 if child.kind == "untagged" else graphstore._colour(child.key))
    return groups, placed


_TOPIC_KINDS = ("topic", "unsorted", "recent")


def _topic_groups(db: Session, space_id: int) -> tuple[list[list[Any]], dict[int, str]]:
    """The topics as worked out last (``graphstore`` keeps them with the map of the cloud): their tree, without the
    buckets a crowded topic is cut into, and which topic each note is in."""
    rows = db.execute(
        select(GraphGroup.id, GraphGroup.key, GraphGroup.parent_id, GraphGroup.kind, GraphGroup.name, GraphGroup.color)
        .where(GraphGroup.space_id == space_id, GraphGroup.cloud == "topics")
    ).all()
    by_id = {row.id: row for row in rows}
    groups: list[list[Any]] = []
    known: set[str] = set()
    for row in rows:
        if row.kind not in _TOPIC_KINDS:
            continue
        parent = by_id.get(row.parent_id) if row.parent_id is not None else None
        parent_key = parent.key if parent is not None and parent.kind in _TOPIC_KINDS else None
        groups.append([row.key, parent_key, row.kind, row.name, row.color])
        known.add(row.key)
    placed: dict[int, str] = {}
    for file_id, key in db.execute(
        select(GraphNode.file_id, GraphNode.placed).where(GraphNode.space_id == space_id, GraphNode.cloud == "topics")
    ):
        placed[file_id] = key if key in known else ("recent" if "recent" in known else "unsorted")
    if any(key == "unsorted" for key in placed.values()) and "unsorted" not in known:
        groups.append(["unsorted", None, "unsorted", "", -1])
    return groups, placed


def grouping(db: Session, space_id: int, space_name: str, cloud: str) -> tuple[str, list[list[Any]], dict[int, str]]:
    """The groups of a tag or topic cloud and each note's group (by file id); ``building`` while the topics are worked
    out (asking starts it). Folders have none: both sides read them from the paths. The browser's atlas and the app's
    (``GET /api/app/1/atlas``) take the same."""
    if cloud == "tags":
        return ("ready", *_tag_groups(db, space_id, space_name))
    if cloud == "topics":
        if graphstore.ready(space_id, "topics") != "ready":
            return "building", [], {}
        return ("ready", *_topic_groups(db, space_id))
    return "ready", [], {}


def atlas(db: Session, space_id: int, space_name: str, cloud: str, readable: set[int]) -> dict[str, Any]:
    notes: list[tuple[int, str, str]] = [tuple(row) for row in
        db.execute(
            select(File.id, File.path, File.title)
            .where(File.space_id == space_id, File.is_note.is_(True), File.deleted_at.is_(None))
            .order_by(File.id)
        )
    ]
    ids = {row[0] for row in notes}
    pairs: set[tuple[int, int]] = set()
    neighbours: dict[int, set[tuple[int, int]]] = {}

    def meet(a: int, b: int, outside: int = 0) -> None:
        # A neighbour is a note: (space it lies in, id); 0 is this space.
        neighbours.setdefault(a, set()).add((outside, b))

    for source, target in db.execute(
        select(Link.source_id, Link.target_id).where(
            Link.space_id == space_id, Link.target_id.is_not(None), Link.target_space_id.is_(None),
            Link.source_id != Link.target_id,
        )
    ):
        if source in ids and target in ids:
            pairs.add((min(source, target), max(source, target)))
            meet(source, target)
            meet(target, source)

    others = readable - {space_id}
    elsewhere: dict[str, set[tuple[int, int]]] = {}
    if others:
        far = aliased(File)
        for source, target, other_id, other in db.execute(
            select(Link.source_id, Link.target_id, far.space_id, Space.folder)
            .join(far, far.id == Link.target_id)
            .join(Space, Space.id == far.space_id)
            .where(Link.space_id == space_id, Link.target_space_id.in_(others), far.is_note.is_(True),
                   far.deleted_at.is_(None))
        ):
            if source in ids:
                elsewhere.setdefault(other, set()).add((source, target))
                meet(source, target, other_id)
        for source, target, other_id, other in db.execute(
            select(Link.source_id, Link.target_id, far.space_id, Space.folder)
            .join(far, far.id == Link.source_id)
            .join(Space, Space.id == far.space_id)
            .where(Link.target_space_id == space_id, Link.space_id.in_(others), far.is_note.is_(True),
                   far.deleted_at.is_(None))
        ):
            if target in ids:
                elsewhere.setdefault(other, set()).add((target, source))
                meet(target, source, other_id)

    status, groups, placed = grouping(db, space_id, space_name, cloud)
    result: dict[str, Any] = {"space": space_name, "cloud": cloud, "status": status}

    def grouped(file_id: int) -> list[str]:
        return [] if cloud == "folders" else [placed.get(file_id, "")]

    result["notes"] = [
        [file_id, path, title, len(neighbours.get(file_id, ())), *grouped(file_id)] for file_id, path, title in notes
    ]
    result["links"] = sorted([a, b] for a, b in pairs)
    result["elsewhere"] = sorted(([name, len(found)] for name, found in elsewhere.items()), key=lambda e: (-e[1], e[0]))
    result["groups"] = groups
    return result
