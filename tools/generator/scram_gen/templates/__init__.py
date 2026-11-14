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
CORE: dict[str, Template] = {k: v for k, v in ALL.items() if not v.is_meta}
META: dict[str, Template] = {k: v for k, v in ALL.items() if v.is_meta}
