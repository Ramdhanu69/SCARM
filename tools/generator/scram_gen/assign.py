"""Per-team assignment: which templates fill which zone, who owns each key, in which order zones are played."""

from __future__ import annotations

import numpy as np

from .helpers import sample, shuffled
from .template import ROLES

ZONES = (("Z1", "Coolant Loop"), ("Z2", "Turbine Hall"), ("Z3", "Control Room"), ("Z4", "Containment"), ("Z5", "Spent Fuel Pool"))
PUZZLES_PER_ZONE = 3
MAX_USES = 2


def _deal(rng: np.random.Generator, ids: list[str], n: int) -> list[str]:
    """``n`` picks where every id is used once before any is used twice, and none more than MAX_USES times."""
    if n > MAX_USES * len(ids):
        raise ValueError(f"need {n} picks but only {len(ids)} templates (each usable {MAX_USES} times)")
    return (shuffled(rng, ids) + shuffled(rng, ids))[:n]


def assign(rng: np.random.Generator, core_ids: list[str], meta_ids: list[str], n_zones: int = 4) -> dict:
    """{"zoneOrder": [...], "zones": [{id, name, templates, meta, keyOwnerRole, fragmentRoles}]} in Z1..Zn order."""
    if not 3 <= n_zones <= len(ZONES):
        raise ValueError("zones must be 3-5")
    while True:
        picks = _deal(rng, sorted(core_ids), PUZZLES_PER_ZONE * n_zones)
        groups = [picks[i : i + PUZZLES_PER_ZONE] for i in range(0, len(picks), PUZZLES_PER_ZONE)]
        if all(len(set(g)) == PUZZLES_PER_ZONE for g in groups):
            break
    metas = _deal(rng, sorted(meta_ids), n_zones)
    owners = (shuffled(rng, ROLES) + shuffled(rng, ROLES))[:n_zones]
    zones = [
        {
            "id": ZONES[i][0],
            "name": ZONES[i][1],
            "templates": groups[i],
            "meta": metas[i],
            "keyOwnerRole": owners[i],
            "fragmentRoles": sample(rng, ROLES, PUZZLES_PER_ZONE),
        }
        for i in range(n_zones)
    ]
    return {"zoneOrder": shuffled(rng, [z["id"] for z in zones]), "zones": zones}
