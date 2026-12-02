"""The routes of the shared module immich: "Aus Immich" in a note and on a canvas, the same for the page and the
iPhone app.

- ``/api/immich/…`` with the browser's session (``deps.require_account``), with connecting and the operator's card;
- ``/api/app/1/immich/…`` with the device's key (``app1.device``), named by ``hello.features`` ``immich``: reading, the
  dialog and taking only (decision 9: set up in the browser). These stay out of the description of ``/api/app/1``,
  which holds the published app's promise (``test_app1_contract``); the module's contract (``tests/neximmich``) keeps
  them.

What they do is the module's (``vendor/neximmich/api.py``); the store over nexlore's tables is
``services/immich_store.py``. A refusal has nexlore's form (``{"detail": {"code", "message", …}}``) with the module's
codes.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, Request

from ..deps import require_account
from ..errors import error
from ..models import Account
from ..services import index
from ..services.devices import Caller
from ..services.immich_store import keep_client, request_store, viewer_of
from ..vendor.neximmich import api as immich_api
from . import app1, vault
from .sharing import _copy

#: The module's bodies under names of their own in the description, beside nexlore's own schemas (E53).
SCHEMA_NAMES = {"KeyIn": "ImmichKeyIn", "SearchIn": "ImmichSearchIn", "TakeIn": "ImmichTakeIn",
                "AdminIn": "ImmichAdminIn"}


def _browser(request: Request, account: Annotated[Account, Depends(require_account)],
             x_nexlore_client: Annotated[str | None, Header()] = None) -> Any:
    # The tab as ``POST /api/attachments`` takes it (``vault.actor``: a malformed one is a reader of its own).
    keep_client(request, vault.actor(account, x_nexlore_client).client)
    return viewer_of(account)


def _device(request: Request, found: app1.Device) -> Any:
    caller: Caller = found
    keep_client(request, caller.client, index.APP)
    return viewer_of(caller.account)


def _refusal(code: str, message: str, status: int, values: dict[str, Any]) -> Exception:
    return error(code, message, status, **values)


def browser_router() -> APIRouter:
    return immich_api.router(viewer=_browser, store=request_store, prefix="/api/immich", setup=True, error=_refusal,
                             tags=["immich"], schema_names=SCHEMA_NAMES)


def app_router() -> APIRouter:
    made = immich_api.router(viewer=_device, store=request_store, prefix="/api/app/1/immich", setup=False,
                             error=_refusal, schema_names=SCHEMA_NAMES)
    return _copy(made, shown=lambda path: False, tags=["app"], dependencies=[Depends(app1.rate)])
