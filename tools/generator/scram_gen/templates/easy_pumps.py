"""Pump Circle: find the pumps that wait for each other. Zone 2, puzzle 1, three handoffs plus a stated trap rule.

The HACKER holds the pump status; the stated trap rule is that a pump marked OFFLINE is not waiting for anyone.
The OPERATOR holds who each pump waits for. Two circles of three pumps exist, but one of them runs through the OFFLINE
pump, so exactly one real circle is left. The SAFETY_OFFICER holds the restart rule (the lowest or the highest pump
number of the circle) and the ENGINEER holds every pump's restart code. Chain: Hacker -> Operator -> Safety Officer
-> Engineer. The textbook answer ignores the OFFLINE note: it applies the restart rule to every pump in any circle,
and the plan puts the extreme pump in the false circle.
"""

from __future__ import annotations

from .. import blocks as B
from ..easy import Relay, draw_codes, entries, number, rows, set_cell, set_entry, swap_cells
from ..helpers import sample, shuffled
from ..registry import ParamSpec
from ..template import BuiltInstance, Unsolvable

RULE_KEY = "Restart the pump with the"
NOBODY = "nobody"


def _cycles(waits: dict[int, int | None]) -> list[tuple[int, ...]]:
    """Every circle in a graph where each pump waits for at most one other pump, each as a sorted tuple."""
    found: set[tuple[int, ...]] = set()
    for start in waits:
        path: list[int] = []
        node: int | None = start
        while node is not None and node not in path:
            path.append(node)
            node = waits.get(node)
        if node is not None:
            found.add(tuple(sorted(path[path.index(node) :])))
    return sorted(found)


class PumpCircle(Relay):
    id = "pump_circle"
    concept = "Following links to find a circle, and ignoring what is marked out of service"
    titles = {"reactor": "Pump Circle", "cs": "find the pumps that wait for each other"}
    easy_zone, slot, handoffs = 2, 1, 3
    cost_band = (4.3, 4.7)
    answer_home = "ENGINEER"
    JOBS = {
        "HACKER": "Your job: say which pump is OFFLINE. Look at your pump status. Tell the Operator: the number of the pump that is marked OFFLINE.",
        "OPERATOR": "Your job: find the circle of three pumps. Ask the Hacker which pump is OFFLINE and ignore its row. Follow who waits for whom until three pumps wait for each other in a circle. Tell the Safety Officer: the three pump numbers of that circle.",
        "SAFETY_OFFICER": "Your job: pick the pump to restart. Ask the Operator for the three pumps of the circle and use your restart rule to choose one of them. Tell the Engineer: the number of that pump.",
        "ENGINEER": "Your job: type the start-up code K. Wait until the Safety Officer names the pump to restart. Find that pump in your table and type its restart code.",
    }
    HINTS = (
        "Every console starts with a tab called Your job. The Hacker names the OFFLINE pump, the Operator finds the circle, the Safety Officer picks the pump, and the Engineer looks up the code.",
        "A circle is three pumps that wait for each other. The OFFLINE pump is not waiting for anyone, so cross out its row first. After that only one circle is left.",
        "Take the three pumps of that circle and pick the one the restart rule asks for, the lowest or the highest number. The Engineer types the restart code of that pump.",
    )
    NUDGE = "Follow the arrows with a finger: from a pump to the pump it waits for, and on, until you are back where you started."

    def param_specs(self, profile="gentle"):
        return (ParamSpec("n_pumps", "pumps in the plant", 6, 6, 9, 6, 10),)

    def cost(self, params, profile="gentle"):
        return 2.2 + 0.33 * params["n_pumps"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n = params["n_pumps"]
        pumps = sorted(int(x) for x in sample(rng, range(11, 100), n))
        lowest = bool(rng.integers(2))
        six = [int(x) for x in sample(rng, pumps, 6)]
        extreme = min(six) if lowest else max(six)
        decoy = [extreme, *sample(rng, [x for x in six if x != extreme], 2)]
        real = [x for x in six if x not in decoy]
        offline = int(decoy[int(rng.integers(3))])
        waits: dict[int, int | None] = {}
        for circle in (shuffled(rng, real), shuffled(rng, decoy)):
            for i, p in enumerate(circle):
                waits[int(p)] = int(circle[(i + 1) % 3])
        placed = list(six)
        for t in shuffled(rng, [x for x in pumps if x not in six]):
            waits[t] = None if rng.random() < 0.3 else int(placed[int(rng.integers(len(placed)))])
            placed.append(t)
        codes = dict(zip(pumps, draw_codes(rng, n)))
        views = {
            "HACKER": self.view(
                "HACKER",
                B.table("status", "Pump status", ["Pump", "Status"], [[p, "OFFLINE" if p == offline else "ONLINE"] for p in pumps]),
                B.text("statusnote", "Rule about OFFLINE pumps", "A pump marked OFFLINE is not waiting for anyone. Its row in the Operator's waiting list must be ignored."),
            ),
            "OPERATOR": self.view(
                "OPERATOR",
                B.table("waits", "Who waits for whom", ["Pump", "Waiting for"], [[p, NOBODY if waits[p] is None else waits[p]] for p in pumps]),
                B.text(
                    "waitnote", "How to find the circle",
                    "A circle is three pumps that wait for each other: A waits for B, B waits for C, and C waits for A. "
                    "Follow the arrows from pump to pump. Ignore the row of the OFFLINE pump. Exactly one circle is left.",
                ),
            ),
            "SAFETY_OFFICER": self.view(
                "SAFETY_OFFICER",
                B.keyvalue("restart", "Restart rule", [(RULE_KEY, "LOWEST number" if lowest else "HIGHEST number")]),
                B.text("restartnote", "How to use the rule", "The circle has three pumps. Restart only one of them: the one with the LOWEST or the HIGHEST pump number, as the rule says."),
            ),
            "ENGINEER": self.view(
                "ENGINEER",
                B.text("check", "Start-up check", "The reactor starts only when you enter code K. K is the restart code of the one pump that has to be restarted."),
                B.table("restartcodes", "Restart codes", ["Pump", "Restart code"], [[p, codes[p]] for p in pumps]),
            ),
        }
        planted = {"pumps": pumps, "waits": waits, "real": sorted(real), "decoy": sorted(decoy), "offline": offline, "lowest": lowest}
        return self.finish(views, codes[min(real) if lowest else max(real)], planted)

    @staticmethod
    def _parse(views):
        offline = {number(p, "a pump") for p, s in rows(views, "HACKER", "status") if s == "OFFLINE"}
        waits = {number(p, "a pump"): (None if w == NOBODY else number(w, "a pump")) for p, w in rows(views, "OPERATOR", "waits")}
        rule = entries(views, "SAFETY_OFFICER", "restart")[RULE_KEY]
        codes = {number(p, "a pump"): number(c, "a code") for p, c in rows(views, "ENGINEER", "restartcodes")}
        return offline, waits, rule.startswith("LOWEST"), codes

    def _code(self, views, textbook: bool) -> list[str]:
        offline, waits, lowest, codes = self._parse(views)
        if not textbook:
            waits = {p: (None if p in offline else w) for p, w in waits.items()}
        circles = _cycles(waits)
        if textbook:  # ignores the OFFLINE note: any pump of any circle may be the extreme one
            members = sorted({p for c in circles for p in c})
        else:
            if len(circles) != 1 or len(circles[0]) != 3:
                raise Unsolvable(f"{len(circles)} circles, not exactly one circle of three")
            members = list(circles[0])
        if not members:
            raise Unsolvable("no circle")
        pump = min(members) if lowest else max(members)
        if pump not in codes:
            raise Unsolvable("no code for that pump")
        return [str(codes[pump])]

    def solve_from_views(self, views, files, fragments=None):
        return self._code(views, False)

    def textbook_answer(self, views, files, fragments=None):
        return self._code(views, True)

    def _candidates(self, built: BuiltInstance):
        p = built.planted
        n = len(p["pumps"])
        yield "HACKER", [("status.offline", set_cell("HACKER", "status", p["pumps"].index(p["offline"]), 1, "ONLINE"))]
        yield "OPERATOR", [("waits.row", set_cell("OPERATOR", "waits", i, 1, NOBODY)) for i in range(n)]
        yield "SAFETY_OFFICER", [("restart.rule", set_entry("SAFETY_OFFICER", "restart", 0, "HIGHEST number" if p["lowest"] else "LOWEST number"))]
        yield "ENGINEER", [("codes.swap", swap_cells("ENGINEER", "restartcodes", 1, i, j)) for i in range(n) for j in range(i + 1, n)]

    def structure(self, built: BuiltInstance) -> list[str]:
        p, errs = built.planted, []
        waits = p["waits"]
        if p["offline"] not in p["decoy"] or p["offline"] in p["real"]:
            errs.append("the OFFLINE pump must belong to the false circle only")
        after = {k: (None if k == p["offline"] else v) for k, v in waits.items()}
        if _cycles(after) != [tuple(p["real"])]:
            errs.append("after ignoring the OFFLINE pump there is not exactly one circle, of three pumps")
        if sorted(_cycles(waits)) != sorted([tuple(p["real"]), tuple(p["decoy"])]):
            errs.append("the plan does not contain exactly the real and the false circle")
        every = [*p["real"], *p["decoy"]]
        if (min(every) if p["lowest"] else max(every)) not in p["decoy"]:
            errs.append("the extreme pump must sit in the false circle so the OFFLINE note matters")
        return errs


TEMPLATE = PumpCircle()
