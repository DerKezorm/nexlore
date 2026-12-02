"""The table of the shared module immich (``vendor/neximmich``): one row per account that connected its own Immich, the
connection sealed with the server's key in a context of the account (key, rights, the Immich account, how it went
last). Goes with its account."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import ForeignKey, Text
from sqlalchemy.orm import Mapped, mapped_column

from .models import Base, UtcDateTime, utcnow


class ImmichLink(Base):
    __tablename__ = "immich_links"

    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    sealed: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, onupdate=utcnow)
