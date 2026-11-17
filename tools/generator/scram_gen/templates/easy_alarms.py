"""Alarm Count: count the different alarms of one area. Zone 2, puzzle 3, four handoffs plus a stated trap rule.

The ENGINEER names the area and holds the table that turns a count into the start-up code K. The HACKER knows which
sensors stand in which area. The OPERATOR holds the alarm log (an alarm number can come back) and reads out the alarm
numbers of the sensors of that area. The SAFETY_OFFICER holds the counting rule: each different alarm number counts
once. Chain: Engineer -> Hacker -> Operator -> Safety Officer -> Engineer. The textbook answer ignores the rule and
counts every row; the draw makes sure at least one number comes back, so that count is another number.
Alarm numbers are 200..399 and the codes 101..199, so no alarm number can equal the answer.
"""

from __future__ import annotations

from .. import blocks as B
from ..easy import Relay, draw_codes, entries, number, rows, set_cell, set_entry
from ..helpers import sample, shuffled
from ..registry import ParamSpec
from ..template import BuiltInstance, Unsolvable

AREAS = ("Pump room", "Turbine hall", "Control room", "Cooling tower", "Fuel store", "Switch yard")
RULE_KEY = "How to count"
RULE_ONCE = "Count each different alarm number ONCE. If a number comes again, it is the same alarm: do not count it again."
RULE_EVERY = "Count EVERY alarm number you hear, including the ones that come again."
MAX_COUNT = 8  # the Engineer's table runs from 1 to 8; a count is never higher than 6


class AlarmCount(Relay):
    id = "alarm_count"
    concept = "Counting different items once, in the rows that belong to one group"
    titles = {"reactor": "Alarm Count", "cs": "count the alarms in one area"}
    easy_zone, slot, handoffs = 2, 3, 4
    cost_band = (5.5, 5.9)
    answer_home = "ENGINEER"
    JOBS = {
        "ENGINEER": "Your job: start the chain and type the start-up code K. Tell the Hacker: the area named in your start-up check. When the Safety Officer tells you how many different alarms came from that area, find that number in your table and type its code.",
        "HACKER": "Your job: name the sensors of one area. Ask the Engineer which area is wanted. Look at your sensor list. Tell the Operator: the name of every sensor that stands in that area.",
        "OPERATOR": "Your job: read out the alarm numbers. Ask the Hacker for the sensors of the area. In your alarm log, look only at the rows of those sensors. Tell the Safety Officer: the alarm number of each of those rows, one at a time, repeats included.",
        "SAFETY_OFFICER": "Your job: count the different alarms. Listen to the alarm numbers the Operator reads out. Count each different alarm number once, even when you hear it again. Tell the Engineer: how many different alarm numbers you counted.",
    }
    HINTS = (
        "Every console starts with a tab called Your job. The Engineer names the area, the Hacker names its sensors, the Operator reads the alarm numbers of those sensors, and the Safety Officer counts.",
        "Only the rows of the sensors in that area count. Write down their alarm numbers. An alarm number that comes back is the same alarm, so cross out the repeats.",
        "The number of different alarm numbers that are left is the count. The Engineer finds that count in the table and types its code.",
    )
    NUDGE = "Write the alarm numbers in a list as you hear them, so that a number that comes back is easy to spot."

    def param_specs(self, profile="gentle"):
        return (ParamSpec("n_rows", "rows in the alarm log", 9, 9, 12, 8, 14),)

    def cost(self, params, profile="gentle"):
        return 3.1 + 0.26 * params["n_rows"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n_rows = params["n_rows"]
        m = min(4 + int(rng.integers(3)), n_rows - 4)  # rows of the area: 4 to 6
        d = 2 + int(rng.integers(min(3, m - 2)))  # different alarm numbers among them: 2 to 4, always fewer than m
        area, other_a, other_b = sample(rng, AREAS, 3)
        sensors = [f"S-{x}" for x in sorted(int(v) for v in sample(rng, range(11, 100), 7))]
        order = shuffled(rng, sensors)
        in_area, others = order[:3], order[3:]
        areas = {**{s: area for s in in_area}, **{s: (other_a if i < 2 else other_b) for i, s in enumerate(others)}}
        numbers = [int(x) for x in sample(rng, range(200, 400), d + (n_rows - m))]
        mine, rest = numbers[:d], numbers[d:]
        mine_rows = shuffled(rng, mine + [mine[int(rng.integers(d))] for _ in range(m - d)])
        log = [(in_area[i % 3], a) for i, a in enumerate(mine_rows)]
        log += [(others[i % 4] if i < 4 else others[int(rng.integers(4))], a) for i, a in enumerate(rest)]
        log = shuffled(rng, log)
        minutes = sorted(int(x) for x in sample(rng, range(60), n_rows))
        log_rows = [[f"08:{t:02d}", s, a] for t, (s, a) in zip(minutes, log)]
        codes = dict(zip(range(1, MAX_COUNT + 1), draw_codes(rng, MAX_COUNT)))
        views = {
            "ENGINEER": self.view(
                "ENGINEER",
                B.text("check", "Start-up check", "The reactor starts only when you enter code K. K is the code for the number of DIFFERENT alarms that came from the area shown below."),
                B.keyvalue("area", "Area to check", [("Area", area)]),
                B.table("countcodes", "Number of different alarms: code", ["Different alarms", "Code"], [[c, codes[c]] for c in codes]),
            ),
            "HACKER": self.view(
                "HACKER",
                B.table("sensors", "Sensor list", ["Sensor", "Area"], [[s, areas[s]] for s in sensors]),
            ),
            "OPERATOR": self.view(
                "OPERATOR",
                B.table("log", "Alarm log", ["Time", "Sensor", "Alarm number"], log_rows),
                B.text("lognote", "How to use the log", "An alarm number can come back later in the log. Read out only the rows of the sensors the Hacker names, and read out every one of those rows."),
            ),
            "SAFETY_OFFICER": self.view(
                "SAFETY_OFFICER",
                B.keyvalue("rule", "Counting rule", [(RULE_KEY, RULE_ONCE)]),
            ),
        }
        planted = {"area": area, "in_area": in_area, "log": log_rows, "mine": mine, "m": m, "d": d, "areas": areas, "rest": rest}
        return self.finish(views, codes[d], planted)

    @staticmethod
    def _parse(views):
        area = entries(views, "ENGINEER", "area")["Area"]
        codes = {number(c, "a count"): number(k, "a code") for c, k in rows(views, "ENGINEER", "countcodes")}
        sensors = {s for s, a in rows(views, "HACKER", "sensors") if a == area}
        log = [(s, number(a, "an alarm number")) for _t, s, a in rows(views, "OPERATOR", "log")]
        rule = entries(views, "SAFETY_OFFICER", "rule")[RULE_KEY]
        return codes, [a for s, a in log if s in sensors], rule

    def _code(self, views, textbook: bool) -> list[str]:
        codes, alarms, rule = self._parse(views)
        if textbook or rule == RULE_EVERY:
            count = len(alarms)
        elif rule == RULE_ONCE:
            count = len(set(alarms))
        else:
            raise Unsolvable("no counting rule")
        if count not in codes:
            raise Unsolvable("no code for that count")
        return [str(codes[count])]

    def solve_from_views(self, views, files, fragments=None):
        return self._code(views, False)

    def textbook_answer(self, views, files, fragments=None):
        return self._code(views, True)

    def _candidates(self, built: BuiltInstance):
        p = built.planted
        sensors = sorted(p["areas"])
        elsewhere = [s for s in sensors if s not in p["in_area"]]
        other_area = next(a for a in p["areas"].values() if a != p["area"])
        yield "ENGINEER", [
            ("area.name", set_entry("ENGINEER", "area", 0, other_area)),
            *[("codes.cell", set_cell("ENGINEER", "countcodes", i, 1, 0)) for i in range(MAX_COUNT)],
        ]
        yield "HACKER", [("sensors.area", set_cell("HACKER", "sensors", sensors.index(s), 1, p["area"])) for s in elsewhere]
        yield "OPERATOR", [("log.alarm", set_cell("OPERATOR", "log", i, 2, 0)) for i in range(len(p["log"]))]
        yield "SAFETY_OFFICER", [("rule.how", set_entry("SAFETY_OFFICER", "rule", 0, RULE_EVERY))]

    def structure(self, built: BuiltInstance) -> list[str]:
        p, errs = built.planted, []
        mine = [a for _t, s, a in p["log"] if s in p["in_area"]]
        if len(mine) != p["m"] or len(set(mine)) != p["d"] or not 2 <= p["d"] < p["m"]:
            errs.append("the rows of the area do not have fewer different numbers than rows")
        if set(mine) & {a for _t, s, a in p["log"] if s not in p["in_area"]}:
            errs.append("an alarm number of the area also comes from another area")
        if {s for _t, s, _a in p["log"] if s in p["in_area"]} != set(p["in_area"]):
            errs.append("a sensor of the area has no row in the log")
        if len({p["areas"][s] for s in p["in_area"]}) != 1 or sum(1 for a in p["areas"].values() if a == p["area"]) != 3:
            errs.append("the area does not have exactly the three planted sensors")
        if p["m"] > MAX_COUNT:
            errs.append("the table has no code for the number of rows")
        return errs


TEMPLATE = AlarmCount()
