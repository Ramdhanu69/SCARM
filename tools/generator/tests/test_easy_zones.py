"""The guards of the easy zones (docs/EASY_ZONES.md): what must be true of every puzzle of Zone 1 and Zone 2."""

from __future__ import annotations

import copy
import itertools
import re

import pytest

from scram_gen.checks import serialize
from scram_gen.easy import EASY_ZONES, MIN_CODES, ZONE_PAR_MINUTES, cells
from scram_gen.packwriter import Config, build_team, default_target, easy_layout, easy_zone_errors, expected_cost, par_seconds
from scram_gen.template import ROLES, VARIANT_K, VARIANTS, Unsolvable
from scram_gen.templates import ALL, CORE, EASY, META
from test_templates import build

LEGACY_CORE = {"breaker_panel", "control_rods", "coolant_network", "door_lock", "incident_db", "legacy_controller", "packet_forensics", "power_budget", "pump_standoff", "sensor_drift"}
LEGACY_META = {"meta_taps", "meta_cipher", "meta_lookup"}
RELAYS = [t for t in EASY.values() if not t.is_meta]
SEEDS = range(12)
JARGON = re.compile(
    r"\b(sat|crc|boolean|median|knapsack|wraparound|modulo|modular|hash|cipher|vigenere|algorithm|bitwise|xor|parity|checksum|polynomial|recursion|regex|payload|packet|latency|opcode|firmware)\b",
    re.IGNORECASE,
)


def texts(template, built) -> list[str]:
    """Every sentence a team reads for one instance."""
    out = [template.titles["reactor"], template.titles["cs"], template.concept, *built.hints, built.misleading_hint, *(s.prompt for s in built.steps)]
    for blocks in built.views.values():
        for b in blocks:
            out.append(b["title"])
            if b["kind"] == "text":
                out.append(b["data"]["text"])
            elif b["kind"] == "table":
                out += b["data"]["columns"]
    return out


def cost_extremes(template) -> tuple[float, float]:
    """Cheapest and dearest normal-variant draw the parameter ranges allow."""
    specs = template.param_specs()
    ranges = [range(int(lo), int(hi) + 1) for lo, hi in (s.range_at(VARIANT_K["normal"]) for s in specs)]
    costs = []
    for values in itertools.product(*ranges):
        params = dict(zip((s.name for s in specs), values))
        if not template.guard(params):
            costs.append(template.cost(params))
    return min(costs), max(costs)


def share_at_least(template, floor: float) -> float:
    specs = template.param_specs()
    ranges = [range(int(lo), int(hi) + 1) for lo, hi in (s.range_at(VARIANT_K["normal"]) for s in specs)]
    costs = [template.cost(dict(zip((s.name for s in specs), v))) for v in itertools.product(*ranges)]
    return sum(c >= floor - 1e-9 for c in costs) / len(costs)


def test_old_and_new_templates_stay_apart():
    assert set(CORE) == LEGACY_CORE and set(META) == LEGACY_META
    assert set(EASY) == {"gauge_check", "rod_order", "power_cut", "pump_circle", "door_state", "alarm_count", "meta_key_join", "meta_key_swap"}
    assert set(ALL) == set(CORE) | set(META) | set(EASY)


def test_the_zone_table_matches_the_templates():
    for position, (ids, meta) in EASY_ZONES.items():
        for slot, tid in enumerate(ids, start=1):
            assert (ALL[tid].easy_zone, ALL[tid].slot, ALL[tid].is_meta) == (position, slot, False), tid
        assert (ALL[meta].easy_zone, ALL[meta].is_meta) == (position, True)


def test_every_zone_fits_its_time_budget_even_in_the_worst_draw():
    """The parameter ranges alone keep the zone par inside the brief's minutes, so the budget never forces a redraw."""
    for position, (ids, meta) in EASY_ZONES.items():
        low, high = ZONE_PAR_MINUTES[position]
        extremes = [cost_extremes(ALL[t]) for t in (*ids, meta)]
        worst_fast = sum(par_seconds(c[0]) for c in extremes)
        worst_slow = sum(par_seconds(c[1]) for c in extremes)
        assert low * 60 <= worst_fast and worst_slow <= high * 60, f"zone {position}: {worst_fast / 60:.1f} to {worst_slow / 60:.1f} min, budget {low} to {high}"
        typical = sum(par_seconds(expected_cost(t)) for t in (*ids, meta))
        assert low * 60 <= typical <= high * 60


def test_the_ramp_can_always_be_kept_by_redrawing_one_slot():
    """A puzzle may be redrawn until it costs at least as much as the one before it; that must stay likely."""
    for position, (ids, _meta) in EASY_ZONES.items():
        extremes = [cost_extremes(ALL[t]) for t in ids]
        means = [expected_cost(t) for t in ids]
        assert means == sorted(means) and len(set(means)) == 3, f"zone {position}: the expected cost must rise from puzzle to puzzle"
        for before, after in zip(ids, ids[1:]):
            worst_floor = cost_extremes(ALL[before])[1]
            assert share_at_least(ALL[after], worst_floor) >= 0.5, f"{before} -> {after}"
        assert [e[1] for e in extremes] == sorted(e[1] for e in extremes)


@pytest.mark.parametrize("template", RELAYS, ids=[t.id for t in RELAYS])
def test_the_answer_is_on_one_console_inside_a_table_of_codes(template):
    for variant in VARIANTS:
        for seed in SEEDS:
            _, built, _ = build(template, seed, variant)
            code = built.answers[0]
            homes = [r for r in ROLES if code in set(cells(built.views[r]))]
            assert homes == [template.answer_home], f"{variant}/{seed}: the answer is on {homes}"
            table = {c for c in cells(built.views[template.answer_home]) if c.isdigit() and 101 <= int(c) <= 199}
            assert len(table) >= MIN_CODES and code in table


@pytest.mark.parametrize("template", RELAYS, ids=[t.id for t in RELAYS])
def test_the_guard_rejects_an_answer_that_leaks_or_hides_in_a_short_table(template):
    _, built, _ = build(template, 3, "normal")
    assert template.guard_instance(built) == []
    leaked = copy.deepcopy(built)
    other = next(r for r in ROLES if r != template.answer_home)
    leaked.views[other].append({"id": "x", "kind": "keyvalue", "title": "Note", "tier": "essential", "data": {"entries": [{"key": "Code", "value": int(built.answers[0])}]}})
    assert any("must appear once" in e for e in template.guard_instance(leaked))
    short = copy.deepcopy(built)
    for b in short.views[template.answer_home]:
        if b["kind"] == "table":
            b["data"]["rows"] = [r for r in b["data"]["rows"] if str(built.answers[0]) in map(str, r)][:1]
    assert any("single console could guess" in e or "cannot change" in e or "must appear once" in e for e in template.guard_instance(short))


@pytest.mark.parametrize("template", list(EASY.values()), ids=list(EASY))
def test_a_naive_solver_needs_all_four_consoles(template):
    """Only the four consoles together give the answer: drop any one and it fails; one console alone never solves it."""
    for seed in range(8):
        _, built, fragments = build(template, seed, "normal")
        views, files = serialize(built)
        canonical = [str(a) for a in built.answers]
        assert template.solve_from_views(views, files, fragments) == canonical
        for role in ROLES:
            without = {**views, role: []}
            held = [f for f in fragments if f["role"] != role] if fragments else fragments
            try:
                got = template.solve_from_views(without, files, held)
            except Unsolvable:
                continue
            assert got != canonical, f"{template.id}: {role} is not needed (seed {seed})"
            alone = {r: (views[r] if r == role else []) for r in ROLES}
            try:
                assert template.solve_from_views(alone, files, [f for f in fragments if f["role"] == role] if fragments else fragments) != canonical
            except Unsolvable:
                pass


@pytest.mark.parametrize("template", list(EASY.values()), ids=list(EASY))
def test_no_console_solves_it_alone(template):
    for seed in range(8):
        _, built, fragments = build(template, seed, "normal")
        views, files = serialize(built)
        canonical = [str(a) for a in built.answers]
        for role in ROLES:
            alone = {r: (views[r] if r == role else []) for r in ROLES}
            mine = [f for f in fragments if f["role"] == role] if fragments else fragments
            try:
                got = template.solve_from_views(alone, files, mine)
            except Unsolvable:
                continue
            assert got != canonical, f"{template.id}: {role} alone solves it (seed {seed})"


@pytest.mark.parametrize("template", list(EASY.values()), ids=list(EASY))
def test_every_console_opens_with_one_job_and_every_role_is_essential(template):
    for seed in range(8):
        _, built, _ = build(template, seed, "normal")
        for role in ROLES:
            first = built.views[role][0]
            assert first["id"] == f"job_{role.lower()}" and first["title"] == "Your job" and first["tier"] == "essential"
            assert first["data"]["text"].startswith("Your job:")
        assert set(built.required_roles) == set(ROLES)


@pytest.mark.parametrize("template", list(EASY.values()), ids=list(EASY))
def test_numbers_stay_small_and_words_stay_plain(template):
    for variant in VARIANTS:
        for seed in range(8):
            _, built, _ = build(template, seed, variant)
            for blocks in built.views.values():
                for b in blocks:
                    if b["kind"] == "table":
                        assert len(b["data"]["rows"]) <= 26
                        assert all(abs(c) <= 399 for row in b["data"]["rows"] for c in row if isinstance(c, int))
                    if b["kind"] == "keyvalue":
                        assert all(abs(e["value"]) <= 399 for e in b["data"]["entries"] if isinstance(e["value"], int))
            for text in texts(template, built):
                assert not JARGON.search(text), f"{template.id}: jargon in {text!r}"
            assert len(built.hints) == 3
            for text in (*built.hints, built.views[ROLES[0]][0]["data"]["text"]):
                assert len(text.split()) <= 60, text
            assert built.steps[0].prompt.rstrip(".").endswith(")") and "(format: " in built.steps[0].prompt


@pytest.mark.parametrize("template", list(EASY.values()), ids=list(EASY))
def test_the_stated_rule_changes_the_answer(template):
    for seed in range(20):
        _, built, fragments = build(template, seed, "normal")
        views, files = serialize(built)
        try:
            got = template.textbook_answer(views, files, fragments)
        except Unsolvable:
            continue  # ignoring the stated rule leads nowhere at all: that bites too, as in the generator's own check
        assert got != [str(a) for a in built.answers]


def test_teams_get_easy_zones_that_keep_budget_and_ramp(tmp_path):
    cfg = Config()
    target = default_target(4)
    for i in range(1, 9):
        tb = build_team(1234, f"team-{i:02d}", 0, cfg, target)
        assert tb.attempt == 0 and easy_zone_errors(tb.pack) == []
        zone_of = {z["id"]: z for z in tb.pack["zones"]}
        for position, zone_id in enumerate(tb.pack["zoneOrder"], start=1):
            zone = zone_of[zone_id]
            if position in EASY_ZONES:
                costs = [s["difficulty"] for s in zone["puzzles"]]
                assert costs == sorted(costs), f"team-{i:02d} zone {position}: {costs}"
                low, high = ZONE_PAR_MINUTES[position]
                assert low * 60 <= sum(s["parSeconds"] for s in [*zone["puzzles"], zone["meta"]]) <= high * 60


def test_easy_zone_errors_catch_a_broken_pack():
    tb = build_team(1234, "team-01", 0, Config(), default_target(4))
    assert easy_zone_errors(tb.pack) == []
    first = next(z for z in tb.pack["zones"] if z["id"] == tb.pack["zoneOrder"][0])

    swapped = copy.deepcopy(tb.pack)
    zone = next(z for z in swapped["zones"] if z["id"] == swapped["zoneOrder"][0])
    zone["puzzles"].reverse()
    assert any("must hold" in e for e in easy_zone_errors(swapped))

    harder_first = copy.deepcopy(tb.pack)
    zone = next(z for z in harder_first["zones"] if z["id"] == harder_first["zoneOrder"][0])
    zone["puzzles"][0]["difficulty"] = zone["puzzles"][2]["difficulty"] + 1
    assert any("get easier" in e for e in easy_zone_errors(harder_first))

    slow = copy.deepcopy(tb.pack)
    zone = next(z for z in slow["zones"] if z["id"] == slow["zoneOrder"][0])
    zone["meta"]["parSeconds"] += 900
    assert any("minute budget" in e for e in easy_zone_errors(slow))

    legacy_late = copy.deepcopy(tb.pack)
    zone = next(z for z in legacy_late["zones"] if z["id"] == legacy_late["zoneOrder"][2])
    zone["puzzles"][0]["templateId"] = first["puzzles"][0]["templateId"]
    assert any("must hold the old templates" in e for e in easy_zone_errors(legacy_late))


def test_classic_zones_and_the_standard_profile_keep_the_old_layout():
    tb = build_team(1234, "team-01", 0, Config(easy_zones=False), default_target(4, easy_zones=False))
    assert not {s["templateId"] for z in tb.pack["zones"] for s in [*z["puzzles"], z["meta"]]} & set(EASY)
    assert easy_zone_errors(tb.pack) == []
    assert easy_layout(Config()) and not easy_layout(Config(easy_zones=False)) and not easy_layout(Config(profile="standard"))
    assert default_target(4, "standard") == default_target(4, "standard", easy_zones=False)
    assert default_target(4) < default_target(4, easy_zones=False)
