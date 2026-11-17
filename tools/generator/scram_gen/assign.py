"""Per-team assignment: which templates fill which zone, who owns each key, in which order zones are played."""

from __future__ import annotations

import numpy as np

from .helpers import sample, shuffled
from .template import ROLES

ZONES = (("Z1", "Coolant Loop"), ("Z2", "Turbine Hall"), ("Z3", "Control Room"), ("Z4", "Containment"), ("Z5", "Spent Fuel Pool"))
PUZZLES_PER_ZONE = 3
MAX_USES = 2

APPROACHABLE = ("breaker_panel", "control_rods", "power_budget", "sensor_drift")
HARDEST = ("coolant_network", "incident_db", "legacy_controller", "packet_forensics")
MID = ("door_lock", "pump_standoff")


def _deal(rng: np.random.Generator, ids: list[str], n: int) -> list[str]:
    """``n`` picks where every id is used once before any is used twice, and none more than MAX_USES times."""
    if n > MAX_USES * len(ids):
        raise ValueError(f"need {n} picks but only {len(ids)} templates (each usable {MAX_USES} times)")
    return (shuffled(rng, ids) + shuffled(rng, ids))[:n]


def apply_easy_zones(plan: dict, easy: dict[int, tuple[tuple[str, ...], str]]) -> dict:
    """The plan with the puzzles and the meta of the first zones a team plays replaced by the easy ones.

    ``easy`` maps a play position (1 = the zone played first) to (puzzle ids in ramp order, meta id). Nothing is drawn
    here, so the zones played later keep exactly the templates, key owners and fragment holders of ``plan``.
    """
    zones = [dict(z) for z in plan["zones"]]
    by_id = {z["id"]: z for z in zones}
    for position, zone_id in enumerate(plan["zoneOrder"], start=1):
        if position in easy:
            by_id[zone_id]["templates"], by_id[zone_id]["meta"] = list(easy[position][0]), easy[position][1]
    return {**plan, "zones": zones}


def assign(rng: np.random.Generator, core_ids: list[str], meta_ids: list[str], n_zones: int = 4, profile: str = "gentle") -> dict:
    """{"zoneOrder": [...], "zones": [{id, name, templates, meta, keyOwnerRole, fragmentRoles}]} in Z1..Zn order."""
    if not 3 <= n_zones <= len(ZONES):
        raise ValueError("zones must be 3-5")
    if PUZZLES_PER_ZONE * n_zones > MAX_USES * len(core_ids):
        raise ValueError(f"need {PUZZLES_PER_ZONE * n_zones} picks but only {len(core_ids)} templates (each usable {MAX_USES} times)")
    z_ids = [ZONES[i][0] for i in range(n_zones)]
    zone_order = shuffled(rng, z_ids)

    if profile == "gentle" and all(t in core_ids for t in APPROACHABLE):
        first_zid = zone_order[0]
        first_templates = shuffled(rng, list(APPROACHABLE))[:PUZZLES_PER_ZONE]
        rem_app = [t for t in APPROACHABLE if t not in first_templates]
        rem_zones = [zid for zid in z_ids if zid != first_zid]
        n_rem_slots = len(rem_zones) * PUZZLES_PER_ZONE
        pool = rem_app + [t for t in MID if t in core_ids] + [t for t in HARDEST if t in core_ids]
        can_use_again = pool + first_templates

        while True:
            if n_rem_slots <= len(pool):
                all_later = sample(rng, pool, n_rem_slots)
            else:
                extra_needed = n_rem_slots - len(pool)
                extra = sample(rng, can_use_again, extra_needed)
                all_later = pool + extra
            cand = shuffled(rng, all_later)
            groups = [cand[i : i + PUZZLES_PER_ZONE] for i in range(0, len(cand), PUZZLES_PER_ZONE)]
            if all(len(set(g)) == PUZZLES_PER_ZONE for g in groups):
                break

        group_map = {first_zid: first_templates}
        for zid, g in zip(rem_zones, groups):
            group_map[zid] = g
    else:
        while True:
            picks = _deal(rng, sorted(core_ids), PUZZLES_PER_ZONE * n_zones)
            groups = [picks[i : i + PUZZLES_PER_ZONE] for i in range(0, len(picks), PUZZLES_PER_ZONE)]
            if all(len(set(g)) == PUZZLES_PER_ZONE for g in groups):
                break
        group_map = {z_ids[i]: groups[i] for i in range(n_zones)}

    metas = _deal(rng, sorted(meta_ids), n_zones)
    owners = (shuffled(rng, ROLES) + shuffled(rng, ROLES))[:n_zones]
    zones = [
        {
            "id": ZONES[i][0],
            "name": ZONES[i][1],
            "templates": group_map[ZONES[i][0]],
            "meta": metas[i],
            "keyOwnerRole": owners[i],
            "fragmentRoles": sample(rng, ROLES, PUZZLES_PER_ZONE),
        }
        for i in range(n_zones)
    ]
    return {"zoneOrder": zone_order, "zones": zones}
