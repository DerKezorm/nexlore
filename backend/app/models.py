"""The data model.

The Markdown files are the truth. What the database holds about them (index, links, tags) can be rebuilt from the
files at any time; the history (``versions``) and the trash cannot, they exist only here.

Every file in the vault has a row in ``files``, notes and other files alike: links point at pictures and PDFs too.
A row keeps its id across renames, so versions and backlinks follow a note wherever it moves. A deleted file keeps
its row with ``deleted_at`` set; that is the trash.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, ClassVar

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.types import TypeDecorator


def utcnow() -> datetime:
    return datetime.now(UTC)


def _default_storage_limit(context: Any) -> int | None:
    """The storage limit a new account starts with: the server's setting ``quota_mb`` (0: none), read on the
    connection that inserts it."""
    from .services.konten_wanderung import megabytes

    raw = context.connection.exec_driver_sql("SELECT value FROM settings WHERE key = 'quota_mb'").scalar()
    found = megabytes(raw)
    return found * 1024 * 1024 if found > 0 else None


class UtcDateTime(TypeDecorator[datetime]):
    """SQLite forgets the time zone. Stored as UTC, read back as UTC with the zone attached."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Any) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: datetime | None, dialect: Any) -> datetime | None:
        return None if value is None else value.replace(tzinfo=UTC)


class Base(DeclarativeBase):
    pass


class Setting(Base):
    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON, nullable=True)


class Space(Base):
    """A folder at the top of the vault. Rights (M4) hang on it; a link leads into another space only with that
    space's name in front."""

    __tablename__ = "spaces"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    folder: Mapped[str] = mapped_column(String(255), unique=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    #: What the space's managers set for everybody in it (M6): where daily notes and templates live.
    #: ``daily_folder``, ``daily_template``, ``template_folder``; missing keys take the defaults of ``everyday``.
    options: Mapped[Any] = mapped_column(JSON, nullable=True)


class File(Base):
    __tablename__ = "files"
    __table_args__ = (
        # One live row per path; trashed rows keep theirs, so a new file may take the place.
        Index("files_live_path", "path", unique=True, sqlite_where=text("deleted_at IS NULL")),
        Index("files_space_name", "space_id", "name_key"),
        Index("files_space_path_key", "space_id", "path_key"),
        Index("files_deleted", "deleted_at"),
        # A file uploaded twice is found by its content.
        Index("files_space_hash", "space_id", "hash"),
        Index("files_owner", "owner"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"))
    #: Relative to the vault, POSIX, byte for byte as on disk (a name from macOS may be NFD): ``Space/Folder/Note.md``.
    path: Mapped[str] = mapped_column(String(1024))
    #: The path NFC-normalised and casefolded, for lookups the way Windows and macOS compare names.
    path_key: Mapped[str] = mapped_column(String(1024))
    #: The name without folder and without ``.md``, casefolded: what ``[[Note]]`` is matched against.
    name_key: Mapped[str] = mapped_column(String(255))
    is_note: Mapped[bool] = mapped_column(Boolean, default=False)
    title: Mapped[str] = mapped_column(String(1024), default="")
    size: Mapped[int] = mapped_column(Integer, default=0)
    mtime_ns: Mapped[int] = mapped_column(Integer, default=0)
    #: sha256 of the bytes on disk.
    hash: Mapped[str] = mapped_column(String(64), default="")
    front: Mapped[Any] = mapped_column(JSON, nullable=True)
    features: Mapped[Any] = mapped_column(JSON, nullable=True)
    indexed_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    deleted_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: ``app`` when deleted through nexlore, ``external`` when the file vanished from the disk.
    deleted_how: Mapped[str | None] = mapped_column(String(16), nullable=True)
    deleted_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    #: Files deleted together (a folder) share it and come back together.
    trash_group: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    #: The account that uploaded the file; its size counts against that account's space. Empty for files that came
    #: from elsewhere (the disk, an import).
    owner: Mapped[str | None] = mapped_column(String(255), nullable=True)
    #: Where the row stands in the vault's sequence of changes (``services/cursor.py``): set anew whenever its path,
    #: content or trash state changes, from wherever the change came. The iPhone app asks for what changed since a
    #: number (``/api/app/1/changes``).
    cursor: Mapped[int] = mapped_column(Integer, default=0, index=True)


class Link(Base):
    __tablename__ = "links"
    __table_args__ = (
        Index("links_space_target_key", "space_id", "target_key"),
        # Covers the graph's reading of every link of a space (who links to whom), without a look into the table.
        Index("links_space_pair", "space_id", "source_id", "target_id"),
        # Links written with the name of another space in front: looked at again when that space's names change.
        Index("links_via_key", "via", "target_key"),
        # Links that lead into another space, out of a space and into one: few, and read whole by the graph (tiles
        # and the bundles between spaces), so these cover every column asked for and hold nothing else.
        Index("links_across_out", "space_id", "source_id", "target_id", "target_space_id",
              sqlite_where=text("target_space_id IS NOT NULL")),
        Index("links_across_in", "target_space_id", "target_id", "source_id", "space_id",
              sqlite_where=text("target_space_id IS NOT NULL")),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    source_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), index=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"))
    #: ``wiki``, ``embed``, ``md`` or ``md_embed``.
    kind: Mapped[str] = mapped_column(String(16))
    #: As written, decoded: ``Folder/Note`` of ``[[Folder/Note#Part]]``.
    target: Mapped[str] = mapped_column(String(1024))
    subpath: Mapped[str] = mapped_column(String(1024), default="")
    #: The last part of the target, casefolded, without ``.md``: which links to look at again when a file with that
    #: name appears or goes.
    target_key: Mapped[str] = mapped_column(String(255))
    #: The file the link points at; empty while it points nowhere.
    target_id: Mapped[int | None] = mapped_column(
        ForeignKey("files.id", ondelete="SET NULL"), nullable=True, index=True
    )
    line: Mapped[int] = mapped_column(Integer, default=0)
    #: The first part of the target, casefolded, where it could name another space (``[[Team/Note]]``,
    #: ``../Team/Note.md``); empty where the link cannot leave its space. Which space it names is looked up when
    #: the link is resolved: a space can appear after the link was written.
    via: Mapped[str | None] = mapped_column(String(255), nullable=True)
    #: The space of the target, set only where it lies in another space than the note that links it. Whoever may
    #: not read that space sees the link as leading nowhere.
    target_space_id: Mapped[int | None] = mapped_column(Integer, nullable=True)


class Tag(Base):
    __tablename__ = "tags"
    __table_args__ = (Index("tags_key", "tag_key"),)

    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), primary_key=True)
    #: Casefolded; Obsidian treats #Idea and #idea as one tag.
    tag_key: Mapped[str] = mapped_column(String(255), primary_key=True)
    tag: Mapped[str] = mapped_column(String(255))
    #: Order in the note, front matter first: the first tag is where the note stands in the graph's tag cloud.
    pos: Mapped[int] = mapped_column(Integer, default=0)


class Task(Base):
    """A line with a checkbox, as the Obsidian Tasks plugin writes it (``services/tasks.py``). Rebuilt with the
    note's links and tags whenever the note is indexed; the line itself is the truth."""

    __tablename__ = "tasks"
    __table_args__ = (
        Index("tasks_space_status_due", "space_id", "status", "due"),
        Index("tasks_space_status_scheduled", "space_id", "status", "scheduled"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), index=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"))
    #: From 1, as an editor counts.
    line: Mapped[int] = mapped_column(Integer)
    #: The whole line as written, without its end: what ticking it off compares against before it writes.
    raw: Mapped[str] = mapped_column(String(4000))
    #: open, done or cancelled; ``mark`` is the character between the brackets.
    status: Mapped[str] = mapped_column(String(12))
    mark: Mapped[str] = mapped_column(String(4), default=" ")
    text: Mapped[str] = mapped_column(String(1000), default="")
    #: Dates as written, JJJJ-MM-TT: they sort and compare as text.
    due: Mapped[str | None] = mapped_column(String(10), nullable=True)
    scheduled: Mapped[str | None] = mapped_column(String(10), nullable=True)
    start: Mapped[str | None] = mapped_column(String(10), nullable=True)
    completed: Mapped[str | None] = mapped_column(String(10), nullable=True)
    #: 0 lowest, 1 low, 2 none, 3 medium, 4 high, 5 highest.
    priority: Mapped[int] = mapped_column(Integer, default=2)
    recurrence: Mapped[str | None] = mapped_column(String(200), nullable=True)
    #: The task's own tags, as written, space-separated; ``tag_keys`` casefolded with a space before and after
    #: each, for filtering with LIKE.
    tags: Mapped[str] = mapped_column(String(1000), default="")
    tag_keys: Mapped[str] = mapped_column(String(1000), default="")


class GraphGroup(Base):
    """A circle of the graph: a space, a folder, a tag, a topic, or a bucket of a crowded one. Worked out by
    ``services.graphstore`` for each space and each cloud (``folders``, ``tags``, ``topics``); never the truth,
    always rebuilt from files and links."""

    __tablename__ = "graph_groups"
    __table_args__ = (UniqueConstraint("space_id", "cloud", "key"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"))
    cloud: Mapped[str] = mapped_column(String(8))
    #: Stable within a cloud: ``space``, ``f:<folder path in the space>``, ``t:<tag key>``, ``untagged``,
    #: ``k:<topic>``, ``recent``, and a bucket ``<parent key>|b<note id>`` or ``<parent key>|u<n>``.
    key: Mapped[str] = mapped_column(String(1100))
    parent_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    #: ``space``, ``folder``, ``tag``, ``untagged``, ``topic``, ``recent``, ``unsorted``, ``bucket``, ``unlinked``,
    #: ``range`` (a part of a crowded group's subgroups, by name).
    kind: Mapped[str] = mapped_column(String(12))
    name: Mapped[str] = mapped_column(String(1024), default="")
    #: The note a bucket is named after; its title is looked up when shown, so a rename shows at once.
    anchor_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    #: Notes below, and how many of them are daily notes (a group of only daily notes can be hidden).
    total: Mapped[int] = mapped_column(Integer, default=0)
    daily: Mapped[int] = mapped_column(Integer, default=0)
    x: Mapped[float] = mapped_column(Float, default=0.0)
    y: Mapped[float] = mapped_column(Float, default=0.0)
    r: Mapped[float] = mapped_column(Float, default=0.0)
    rx: Mapped[float] = mapped_column(Float, default=0.0)
    ry: Mapped[float] = mapped_column(Float, default=0.0)
    #: Index into the interface's palette; -1 grey.
    color: Mapped[int] = mapped_column(Integer, default=0)


class GraphNode(Base):
    """Where a note stands in one cloud of the graph, and from which zoom level on it is drawn at all."""

    __tablename__ = "graph_nodes"
    __table_args__ = (Index("graph_nodes_tile", "space_id", "cloud", "level", "x", "y"),)

    cloud: Mapped[str] = mapped_column(String(8), primary_key=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), primary_key=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"))
    group_id: Mapped[int] = mapped_column(Integer, index=True)
    x: Mapped[float] = mapped_column(Float, default=0.0)
    y: Mapped[float] = mapped_column(Float, default=0.0)
    r: Mapped[float] = mapped_column(Float, default=5.0)
    rx: Mapped[float] = mapped_column(Float, default=0.0)
    ry: Mapped[float] = mapped_column(Float, default=0.0)
    #: ``floor(log2(zoom))`` at which the note's group starts to open: the browser loads it with that level's tiles.
    level: Mapped[int] = mapped_column(Integer, default=0)
    #: What the note was grouped by (its folder, its first tag, its topic): a change moves it.
    placed: Mapped[str] = mapped_column(String(1100), default="")
    daily: Mapped[bool] = mapped_column(Boolean, default=False)


class GraphState(Base):
    """How far the graph of a space and cloud is: built when, changed when, anything waiting."""

    __tablename__ = "graph_state"

    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"), primary_key=True)
    cloud: Mapped[str] = mapped_column(String(8), primary_key=True)
    #: Counts up with every change, so the browser knows its tiles are stale.
    version: Mapped[int] = mapped_column(Integer, default=0)
    #: The last full layout (and for topics: the last time they were worked out).
    built_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: The last change that placed or removed notes without a new layout; the night orders the map again after one.
    changed_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: Notes placed one by one since the last full layout; many of them together ask for a new one.
    placed_since: Mapped[int] = mapped_column(Integer, default=0)


class MoveJob(Base):
    """A rename or move whose links are still being rewritten, part by part (``vault.move``). Kept in the database,
    so that a server stopped half way carries on at its next start instead of leaving links under the old name."""

    __tablename__ = "move_jobs"
    # A number is never given twice: a job that just ended must not hand its number to the next while the first is
    # still marked as being worked on (``vault._claimed``).
    __table_args__: ClassVar[dict[str, object]] = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"))
    #: Who moved: the versions of the rewritten notes name them.
    author: Mapped[str | None] = mapped_column(String(64), nullable=True)
    #: The names the moved files had and have: links written with them are resolved again at the end.
    keys: Mapped[Any] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class MoveJobNote(Base):
    """One note a move still has to look at: its links that pointed at a moved file, by how they were written, and
    whether it moved itself (then its own relative links are rewritten from its new place)."""

    __tablename__ = "move_job_notes"

    job_id: Mapped[int] = mapped_column(ForeignKey("move_jobs.id", ondelete="CASCADE"), primary_key=True)
    note_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), primary_key=True)
    #: The moved notes come first: the note someone renamed shows its new name right away.
    position: Mapped[int] = mapped_column(Integer, default=0)
    moved: Mapped[bool] = mapped_column(Boolean, default=False)
    #: ``[kind, target as written, id of the file it pointed at]`` for every link to rewrite.
    links: Mapped[Any] = mapped_column(JSON)


class Version(Base):
    """A saved state of a note. Content is zlib-compressed; the newest version is the note as nexlore last saw it."""

    __tablename__ = "versions"
    __table_args__ = (
        Index("versions_file_time", "file_id", "created_at"),
        # "New since your last visit" looks for the changes after a moment (routers/news.py).
        Index("versions_updated", "updated_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"))
    #: Where the note was when this version was made.
    path: Mapped[str] = mapped_column(String(1024))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    #: Saves of one session within a short time are folded into one version; this is the last of them.
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    #: ``initial``, ``app``, ``external``, ``rename``, ``restore``, ``import``.
    source: Mapped[str] = mapped_column(String(16))
    author: Mapped[str | None] = mapped_column(String(255), nullable=True)
    session: Mapped[str | None] = mapped_column(String(64), nullable=True)
    hash: Mapped[str] = mapped_column(String(64))
    size: Mapped[int] = mapped_column(Integer)
    content: Mapped[bytes] = mapped_column(LargeBinary)
    #: The name of the key or program an AI program wrote with (source ``mcp``, MCP decision 15: "MCP · <key>" in the
    #: history, as nexnotes shows it); empty for every other version and for those before.
    key_name: Mapped[str | None] = mapped_column(String(100), nullable=True)


class Lock(Base):
    """Who is editing a note right now. Held by a heartbeat; a lock that is not renewed runs out by itself."""

    __tablename__ = "locks"

    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), primary_key=True)
    #: The client that holds it: one browser tab.
    holder: Mapped[str] = mapped_column(String(64))
    holder_name: Mapped[str] = mapped_column(String(255), default="")
    acquired_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)


class TrashBlob(Base):
    """A file other than a note, deleted through nexlore: its bytes, so it can come back. Notes need none, their
    newest version is the content."""

    __tablename__ = "trash_blobs"

    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), primary_key=True)
    content: Mapped[bytes] = mapped_column(LargeBinary)


OPERATOR = "operator"
MEMBER = "member"
ROLES = (OPERATOR, MEMBER)

SIGN_IN_PASSWORD = "password"
#: How a browser session began (``AuthSession.via``): with the password (also after an untrusted provider and its
#: code), or through a provider that checks the second factor itself. Only the second kind is not made to set up
#: a second factor of its own when the operator requires one (``totp.setup_required``).
SESSION_VIA_PASSWORD = "password"
SESSION_VIA_PROVIDER = "provider"
SIGN_IN_OIDC = "oidc"

#: Rights in a space, each one including the ones before it: reading; editing (notes, files, the trash); managing
#: (sharing, giving rights, renaming or deleting the space). The names of the shared module teilen (since 1.20.0):
#: ``edit`` was ``write`` before; ``db.init_db`` turns the rows of before, ``rights.normal_role`` a ``write`` that
#: still arrives (a client of before, a backup of before). ``WRITE`` stays the name in the code for the middle right.
READ = "read"
EDIT = "edit"
WRITE = EDIT
MANAGE = "manage"
SPACE_ROLES = (READ, EDIT, MANAGE)
#: The middle right as 1.19.0 named it: still said where a client of before reads it (``/api/app/1``, ``/api/v1``).
FORMER_EDIT = "write"


class Account(Base):
    """A person. The first account is the operator; the others come by invitation or through OIDC."""

    __tablename__ = "accounts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    #: Lower case, the name people sign in with and write after @. The key wherever a name is kept (versions,
    #: comments, locks); what people see is the display name, when there is one.
    name: Mapped[str] = mapped_column(String(64), unique=True)
    #: How the account is shown to others ("Anna Berg"); empty shows the name. Its own to change.
    display_name: Mapped[str] = mapped_column(String(80), default="")
    #: The version whose "What's new" the account has read or put away (block X3). A new account starts with the
    #: version it was made in: there is nothing new to it.
    whats_new_seen: Mapped[str] = mapped_column(String(32), default="")
    #: Notifications (block Z2): the occasions chosen (``services/notify.py``), the webhook address encrypted, and
    #: the day the tasks of the morning went out.
    notify: Mapped[Any] = mapped_column(JSON, nullable=True)
    notify_webhook_enc: Mapped[str] = mapped_column(Text, default="")
    notify_tasks_day: Mapped[str] = mapped_column(String(10), default="")
    role: Mapped[str] = mapped_column(String(16), default=MEMBER)
    sign_in: Mapped[str] = mapped_column(String(16), default=SIGN_IN_PASSWORD)
    #: Argon2id. Empty for accounts that sign in through OIDC only.
    password_hash: Mapped[str] = mapped_column(String(255), default="")
    #: The address that counts: confirmed by its owner, set by the operator, from an invitation or from the provider.
    #: Only this one is mailed, and only this one bridges a first sign-in through the provider to the account.
    email: Mapped[str] = mapped_column(String(255), default="")
    #: Where ``email`` came from (``own``, ``operator``, ``invite``, ``provider``); empty for addresses from before.
    email_source: Mapped[str] = mapped_column(String(16), default="")
    #: An address entered in the profile that waits for its link to be opened; it counts for nothing until then.
    email_pending: Mapped[str] = mapped_column(String(255), default="")
    email_pending_hash: Mapped[str] = mapped_column(String(64), default="")
    email_pending_until: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: The verified address the provider reported at the last sign-in or link, and the one the account no longer
    #: wants to be asked about: when it differs from ``email``, the profile offers to take it.
    provider_email: Mapped[str] = mapped_column(String(255), default="")
    provider_email_off: Mapped[str] = mapped_column(String(255), default="")
    #: The name of the provider whose address is offered, as on its button (the shared account module).
    provider_email_from: Mapped[str] = mapped_column(String(80), default="", server_default="")
    #: The address **counts** (signing in, a forgotten password, notices; the shared account module). Every address
    #: of 1.16.0 counts, whatever its source: whoever was mailed at it keeps being so.
    email_confirmed: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("1"))
    #: Somebody opened a link mailed to the address. 1.16.0 knows that for its own addresses (``email_source`` own):
    #: ``services/konten_wanderung`` sets it there once.
    email_proven: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    oidc_subject: Mapped[str] = mapped_column(String(255), default="")
    #: The interface language chosen in the account menu; empty: the browser's.
    language: Mapped[str] = mapped_column(String(16), default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_seen_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    failed_logins: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: The second factor (``services/totp.py``): the seed encrypted with the server secret, empty while off; the
    #: recovery codes as a JSON list of SHA-256 hashes; the time step of the last code taken (no replay).
    totp_secret_enc: Mapped[str] = mapped_column(Text, default="")
    totp_recovery: Mapped[str] = mapped_column(Text, default="")
    totp_last_step: Mapped[int] = mapped_column(Integer, default=0)
    #: An authenticator being set up (the shared account module): its seed sealed in a context of its own, waiting
    #: ten minutes for its first code; it survives a restart. Never a factor while it waits.
    totp_pending: Mapped[str] = mapped_column(Text, default="", server_default="")
    totp_pending_until: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: When the password was set last ("Last changed on" under Security); unknown (None) for one of 1.16.0.
    password_changed_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: The random user handle of the account's passkeys (WebAuthn), made with the first passkey and kept.
    passkey_handle: Mapped[str] = mapped_column(String(64), default="", server_default="")
    #: What the marks of known browsers are signed with (``sessions.mark``): drawn anew with a new password, a block
    #: or a deletion, which makes every mark of before worthless.
    device_key: Mapped[str] = mapped_column(String(64), default="", server_default="")
    #: "A mail at a new sign-in" (on from the start): a browser that never signed in as the account before.
    new_sign_in_mail: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("1"))
    #: The password was set through a link: where it came from (``self``, ``operator``, ``server``), "" for none.
    #: The account page then lists the ways in that stayed, until put away.
    new_password_origin: Mapped[str] = mapped_column(String(16), default="", server_default="")
    #: The password was set through somebody else's link (the operator's, the emergency command): said once.
    password_reset_notice: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    #: The browser's language at the last sign-in: what a mail is written in while ``language`` is empty.
    browser_language: Mapped[str] = mapped_column(String(16), default="", server_default="")
    #: Blocked by the operator (the shared account module): out on every way in at once. None for every account of
    #: 1.16.0, which knew no blocking.
    blocked_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: Deleted by the operator (the shared account module 1.1.0): gone for everybody at once, its things kept; for 30
    #: days the operator brings it back, then it goes for good (``manage.purge_due``). None for every account of
    #: 1.16.0, which deleted for good at once.
    deleted_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: How many bytes the account may upload (vault and trash), None for no limit (the shared account module 1.1.0).
    #: The migration to 1.1.0 gives every account the server's limit of before (``quota_mb``); a new account starts
    #: with that setting as well (``_default_storage_limit``).
    storage_limit: Mapped[int | None] = mapped_column(BigInteger, nullable=True, default=lambda context:
                                                      _default_storage_limit(context))
    #: The account may use AI in its notes (the shared account module 1.1.0, "KI erlaubt"); allowed from the start.
    #: The operator's switch ``ai_allowed`` stays the main one: AI works only where both are on.
    ai_allowed: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("1"))
    #: The right "Immich erlaubt" (konten 1.3.0, module immich): on for every account until the operator takes it; the
    #: operator's switch for the whole server (``immich_allowed`` in the settings, off on a new server) stays above it.
    immich_allowed: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("1"))
    #: The account's own AI service for its notes (``services/ai.py``): an OpenAI-shaped address, the model, the key
    #: encrypted with the server secret, and whether the account switched it on. Off and empty from the start.
    ai_url: Mapped[str] = mapped_column(String(500), default="")
    ai_model: Mapped[str] = mapped_column(String(200), default="")
    ai_key_enc: Mapped[str] = mapped_column(Text, default="")
    #: The interface of the own access (the shared module ki 0.1.0): ``openai`` or ``messages``; empty is ``openai``,
    #: the only form nexlore spoke before.
    ai_api: Mapped[str] = mapped_column(String(16), default="", server_default="")
    #: "KI für mich" off while the operator's service is for all (ki 0.1.0); with an own access ``ai_active`` says it,
    #: as before. Off nowhere before: nexlore had no such switch for the operator's service.
    ai_mine_off: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    ai_active: Mapped[bool] = mapped_column(Boolean, default=False)
    #: The profile picture (``services/avatars.py``): a square WebP drawn anew, loaded only when asked for; and when it
    #: was set, which makes its address new.
    avatar: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True, deferred=True)
    avatar_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: "" for a picture the person set (and every picture of 1.16.0), ``provider`` for one taken from a sign-in
    #: provider: a provider's picture never replaces an own one.
    avatar_source: Mapped[str] = mapped_column(String(16), default="", server_default="")
    #: How nexlore looks for the account (``services/appearance.py``): only what it chose; defaults fill the rest.
    appearance: Mapped[Any] = mapped_column(JSON, nullable=True)
    #: Changes by others after this are "new" for a note the account never opened (``routers/news.py``); set when
    #: first asked and when everything is marked as read.
    news_since: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: SHA-256 of the key in the address of the account's calendar subscription (``services/feed.py``); None: none.
    calendar_feed_hash: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    #: Not stored. Set on the account an MCP key acts as when the key may see only some spaces (``services/mcp.py``):
    #: ``rights`` then answers for every other space as if it did not exist.
    key_spaces: ClassVar[frozenset[int] | None] = None
    #: Not stored. True on the account an MCP key or API token acts as: a program never has the operator's powers
    #: over other people's spaces (members, public pages), even when its account is the operator's.
    via_key: ClassVar[bool] = False


class AuthSession(Base):
    """A browser session. Only the hash of the token is stored; the token itself lives in the cookie."""

    __tablename__ = "auth_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    last_seen_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    ip: Mapped[str] = mapped_column(String(64), default="")
    user_agent: Mapped[str] = mapped_column(String(255), default="")
    #: ``SESSION_VIA_PASSWORD`` or ``SESSION_VIA_PROVIDER``; sessions from before the column began with the password.
    #: ``server_default`` as well: a database this version made fresh must still take a session from the version
    #: before the column (the way back), which does not name it.
    via: Mapped[str] = mapped_column(String(16), default=SESSION_VIA_PASSWORD, server_default=SESSION_VIA_PASSWORD)
    #: The id the list "Signed-in devices" names the session by (the token's hash never leaves the server). Sessions
    #: of 1.16.0 get one at the first start (``services/konten_wanderung``).
    uid: Mapped[str | None] = mapped_column(String(32), nullable=True, unique=True, index=True)
    #: "Stay signed in": 30 days from the last use, sliding; without it the session ends with the browser and lives
    #: at most 12 hours. Sessions of 1.16.0 were all remembered.
    remember: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("1"))
    #: ``full``, or ``setup``: the session may only set up the second factor the operator requires.
    stage: Mapped[str] = mapped_column(String(8), default="full", server_default="full")
    #: ``browser``; the shared account module's other kinds are kept elsewhere in nexlore (paired devices in
    #: ``app_devices``, a sign-in waiting for its code in memory). 1.16.0: browsers only.
    kind: Mapped[str] = mapped_column(String(8), default="browser", server_default="browser")


class OidcProvider(Base):
    """A sign-in provider (OpenID Connect), one row each; the columns as the shared module defines them. Read and
    written only through ``services/oidc_store.py`` for the shared module ``vendor/nexoidc``."""

    __tablename__ = "oidc_providers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    #: Part of the callback address ``/api/oidc/<slug>/callback``; fixed once made.
    slug: Mapped[str] = mapped_column(String(40), unique=True)
    #: The name on the sign-in button.
    label: Mapped[str] = mapped_column(String(64))
    #: Stored without blanks and without a slash at the end.
    issuer: Mapped[str] = mapped_column(String(500))
    client_id: Mapped[str] = mapped_column(String(255))
    #: Encrypted with the server secret under the context ``oidc-provider:<id>``; empty for a public client.
    client_secret_enc: Mapped[str] = mapped_column(Text, default="")
    scopes: Mapped[str] = mapped_column(String(500), default="openid profile email")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    #: "New people get an account": off from the start.
    auto_create: Mapped[bool] = mapped_column(Boolean, default=False)
    #: "The provider checks the second factor itself": on from the start.
    trusts_second_factor: Mapped[bool] = mapped_column(Boolean, default=True)
    #: "" by hand, "authentik" made by the authentik button; anything else counts as by hand.
    managed: Mapped[str] = mapped_column(String(20), default="")
    position: Mapped[int] = mapped_column(Integer, default=0)
    #: A callback path the provider knew before (a migration sets it); "" is the standard one.
    redirect_path: Mapped[str] = mapped_column(String(300), default="")
    #: The redirect address the authentik button last registered at authentik for this entry (module 1.0.10); empty
    #: for none. ``server_default`` as well: the version before the list does not know the column.
    registered_redirect: Mapped[str] = mapped_column(String(600), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class OidcLink(Base):
    """One identity at one provider, bound to one account. Found only by ``(provider_id, subject)``, never by an
    address: ``email`` is for display."""

    __tablename__ = "oidc_links"
    __table_args__ = (
        UniqueConstraint("provider_id", "subject"),
        UniqueConstraint("provider_id", "account_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    provider_id: Mapped[int] = mapped_column(ForeignKey("oidc_providers.id", ondelete="CASCADE"), index=True)
    subject: Mapped[str] = mapped_column(String(255))
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    #: The ``iss`` of the token that made the link (with Entra ``common`` the real tenant).
    issuer: Mapped[str] = mapped_column(String(500))
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class Membership(Base):
    """An account's right in a space. A space without any member belongs to the operator (it came from the disk)."""

    __tablename__ = "memberships"

    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True, index=True)
    role: Mapped[str] = mapped_column(String(16), default=READ)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class Invite(Base):
    """A link that lets somebody in: into nexlore (a new account) and, when it names a space, into that space with a
    right. Only the hash of the token is stored; used once, then gone."""

    __tablename__ = "invites"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    space_id: Mapped[int | None] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True)
    #: The right in the space; empty for an invitation into nexlore only.
    space_role: Mapped[str] = mapped_column(String(16), default="")
    #: Where the invitation was mailed to, if it was; also a hint for the name.
    email: Mapped[str] = mapped_column(String(255), default="")
    #: What the one who invites gave as the display name (the form shows it); invitations of 1.16.0 have none.
    display_name: Mapped[str] = mapped_column(String(80), default="", server_default="")
    #: The link went by mail to ``email``: whoever comes through it proved the address.
    mailed: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)


class SpaceNotice(Base):
    """Something about a space an account should know or answer, shown under "New": an invitation by name (accepted or
    declined there; nobody becomes a member without saying yes), or a change the operator made in a space it does
    not manage (the operator can do that, but never unseen)."""

    __tablename__ = "space_notices"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    space_id: Mapped[int | None] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True)
    #: The space's name when it happened (kept for the text).
    space_name: Mapped[str] = mapped_column(String(255), default="")
    #: ``invite``, or what the operator did: ``operator_added``, ``operator_role``, ``operator_removed``; and, without
    #: a space, ``operator_email`` / ``operator_email_removed`` (the address it gave the account, services/emailaddr),
    #: ``operator_unlinked`` (it took the account's link to the provider named in ``subject``, routers/oidc).
    kind: Mapped[str] = mapped_column(String(24))
    role: Mapped[str] = mapped_column(String(16), default="")
    #: Who did it (a name, kept when the account goes), and whom it concerns.
    actor: Mapped[str] = mapped_column(String(64), default="")
    actor_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True)
    subject: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    #: Answered (an invitation) or seen (a notice); then it is off the list.
    done_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class Share(Base):
    """A public reading page for a note or a folder: anybody with the link reads it, nothing else."""

    __tablename__ = "shares"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    #: The secret part of the address. Kept, so the link can be copied again; it only ever opens this one share.
    token: Mapped[str] = mapped_column(String(64), unique=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"), index=True)
    #: Vault-relative path of the note or folder at the time of sharing; follows renames (``vault.move``).
    path: Mapped[str] = mapped_column(String(1024))
    is_folder: Mapped[bool] = mapped_column(Boolean, default=False)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    expires_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: Argon2id; empty: no password.
    password_hash: Mapped[str] = mapped_column(String(255), default="")


class Look(Base):
    """A symbol and a colour of its own for a space or folder (``services/looks``): in the database, never in the
    folders. ``folder`` is the path within the space, "" for the space itself."""

    __tablename__ = "looks"
    __table_args__ = (Index("looks_space_folder", "space_id", "folder", unique=True),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"))
    folder: Mapped[str] = mapped_column(String(1024), default="")
    icon: Mapped[str | None] = mapped_column(String(80), nullable=True)
    color: Mapped[str | None] = mapped_column(String(16), nullable=True)


#: The full-text index, created by ``db.init_db`` (SQLAlchemy has no FTS5 table). rowid is ``files.id``.
FTS_TABLE = "notes_fts"
FTS_CREATE = (
    f"CREATE VIRTUAL TABLE IF NOT EXISTS {FTS_TABLE} USING fts5("
    "title, body, tokenize = 'unicode61 remove_diacritics 2')"
)
#: The same text cut into trigrams, for words found in the middle of a word ("otter" in "Zwergotter"); it answers only
#: behind the hits of the word index, and only for words of three letters and more (review before 1.0.0, P4.17).
#: No positions and no copy of the text (it reads it from the word index): see ``services/midword.py``.
TRI_TABLE = "notes_tri"
TRI_CREATE = (
    f"CREATE VIRTUAL TABLE IF NOT EXISTS {TRI_TABLE} USING fts5("
    f"title, body, tokenize = 'trigram', content = '{FTS_TABLE}', detail = 'none')"
)


class McpKey(Base):
    """A key an account made for AI from outside (MCP, M7). Only the SHA-256 of the token is stored."""

    __tablename__ = "mcp_keys"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    #: ``read``, ``draft`` or ``write`` (``services/mcp.py``).
    level: Mapped[str] = mapped_column(String(8))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    #: The first characters of the token, to tell keys apart in the interface.
    prefix: Mapped[str] = mapped_column(String(16))
    #: The ids of the spaces the key may see, of those its account may read; empty (None): all of them.
    spaces: Mapped[Any] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: What the key may do with each tool (block Y): ``{tool: allow | ask | deny}``, only where it differs from the
    #: default of the tool's group (``services/mcp.py`` ``DEFAULT_RIGHT``).
    tool_rights: Mapped[Any] = mapped_column(JSON, nullable=True)
    #: ``key`` (made in the interface) or ``oauth`` (a connector that signed in, ``services/oauth.py``).
    kind: Mapped[str] = mapped_column(String(8), default="key")
    #: For a connector: its client, its refresh token (SHA-256), and when its access token runs out.
    client_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    refresh_hash: Mapped[str | None] = mapped_column(String(64), nullable=True, unique=True)
    expires_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: The refresh token before the current one: brought again, it was stolen or copied, and the connector is ended.
    refresh_old_hash: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    #: When the connector signed in: its refresh tokens run out REFRESH_DAYS later, refreshed or not.
    signed_in_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: Set when the operator locked the key (the shared key module, "API-Schlüssel aller Konten"); it then answers like
    #: none until unlocked. None for every key of 1.16.0, which knew no lock for MCP keys.
    blocked_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: A connector's last refresh (the shared module mcp 1.1.0): 30 days without one, it signs in again. None for a
    #: connector of 1.16.0, which counted from ``expires_at`` (an hour after the last refresh).
    refreshed_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class McpSpent(Base):
    """A code or refresh token a connector traded in (the shared module mcp 1.1.0): brought again, it was copied, and
    the connector ends. The last 20 per connector; ``mcp_keys.refresh_old_hash`` still holds the one of 1.16.0."""

    __tablename__ = "mcp_spent"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    key_id: Mapped[int] = mapped_column(ForeignKey("mcp_keys.id", ondelete="CASCADE"), index=True)
    spent_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class ApiToken(Base):
    """A token an account made for programs such as n8n or nexdeck (``/api/v1``). Only the SHA-256 is stored."""

    __tablename__ = "api_tokens"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    #: ``read`` or ``write`` (``services/apitokens.py``).
    level: Mapped[str] = mapped_column(String(8))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    #: The first characters of the token, to tell tokens apart in the interface.
    prefix: Mapped[str] = mapped_column(String(16))
    #: The ids of the spaces the token may see, of those its account may read; empty (None): all of them.
    spaces: Mapped[Any] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: None: never runs out.
    expires_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: Set when the operator blocked the token; it then answers like none, for good.
    blocked_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: Set once the account heard that the token runs out soon.
    warned_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class Favorite(Base):
    """Something an account wants at hand (``services/favorites``): a note or folder by its vault path, a heading as
    ``Note.md#Heading``, a search as ``?words``; per account, in a group of its choosing (empty: none)."""

    __tablename__ = "favorites"
    __table_args__ = (Index("favorites_account_path", "account_id", "path", unique=True),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    path: Mapped[str] = mapped_column(String(1024))
    section: Mapped[str] = mapped_column(String(80), default="")


class Theme(Base):
    """A colour theme an account made or took in (``services/themes``): fifteen colours for dark and for light. Shared,
    the other accounts of the server find it in the gallery and may choose it (never change it)."""

    __tablename__ = "themes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    colours: Mapped[Any] = mapped_column(JSON)
    shared: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    changed_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class CssSnippet(Base):
    """Own CSS of an account, as Obsidian's snippets (``services/csscheck``): named, switched on one by one, applied
    only to the own account's pages. Taken only when the operator allows own CSS."""

    __tablename__ = "css_snippets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    css: Mapped[str] = mapped_column(Text, default="")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    changed_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class Comment(Base):
    """A comment in the margin of a note (``services/comments.py``): the first of a thread holds the words it is on."""

    __tablename__ = "comments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), index=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"), index=True)
    #: The first comment of the thread; None for that first one itself.
    thread_id: Mapped[int | None] = mapped_column(
        ForeignKey("comments.id", ondelete="CASCADE"), nullable=True, index=True
    )
    #: None once the account is gone; its name stays with the words.
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True)
    author: Mapped[str] = mapped_column(String(64), default="")
    body: Mapped[str] = mapped_column(Text, default="")
    #: The words of the note the thread is on, and a little of what stood before and after them (first comment only).
    quote: Mapped[str] = mapped_column(Text, default="")
    before: Mapped[str] = mapped_column(String(200), default="")
    after: Mapped[str] = mapped_column(String(200), default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    edited_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    resolved_by: Mapped[str] = mapped_column(String(64), default="")


class NoteSeen(Base):
    """When an account last opened a note: what others changed after it is "new since your last visit"."""

    __tablename__ = "notes_seen"
    __table_args__ = (Index("notes_seen_account_file", "account_id", "file_id", unique=True),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), index=True)
    seen_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class Proposal(Base):
    """A change somebody who may only read a space proposes for a note (a reader's draft): the writers of the space
    take it over or turn it down; the proposer sees what became of it."""

    __tablename__ = "proposals"
    __table_args__ = (Index("proposals_file_status", "file_id", "status"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"), index=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"))
    #: The state of the note the proposal was written against: taking it over saves against it.
    base_hash: Mapped[str] = mapped_column(String(64), default="")
    content: Mapped[bytes] = mapped_column(LargeBinary)
    message: Mapped[str] = mapped_column(String(500), default="")
    #: ``open``, ``taken`` or ``declined``.
    status: Mapped[str] = mapped_column(String(12), default="open")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    decided_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    decided_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    #: Written by Lore for the person who asked (``services/lore.py``): a writer compares and takes it over like any.
    lore: Mapped[bool] = mapped_column(Boolean, default=False)


class RecentNote(Base):
    """A note an account opened, for "opened last" (``routers/recent``). By the file's row, so it follows a note that
    moves and drops out with one in the trash; kept to the last few per account."""

    __tablename__ = "recent_notes"
    __table_args__ = (Index("recent_account_file", "account_id", "file_id", unique=True),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), index=True)
    opened_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class AiEvent(Base):
    """What went out to an account's AI service, word for word, encrypted: the proof of what left the house. Kept
    14 days (``services/ai.py``), cleared at once on request; a failure is in it too, a request refused before
    sending is not."""

    __tablename__ = "ai_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, index=True)
    model: Mapped[str] = mapped_column(String(200), default="")
    task: Mapped[str] = mapped_column(String(32), default="")
    #: The tone or the language, where the task has one.
    target: Mapped[str] = mapped_column(String(64), default="")
    #: The request body as sent (JSON), encrypted with the server secret under a context of its own.
    body_enc: Mapped[str] = mapped_column(Text, default="")
    tokens_in: Mapped[int] = mapped_column(Integer, default=0)
    tokens_out: Mapped[int] = mapped_column(Integer, default=0)
    #: The error code when it failed after sending; empty when it worked.
    error: Mapped[str] = mapped_column(String(64), default="")
    #: Since the shared module ki 0.1.0: where it went (host, or "the own network"), whether a person started it, how
    #: many characters of text went out, and how it ended (``ok`` or a code).
    to: Mapped[str] = mapped_column(String(255), default="", server_default="")
    manual: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("1"))
    chars: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    outcome: Mapped[str] = mapped_column(String(64), default="", server_default="")


class LoreConversation(Base):
    """A conversation with Lore (``services/lore.py``): only its account sees it, kept as long as the operator says.
    The title is the first question, encrypted like the messages."""

    __tablename__ = "lore_conversations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    title_enc: Mapped[str] = mapped_column(Text, default="")
    #: The note it was asked about (the tab beside a note); follows a rename, empty for the page.
    note_id: Mapped[int | None] = mapped_column(ForeignKey("files.id", ondelete="SET NULL"), nullable=True,
                                                index=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, index=True)


class LoreVector(Base):
    """A note's vector for finding it by its meaning (``services/meaning.py``): made by the operator's service from
    the note as it was (``source_hash``), with ``model``; ``vector`` is ``dims`` float32, normalised."""

    __tablename__ = "lore_vectors"

    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), primary_key=True)
    model: Mapped[str] = mapped_column(String(200), default="")
    source_hash: Mapped[str] = mapped_column(String(64), default="")
    text_hash: Mapped[str] = mapped_column(String(64), default="")
    dims: Mapped[int] = mapped_column(Integer, default=0)
    vector: Mapped[bytes] = mapped_column(LargeBinary)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class LoreMessage(Base):
    """One turn: the question, or Lore's answer with its sources and the way it searched, as encrypted JSON."""

    __tablename__ = "lore_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("lore_conversations.id", ondelete="CASCADE"),
                                                 index=True)
    #: ``user`` or ``assistant``.
    role: Mapped[str] = mapped_column(String(16))
    body_enc: Mapped[str] = mapped_column(Text, default="")
    at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class Draft(Base):
    """A change an AI proposed over MCP: a new text for a note, or a new note. Only its account sees it."""

    __tablename__ = "drafts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    #: The key that made it; kept by name when the key is revoked.
    key_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    key_name: Mapped[str] = mapped_column(String(100), default="")
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id", ondelete="CASCADE"), index=True)
    #: The note it changes; empty for a new note, which is made at ``path`` (folder and title).
    file_id: Mapped[int | None] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), nullable=True, index=True)
    path: Mapped[str] = mapped_column(String(1024))
    #: The state of the note the AI read: taking the draft over saves against it.
    base_hash: Mapped[str] = mapped_column(String(64), default="")
    content: Mapped[bytes] = mapped_column(LargeBinary)
    reason: Mapped[str] = mapped_column(String(500), default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class OAuthClient(Base):
    """A program that registered itself to sign in for MCP (a connector, RFC 7591). Nothing secret: a public client
    proves itself with PKCE at every sign-in."""

    __tablename__ = "oauth_clients"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), default="")
    redirect_uris: Mapped[Any] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class OAuthCode(Base):
    """A sign-in an account agreed to, waiting to be traded for tokens once (a few minutes, PKCE)."""

    __tablename__ = "oauth_codes"

    code_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    client_id: Mapped[str] = mapped_column(ForeignKey("oauth_clients.id", ondelete="CASCADE"))
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"))
    redirect_uri: Mapped[str] = mapped_column(String(2048))
    challenge: Mapped[str] = mapped_column(String(128))
    level: Mapped[str] = mapped_column(String(8))
    spaces: Mapped[Any] = mapped_column(JSON, nullable=True)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    #: Since the shared module mcp 1.1.0: the app the program asked for (RFC 8707, empty when it named none) and the
    #: extras agreed to (nexlore has none).
    resource: Mapped[str] = mapped_column(String(2048), default="", server_default="")
    extras: Mapped[Any] = mapped_column(JSON, nullable=True)


class McpRequest(Base):
    """A tool call waiting for its account to say yes (block Y, right "ask"). The arguments are kept as the AI sent
    them and never change: what is approved is exactly what was asked. It runs out after ``mcp.REQUEST_HOURS``."""

    __tablename__ = "mcp_requests"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    #: The key that asked. Since the shared module mcp 1.1.0 a request outlives its key: allowed after the key was
    #: revoked, it ends as failed ("no longer possible") instead of vanishing (``mcp_store.migrate`` drops the link).
    key_id: Mapped[int] = mapped_column(Integer, index=True)
    key_name: Mapped[str] = mapped_column(String(100), default="")
    tool: Mapped[str] = mapped_column(String(64))
    #: The arguments as canonical JSON (sorted keys), and their SHA-256: the approval runs these and nothing else.
    arguments: Mapped[str] = mapped_column(Text)
    digest: Mapped[str] = mapped_column(String(64))
    #: waiting, done, failed, declined, expired.
    status: Mapped[str] = mapped_column(String(16), default="waiting", index=True)
    #: What the tool answered, as JSON, once it ran (or why it did not).
    result: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    decided_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: Since the shared module mcp 1.1.0: who decided (the account's name), the tool's one line, and whether the tool
    #: called the call dangerous (then allowing takes a second yes).
    decided_by: Mapped[str] = mapped_column(String(100), default="", server_default="")
    summary: Mapped[str] = mapped_column(String(300), default="", server_default="")
    dangerous: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))


class Plugin(Base):
    """A plugin the operator installed (M7): from the catalog or, behind the latch, a file of one's own. Its code is
    kept here, so a backup holds it; ``approved``: let out, so that people may switch it on for themselves."""

    __tablename__ = "plugins"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    version: Mapped[str] = mapped_column(String(16), default="")
    #: ``catalog`` or ``upload``.
    source: Mapped[str] = mapped_column(String(8), default="catalog")
    approved: Mapped[bool] = mapped_column(Boolean, default=False)
    manifest: Mapped[Any] = mapped_column(JSON, nullable=True)
    code: Mapped[str] = mapped_column(Text, default="")
    code_hash: Mapped[str] = mapped_column(String(64), default="")
    installed_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    installed_by: Mapped[str | None] = mapped_column(String(64), nullable=True)


class PluginUser(Base):
    """Whether an account switched a plugin on for itself."""

    __tablename__ = "plugin_users"

    plugin_id: Mapped[str] = mapped_column(ForeignKey("plugins.id", ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    #: Unused: no plugin could reach it (the page offered no way). Kept, because columns are never dropped here.
    data: Mapped[Any] = mapped_column(JSON, nullable=True)


# --- The iPhone app (``/api/app/1``) -----------------------------------------------------------------------------


class VaultCursor(Base):
    """One row: the vault's change counter (``services/cursor.py``). ``last`` is the newest number handed out,
    ``oldest`` the oldest one ``/api/app/1/changes`` still answers for (it rises when rows go for good), ``top_id``
    the highest file id ever handed out, so that a new file never takes the id of one gone for good."""

    __tablename__ = "vault_cursor"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    last: Mapped[int] = mapped_column(Integer, default=0)
    oldest: Mapped[int] = mapped_column(Integer, default=0)
    top_id: Mapped[int] = mapped_column(Integer, default=0)


class GoneFile(Base):
    """A live row that went without passing through the trash (a scan folding a moved file into its old row): the
    app hears of it as deleted. Goes, and the oldest cursor rises past it, after the trash's time."""

    __tablename__ = "gone_files"

    file_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    space_id: Mapped[int] = mapped_column(Integer, index=True)
    path: Mapped[str] = mapped_column(String(1024))
    cursor: Mapped[int] = mapped_column(Integer, index=True)
    gone_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class AppDevice(Base):
    """A paired iPhone (``services/devices.py``). It acts as its account with the rights of a browser session; only
    the SHA-256 of its key is stored."""

    __tablename__ = "app_devices"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    key_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_seen_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    # Since 1.17.0 (module geraete): what the device says of itself (``X-Nex-App``), how it came, where its
    # notifications go. Rows of before keep ``NULL`` (an iPhone, way unknown, no push).
    kind: Mapped[str | None] = mapped_column(String(16), nullable=True)
    model: Mapped[str | None] = mapped_column(String(80), nullable=True)
    system: Mapped[str | None] = mapped_column(String(80), nullable=True)
    app_version: Mapped[str | None] = mapped_column(String(40), nullable=True)
    via: Mapped[str | None] = mapped_column(String(16), nullable=True)
    via_device_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    push_ticket: Mapped[str | None] = mapped_column(String(512), nullable=True)
    push_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    #: The kinds the device says it understands (JSON list); ``NULL``: an app that says nothing.
    push_understands: Mapped[Any] = mapped_column(JSON, nullable=True)
    #: The kinds switched on or off on this device (JSON object); ``NULL`` as ``{}``.
    push_kinds: Mapped[Any] = mapped_column(JSON, nullable=True)


class AppGoneSibling(Base):
    """When a disconnected device that came in over iCloud was made (module geraete 0.1.5, G33 anew): disconnecting
    and asking anew must not get around the limit of new siblings per hour. Rows older than an hour may go."""

    __tablename__ = "app_gone_siblings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)


class AppPairing(Base):
    """A pairing waiting in the browser: the secret of the QR code and the short code, both as SHA-256. Lives ten
    minutes and pairs one device."""

    __tablename__ = "app_pairings"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    secret_hash: Mapped[str] = mapped_column(String(64))
    code_hash: Mapped[str] = mapped_column(String(64), index=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    device_name: Mapped[str] = mapped_column(String(80), default="")
    #: Since 1.17.0: the device the pairing brought in (gone with it).
    device_id: Mapped[int | None] = mapped_column(Integer, nullable=True)


class AppCode(Base):
    """The one-time code the sign-in page ``/app-connect`` hands to the app (module geraete, since 1.17.0): five
    minutes, once, only its SHA-256 kept, with the app's ``state`` and its PKCE ``challenge``."""

    __tablename__ = "app_codes"

    code_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    state: Mapped[str] = mapped_column(String(200), default="")
    challenge: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class DeviceBase(Base):
    """What a device last got of a note (``/fetch``) or wrote to it (``/batch``): the base it merges against. One per
    device and note, the newest; zlib-compressed. Goes with the device and with the file."""

    __tablename__ = "device_bases"

    device_id: Mapped[int] = mapped_column(ForeignKey("app_devices.id", ondelete="CASCADE"), primary_key=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), primary_key=True, index=True)
    hash: Mapped[str] = mapped_column(String(64))
    content: Mapped[bytes] = mapped_column(LargeBinary)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class AppOp(Base):
    """The answer to an operation of ``/api/app/1/batch``, kept seven days: the same ``op_id`` again gets the same
    answer and changes nothing twice."""

    __tablename__ = "app_ops"

    device_id: Mapped[int] = mapped_column(ForeignKey("app_devices.id", ondelete="CASCADE"), primary_key=True)
    op_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    result: Mapped[Any] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, index=True)
