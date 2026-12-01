"""The routes of the shared module teilen (1.20.0): the dialog "Share" of a space, the same for the page and the
iPhone app.

- ``/api/sharing/…`` with the browser's session (``deps.require_account``);
- ``/api/app/1/sharing/…`` with the device's key (``app1.device``), named by ``hello.features`` ``shares``. These stay
  out of the description of ``/api/app/1``, which holds the published app's promise (``test_app1_contract``); the
  module's contract (``tests/nexteilen``) keeps them.

What they do is the module's (``vendor/nexteilen/api.py``); the store over nexlore's tables is
``services/teilen_store.py``. A refusal has nexlore's form (``{"detail": {"code", "message", "field"}}``) with the
module's codes.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends

from ..deps import require_account
from ..errors import error
from ..models import Account
from ..services.devices import Caller
from ..services.teilen_store import request_store, viewer_of
from ..vendor.nexteilen import api as teilen_api
from . import app1


def _browser(account: Annotated[Account, Depends(require_account)]) -> Any:
    return viewer_of(account)


def _device(found: app1.Device) -> Any:
    caller: Caller = found
    return viewer_of(caller.account)


def _refusal(code: str, message: str, status: int, field: str | None = None) -> Exception:
    return error(code, message, status, **({"field": field} if field else {}))


def _copy(made: APIRouter, *, shown: Any, tags: list[str], dependencies: list[Any] | None = None) -> APIRouter:
    """The module's routes again, each in the description only where ``shown(path)`` says so."""
    out = APIRouter(dependencies=dependencies or [])
    for route in made.routes:
        out.add_api_route(route.path, route.endpoint, methods=sorted(route.methods),  # type: ignore[attr-defined]
                          response_model=None, status_code=route.status_code,  # type: ignore[attr-defined]
                          summary=route.summary, include_in_schema=shown(route.path),  # type: ignore[attr-defined]
                          tags=tags)
    return out


#: The module's body ``LinkIn`` beside nexlore's own of 1.16.0 (``routers/cleanup.py``, E53), under its own name (since
#: teilen 0.1.1), for both mounts alike.
SCHEMA_NAMES = {"LinkIn": "ShareLinkIn"}


def browser_router() -> APIRouter:
    """In the description without the guest link: nexlore offers none (its public pages are its own tool; every such
    route answers ``share_guest_not_offered``)."""
    made = teilen_api.router(viewer=_browser, store=request_store, prefix="/api/sharing", error=_refusal,
                             schema_names=SCHEMA_NAMES)
    return _copy(made, shown=lambda path: "/guest-link" not in path, tags=["sharing"])


def app_router() -> APIRouter:
    made = teilen_api.router(viewer=_device, store=request_store, prefix="/api/app/1/sharing", error=_refusal,
                             schema_names=SCHEMA_NAMES)
    return _copy(made, shown=lambda path: False, tags=["app"], dependencies=[Depends(app1.rate)])
