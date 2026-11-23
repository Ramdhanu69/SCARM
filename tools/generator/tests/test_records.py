"""The honeypot decoy and the records that connect the zones (scram_gen/records.py, docs/GENERATOR.md)."""

import re

import numpy as np
import pytest

from scram_gen.hashing import answer_hash
from scram_gen.model import build_valid
from scram_gen.normalize import normalize_answer
from scram_gen.packwriter import Config, Redraw, build_team, default_target, iter_slots, lint_pack
from scram_gen.records import DECOY_DIGITS, RECORD_NAMES, RECORD_VALUES, RECORD_ZONES, RECORDS_USED_FROM, apply_op, int_step, record_errors, with_record
from scram_gen.template import VARIANT_K
from scram_gen.templates import CORE

INT_TEMPLATES = sorted(t for t, tpl in CORE.items() if int_step(build_valid(tpl, np.random.default_rng(1), VARIANT_K["normal"])[1]) is not None)
FORMAT_END = re.compile(r"\(format: [^()]*\)\.?$")


def team(key="team-01", master=1234, **config):
    """The team's pack at its first attempt that needs no redraw, as ``generate`` would pick it."""
    for attempt in range(12):
        try:
            return build_team(master, key, attempt, Config(emit_answers=True, **config), default_target(4))
        except Redraw:
            continue
    raise AssertionError(f"{key}: no pack in 12 attempts")


def positions(pack):
    return {zone_id: i for i, zone_id in enumerate(pack["zoneOrder"], start=1)}


@pytest.fixture(scope="module")
def tb():
    return team()


def test_every_instance_has_a_decoy_that_is_never_an_answer(tb):
    pack, answers = tb.pack, tb.answers["answers"]
    assert pack["schemaVersion"] == 2 and lint_pack(pack, None) == []
    for _zone, slot in iter_slots(pack):
        for inst in slot["variants"].values():
            decoy = inst["answer"]["decoy"]
            assert len(decoy) == DECOY_DIGITS and decoy[0] == "1" and set(decoy) <= {"0", "1"}
            for step in inst["answer"]["steps"]:
                plain = answers[inst["instanceId"]][step["stepId"]]
                assert normalize_answer(step["normalizer"], decoy) not in ("invalid", "", normalize_answer(step["normalizer"], plain))
                assert answer_hash(pack["salt"], inst["instanceId"], step["stepId"], normalize_answer(step["normalizer"], decoy)) not in step["hashes"]
                if step["normalizer"]["kind"] in ("int", "float", "bitstring"):
                    assert len(decoy) > len(plain.strip()), "a decoy as short as a number or bit string answer could pass for a slip"


def test_lint_catches_a_decoy_that_is_an_answer(tb):
    pack = tb.pack
    slot = pack["zones"][0]["puzzles"][0]
    inst = slot["variants"]["normal"]
    real = tb.answers["answers"][inst["instanceId"]]["s1"]
    bad_inst = {**inst, "answer": {**inst["answer"], "decoy": real}}
    bad_slot = {**slot, "variants": {**slot["variants"], "normal": bad_inst}}
    tampered = {**pack, "zones": [{**pack["zones"][0], "puzzles": [bad_slot, *pack["zones"][0]["puzzles"][1:]]}, *pack["zones"][1:]]}
    assert any("honeypot decoy is an accepted answer" in e for e in lint_pack(tampered, None))


def test_records_come_from_the_seed_and_sit_on_the_first_three_zones(tb):
    pack = tb.pack
    pos = positions(pack)
    records = {}
    for zone, slot in iter_slots(pack):
        if "record" in slot:
            assert slot is not zone["meta"] and pos[zone["id"]] in RECORD_ZONES
            records[slot["slotId"]] = slot["record"]
        elif slot is not zone["meta"]:
            assert pos[zone["id"]] not in RECORD_ZONES
    assert len(records) == 3 * len(RECORD_ZONES)
    names = {r["name"] for r in records.values()}
    assert len(names) == len(records) and names <= set(RECORD_NAMES)
    assert all(RECORD_VALUES[0] <= r["value"] <= RECORD_VALUES[1] for r in records.values())
    # Same seed and team: the same records. Another team or another seed: other records.
    mine = [s.get("record") for _z, s in iter_slots(pack)]
    assert [s.get("record") for _z, s in iter_slots(team().pack)] == mine
    for other in (team("team-02"), team(master=1235)):
        assert [s.get("record") for _z, s in iter_slots(other.pack)] != mine


def test_record_values_are_two_digits_by_default_and_the_range_is_configurable(tb):
    values = lambda pack: [s["record"]["value"] for _z, s in iter_slots(pack) if "record" in s]
    assert RECORD_VALUES == (11, 89) and Config().record_values == RECORD_VALUES
    assert values(tb.pack) and all(10 <= v <= 99 for v in values(tb.pack))
    # The transformed answers keep the format: a whole number written without sign or leading zeros, never negative.
    pos = positions(tb.pack)
    for zone, slot in iter_slots(tb.pack):
        if pos[zone["id"]] >= RECORDS_USED_FROM:
            for inst in slot["variants"].values():
                for step in inst["answer"]["steps"]:
                    if any(n in step["prompt"] for n in RECORD_NAMES):
                        plain = tb.answers["answers"][inst["instanceId"]][step["stepId"]]
                        assert plain == str(int(plain)) and int(plain) >= 0
    narrow = team(record_values=(20, 24))
    assert values(narrow.pack) and all(20 <= v <= 24 for v in values(narrow.pack))
    assert lint_pack(narrow.pack, None) == []


def test_later_zones_name_an_earlier_record_and_the_easy_zones_name_none(tb):
    pack = tb.pack
    pos = positions(pack)
    earlier: dict[int, list[str]] = {}
    for zone, slot in iter_slots(pack):
        if "record" in slot:
            earlier.setdefault(pos[zone["id"]], []).append(slot["record"]["name"])
    used = 0
    for zone, slot in iter_slots(pack):
        for inst in slot["variants"].values():
            prompts = " ".join(s["prompt"] for s in inst["answer"]["steps"])
            named = [n for n in RECORD_NAMES if n in prompts]
            if pos[zone["id"]] < RECORDS_USED_FROM or slot is zone["meta"]:
                assert named == [], f"{slot['slotId']} names a record"
                continue
            assert len(named) <= 1
            if named:
                used += 1
                assert named[0] in [n for p, ns in earlier.items() if p < pos[zone["id"]] for n in ns]
                step = next(s for s in inst["answer"]["steps"] if named[0] in s["prompt"])
                assert step["normalizer"]["kind"] == "int" and FORMAT_END.search(step["prompt"])
                assert int(tb.answers["answers"][inst["instanceId"]][step["stepId"]]) >= 0
    assert used > 0


@pytest.mark.parametrize("template_id", INT_TEMPLATES)
@pytest.mark.parametrize("op", ["add", "subtract"])
def test_the_record_transform_is_checked_unique_and_in_range(template_id, op):
    template = CORE[template_id]
    record = {"name": "Coolant Constant", "value": RECORD_VALUES[0] if op == "subtract" else 47}
    for seed in range(6):
        _params, raw = build_valid(template, np.random.default_rng(seed), VARIANT_K["normal"])
        i = int_step(raw)
        if op == "subtract" and int(raw.steps[i].answer) < record["value"]:
            continue
        done = with_record(raw, record, op)
        expected = apply_op(int(raw.steps[i].answer), record, op)
        assert int(done.steps[i].answer) == expected >= 0
        assert "Coolant Constant" in done.steps[i].prompt and FORMAT_END.search(done.steps[i].prompt)
        assert [s.answer for j, s in enumerate(done.steps) if j != i] == [s.answer for j, s in enumerate(raw.steps) if j != i]
        # Only the right record value gives the answer: the transform is one to one.
        others = {apply_op(int(raw.steps[i].answer), {"value": v}, op) for v in range(RECORD_VALUES[0], RECORD_VALUES[1] + 1) if v != record["value"]}
        assert expected not in others
        # The solver check passes; a shown number equal to the new answer is the only allowed complaint (the generator
        # then tries another record or operation).
        errs = record_errors(template, raw, done, record, op)
        assert all("shown string" in e for e in errs), errs
        # A wrong expected answer is caught by the solver check.
        bad = with_record(raw, {**record, "value": record["value"] + 1}, op)
        assert "record: the solver with the record applied disagrees with the answer" in record_errors(template, raw, bad, record, op)
