"""The zones played third and fourth must stay exactly what the generator made before the easy zones existed.

``legacy_baseline.json`` holds SHA-256 fingerprints of packs made by the generator as it was at git commit 5c81fa8
(dev master seed 1234, ten teams, eight different zone orders). Two things are proven against them:

* with ``easy_zones=False`` (the ``--classic-zones`` flag) the whole pack.json is byte for byte the old one;
* with the easy zones on, the zone played third and the zone played fourth (their puzzles, metas, instances, answers,
  files list, key and key hash) are byte for byte the old ones, and only the first two zones differ.

Why that holds: ``assign`` is called exactly as before, the easy templates replace the first two zones afterwards
without drawing a random number, and every slot stream, fragment and key is keyed by team and slot id, never by play
position. The one thing that could break it is a team-wide redraw (it changes every stream); the baseline teams
needed none, and the easy-zone checks are built so that they never ask for one.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from scram_gen.easy import EASY_ZONES
from scram_gen.packwriter import Config, build_team, canonical, default_target, write_team
from scram_gen.templates import EASY

BASELINE = json.loads(Path(__file__).with_name("legacy_baseline.json").read_text(encoding="utf-8"))
KEYS = sorted(BASELINE["teams"])


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("ascii")).hexdigest()


def load(folder: Path, key: str) -> tuple[dict, dict]:
    return (
        json.loads((folder / key / "pack.json").read_bytes()),
        json.loads((folder / key / "answers.dev.json").read_bytes()),
    )


@pytest.fixture(scope="module")
def packs(tmp_path_factory) -> dict[str, Path]:
    """Built with the honeypot and records layer off: it is drawn from streams of its own and laid on top of finished
    slots, so what is under it must still be the old generator's bytes. (Such schemaVersion 1 packs are refused by the
    server and by the schema check in ``generate``, so the teams are built directly; none needs a redraw.)"""
    made = {}
    for name, easy in (("classic", False), ("easy", True)):
        folder = tmp_path_factory.mktemp(name)
        cfg = Config(emit_answers=True, easy_zones=easy, honeypot_records=False)
        target = default_target(cfg.n_zones, easy_zones=easy)
        for key in KEYS:
            write_team(folder, build_team(BASELINE["masterSeed"], key, 0, cfg, target), True)
        made[name] = folder
    return made


def test_the_baseline_covers_several_zone_orders():
    orders = {tuple(t["zoneOrder"]) for t in BASELINE["teams"].values()}
    assert len(BASELINE["teams"]) >= 10 and len(orders) >= 6
    assert all(len(t["late"]) == 2 for t in BASELINE["teams"].values())


def test_classic_zones_target_is_the_old_target():
    assert default_target(4, easy_zones=False) == BASELINE["difficultyTarget"]


def test_classic_zones_reproduce_the_old_packs_byte_for_byte(packs):
    for key, old in BASELINE["teams"].items():
        raw = (packs["classic"] / key / "pack.json").read_bytes()
        assert hashlib.sha256(raw).hexdigest() == old["packSha"], f"{key}: the classic pack changed"


def test_zones_played_third_and_fourth_are_byte_identical_to_the_old_generator(packs):
    for key, old in BASELINE["teams"].items():
        pack, answers = load(packs["easy"], key)
        assert pack["zoneOrder"] == old["zoneOrder"], f"{key}: the zone order changed"
        by_id = {z["id"]: z for z in pack["zones"]}
        for late in old["late"]:
            zone = by_id[pack["zoneOrder"][late["position"] - 1]]
            at = f"{key} zone {zone['id']} (played {late['position']}rd or later)"
            assert zone["id"] == late["zone"], at
            assert sha(canonical(zone)) == late["zoneSha"], f"{at}: the zone changed"
            ids = [v["instanceId"] for s in [*zone["puzzles"], zone["meta"]] for v in s["variants"].values()]
            assert sha(canonical({i: answers["answers"][i] for i in ids})) == late["answersSha"], f"{at}: the answers changed"
            assert sha(answers["keys"][zone["keyOwnerRole"]]) == late["keySha"], f"{at}: the zone key changed"


def test_the_first_two_zones_are_the_easy_ones_and_the_rest_are_not(packs):
    for key in KEYS:
        pack, _answers = load(packs["easy"], key)
        by_id = {z["id"]: z for z in pack["zones"]}
        for position, zone_id in enumerate(pack["zoneOrder"], start=1):
            zone = by_id[zone_id]
            ids = [s["templateId"] for s in zone["puzzles"]]
            if position in EASY_ZONES:
                assert (ids, zone["meta"]["templateId"]) == (list(EASY_ZONES[position][0]), EASY_ZONES[position][1]), f"{key}: position {position}"
            else:
                assert not set(ids + [zone["meta"]["templateId"]]) & set(EASY), f"{key}: position {position} holds an easy template"
        assert pack["difficulty"]["target"] != BASELINE["difficultyTarget"]


def test_the_easy_zones_do_not_leave_the_rest_of_the_pack_behind(packs):
    """Same teams, same keys, same fragment holders: only what the first two zones hold changed."""
    for key, old in BASELINE["teams"].items():
        classic, _ = load(packs["classic"], key)
        easy, _ = load(packs["easy"], key)
        assert classic["salt"] == easy["salt"] and classic["zoneOrder"] == easy["zoneOrder"]
        assert classic["zones"] != easy["zones"]
        for zc, ze in zip(classic["zones"], easy["zones"]):
            assert zc["id"] == ze["id"] and zc["keyOwnerRole"] == ze["keyOwnerRole"] and zc["keyHash"] == ze["keyHash"], key
