"""Gauge Check: find the gauge outside its limits. Zone 1, puzzle 1, two handoffs.

OPERATOR and HACKER each read out the readings of half the gauges. The SAFETY_OFFICER holds every gauge's allowed
lowest and highest value and finds the one gauge outside them. The ENGINEER turns that gauge into the start-up
code K: the column of the loop in service. Chain: Operator + Hacker -> Safety Officer -> Engineer.
The stated choice the textbook answer ignores: the loop in service (it takes the other loop's code).
"""

from __future__ import annotations

from .. import blocks as B
from ..easy import Relay, draw_codes, entries, number, rows, set_cell, set_entry
from ..helpers import sample
from ..registry import ParamSpec
from ..template import BuiltInstance, Unsolvable

GAUGES = (
    "Steam pressure", "Tank level", "Pump A speed", "Pump B speed", "Feed water flow", "Oil pressure", "Coolant inlet temp",
    "Coolant outlet temp", "Turbine speed", "Bearing temp", "Vent temp", "Seal pressure", "Boiler level", "Sump level",
    "Condenser vacuum", "Exhaust temp", "Cooling flow", "Drain flow", "Fan speed", "Generator load",
)


class GaugeCheck(Relay):
    id = "gauge_check"
    concept = "Comparing readings with allowed limits"
    titles = {"reactor": "Gauge Check", "cs": "find the gauge outside its limits"}
    easy_zone, slot, handoffs = 1, 1, 2
    cost_band = (2.6, 3.0)
    answer_home = "ENGINEER"
    JOBS = {
        "OPERATOR": "Your job: read out your gauge readings. Tell the Safety Officer: the name and the reading of every gauge in your table, one gauge at a time. The Hacker reads out the other gauges.",
        "HACKER": "Your job: read out your gauge readings. Tell the Safety Officer: the name and the reading of every gauge in your table, one gauge at a time. The Operator reads out the other gauges.",
        "SAFETY_OFFICER": "Your job: find the faulty gauge. Listen to the Operator and the Hacker and compare each reading with the lowest and the highest allowed value in your table. Tell the Engineer: the name of the one gauge that is outside its limits.",
        "ENGINEER": "Your job: type the start-up code K. Wait until the Safety Officer names the faulty gauge. Find its row in your code table, take the code in the column of the loop in service, and type it.",
    }
    HINTS = (
        "Every console starts with a tab called Your job. Read it first: it says what to do and who to tell.",
        "The Operator and the Hacker read their gauge readings to the Safety Officer. The Safety Officer compares each reading with the allowed limits and tells the Engineer which gauge is faulty.",
        "The faulty gauge is the one whose reading is below its lowest allowed value or above its highest allowed value. The Engineer finds that gauge's row in the code table and takes the code in the column of the loop in service.",
    )
    NUDGE = "Read your table out loud, slowly, one line at a time, and let the others write it down."

    def param_specs(self, profile="gentle"):
        return (ParamSpec("n_gauges", "gauges on the panel", 4, 4, 7, 3, 9),)

    def cost(self, params, profile="gentle"):
        return 1.4 + 0.28 * params["n_gauges"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n = params["n_gauges"]
        names = sample(rng, GAUGES, n)
        limits = {}
        for g in names:
            lo = int(rng.integers(16, 48))
            limits[g] = (lo, lo + int(rng.integers(20, 41)))
        faulty = names[int(rng.integers(n))]
        readings = {}
        for g in names:
            lo, hi = limits[g]
            if g == faulty:
                gap = int(rng.integers(4, 13))
                readings[g] = lo - gap if rng.integers(2) else hi + gap
            else:
                readings[g] = int(rng.integers(lo + 3, hi - 2))
        half = (n + 1) // 2
        first, second = names[:half], names[half:]
        loop = "AB"[int(rng.integers(2))]
        codes = draw_codes(rng, 2 * n)
        by_gauge = {g: (codes[2 * i], codes[2 * i + 1]) for i, g in enumerate(sorted(names))}

        def table(group):
            return [[g, readings[g]] for g in sorted(group)]

        views = {
            "OPERATOR": self.view("OPERATOR", B.table("readings", "Gauge readings: panel 1", ["Gauge", "Reading"], table(first))),
            "HACKER": self.view("HACKER", B.table("feed", "Gauge readings: panel 2", ["Gauge", "Reading"], table(second))),
            "SAFETY_OFFICER": self.view(
                "SAFETY_OFFICER",
                B.table("gaugelimits", "Allowed limits", ["Gauge", "Lowest allowed", "Highest allowed"], [[g, *limits[g]] for g in sorted(names)]),
                B.text(
                    "limitnote", "How to check",
                    "A gauge is faulty when its reading is BELOW its lowest allowed value or ABOVE its highest allowed value. "
                    "A reading inside its limits is fine. Exactly one gauge is faulty.",
                ),
            ),
            "ENGINEER": self.view(
                "ENGINEER",
                B.text("check", "Start-up check", "The reactor starts only when you enter code K. K is the panel code of the one faulty gauge. Use the column of the loop that is in service."),
                B.keyvalue("loop", "Loop in service", [("Loop in service", loop)]),
                B.table("gaugecodes", "Panel codes", ["Gauge", "Loop A code", "Loop B code"], [[g, *by_gauge[g]] for g in sorted(names)]),
            ),
        }
        planted = {"faulty": faulty, "loop": loop, "gaugelimits": limits, "readings": readings, "first": first, "second": second}
        return self.finish(views, by_gauge[faulty]["AB".index(loop)], planted)

    @staticmethod
    def _parse(views):
        readings = {}
        for role, local_id in (("OPERATOR", "readings"), ("HACKER", "feed")):
            for g, r in rows(views, role, local_id):
                readings[g] = number(r, "a reading")
        limits = {g: (number(lo, "a limit"), number(hi, "a limit")) for g, lo, hi in rows(views, "SAFETY_OFFICER", "gaugelimits")}
        loop = entries(views, "ENGINEER", "loop")["Loop in service"]
        codes = {g: (number(a, "a code"), number(b, "a code")) for g, a, b in rows(views, "ENGINEER", "gaugecodes")}
        return readings, limits, loop, codes

    @staticmethod
    def _faulty(readings, limits) -> str:
        try:
            bad = [g for g, (lo, hi) in limits.items() if not lo <= readings[g] <= hi]
        except KeyError as e:
            raise Unsolvable(f"no reading for {e}") from None
        if len(bad) != 1:
            raise Unsolvable(f"{len(bad)} gauges are outside their limits")
        return bad[0]

    def _code(self, views, other_loop: bool) -> list[str]:
        readings, limits, loop, codes = self._parse(views)
        g = self._faulty(readings, limits)
        if loop not in ("A", "B") or g not in codes:
            raise Unsolvable("no code for the faulty gauge")
        return [str(codes[g][("AB".index(loop) + int(other_loop)) % 2])]

    def solve_from_views(self, views, files, fragments=None):
        return self._code(views, False)

    def textbook_answer(self, views, files, fragments=None):
        return self._code(views, True)

    def _candidates(self, built: BuiltInstance):
        p = built.planted
        yield "OPERATOR", [("readings.value", set_cell("OPERATOR", "readings", i, 1, 0)) for i in range(len(p["first"]))]
        yield "HACKER", [("feed.value", set_cell("HACKER", "feed", i, 1, 0)) for i in range(len(p["second"]))]
        yield "SAFETY_OFFICER", [("limits.lowest", set_cell("SAFETY_OFFICER", "gaugelimits", i, 1, 150)) for i in range(len(p["gaugelimits"]))]
        yield "ENGINEER", [("loop.in_service", set_entry("ENGINEER", "loop", 0, "B" if p["loop"] == "A" else "A"))]

    def structure(self, built: BuiltInstance) -> list[str]:
        p, errs = built.planted, []
        if [g for g, (lo, hi) in p["gaugelimits"].items() if not lo <= p["readings"][g] <= hi] != [p["faulty"]]:
            errs.append("not exactly one gauge outside its limits")
        for g, (lo, hi) in p["gaugelimits"].items():
            if min(abs(p["readings"][g] - lo), abs(p["readings"][g] - hi)) < (4 if g == p["faulty"] else 3):
                errs.append(f"{g}: reading too close to a limit")
        if not p["first"] or not p["second"]:
            errs.append("a panel has no gauges")
        return errs


TEMPLATE = GaugeCheck()
