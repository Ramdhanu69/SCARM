"""Template registry: every module in this package that defines ``TEMPLATE`` (or ``TEMPLATES``) is registered."""

from __future__ import annotations

import importlib
import pkgutil

from ..template import Template


def _discover() -> dict[str, Template]:
    found: dict[str, Template] = {}
    for info in sorted(pkgutil.iter_modules(__path__), key=lambda m: m.name):
        module = importlib.import_module(f"{__name__}.{info.name}")
        for t in [*getattr(module, "TEMPLATES", []), *([module.TEMPLATE] if hasattr(module, "TEMPLATE") else [])]:
            if t.id in found:
                raise RuntimeError(f"duplicate template id {t.id}")
            found[t.id] = t
    return found


ALL: dict[str, Template] = _discover()
# The easy-zone puzzles (Zone 1 and 2 of every team, see docs/EASY_ZONES.md) are drawn by position, never by the
# legacy assignment, so CORE and META below are the legacy templates only: Zone 3 and 4 draw from exactly these.
EASY: dict[str, Template] = {k: v for k, v in ALL.items() if getattr(v, "easy_zone", 0)}
CORE: dict[str, Template] = {k: v for k, v in ALL.items() if not v.is_meta and k not in EASY}
META: dict[str, Template] = {k: v for k, v in ALL.items() if v.is_meta and k not in EASY}
