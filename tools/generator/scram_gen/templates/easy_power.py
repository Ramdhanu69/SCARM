"""Power Cut: find the first load to switch off. Zone 1, puzzle 3, three handoffs plus one extra rule.

The ENGINEER holds the backup budget (kW). The SAFETY_OFFICER holds the priority list; the extra rule is that
PROTECTED loads come first. The OPERATOR holds every load's draw and adds them up in the order the Safety Officer
reads them: the first load that would take the total above the budget is cut. The HACKER holds every load's code.
Chain: (Engineer + Safety Officer) -> Operator -> Hacker -> Engineer. The textbook answer ignores PROTECTED.
No running total ever equals the budget, so there is no tie to argue about.
"""

from __future__ import annotations

from .. import blocks as B
from ..easy import Relay, draw_codes, entries, number, rows, set_cell, set_entry, swap_cells
from ..helpers import sample
from ..registry import ParamSpec
from ..template import BuiltInstance, Unsolvable

LOADS = (
    "Feed pump", "Control lights", "Alarm panel", "Fan A", "Fan B", "Heater", "Radio", "Sump pump", "Door motors", "Camera rack",
    "Cooling fan", "Lab socket", "Crane", "Vent damper", "Gate lights", "Water heater",
)
PROTECTED = "PROTECTED"


class PowerCut(Relay):
    id = "power_cut"
    concept = "Adding up in a stated order until a budget runs out"
    titles = {"reactor": "Power Cut", "cs": "find the first load to switch off"}
    easy_zone, slot, handoffs = 1, 3, 3
    cost_band = (3.5, 4.0)
    answer_home = "HACKER"
    JOBS = {
        "ENGINEER": "Your job: type the start-up code K. Tell the Operator: the backup budget in kW from your console. When the Hacker gives you the code of the first load that is cut, type it as K.",
        "SAFETY_OFFICER": "Your job: read out the order in which the loads get power. Read the PROTECTED loads first, then the other loads, each group by priority number (1 first). Tell the Operator: the loads, one at a time, in that order.",
        "OPERATOR": "Your job: add up the loads. Ask the Engineer for the budget. Take the loads in the order the Safety Officer reads them and keep a running total of their draws. Tell the Hacker: the name of the first load that takes the total above the budget.",
        "HACKER": "Your job: look up load codes. Wait until the Operator names the first load that is cut, then find it in your code table. Tell the Engineer: its code.",
    }
    HINTS = (
        "Every console starts with a tab called Your job. The Engineer gives the budget, the Safety Officer gives the order, the Operator adds up, and the Hacker looks up the code.",
        "Switch the loads on in the order the Safety Officer reads them: PROTECTED loads first, then the rest by priority number. Add each draw to a running total.",
        "The first load that would take the running total above the budget is the first one cut. The Hacker finds that load's code and the Engineer types it.",
    )
    NUDGE = "Write the running total down after every load, so you can check it again if you lose count."

    def param_specs(self, profile="gentle"):
        return (ParamSpec("n_loads", "loads on the backup supply", 6, 6, 9, 5, 10),)

    def cost(self, params, profile="gentle"):
        return 1.4 + 0.34 * params["n_loads"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n = params["n_loads"]
        names = sample(rng, LOADS, n)  # names[i] has priority i + 1
        draw = {g: 5 * int(rng.integers(1, 9)) for g in names}
        protected = sample(rng, names[2:], 1 + int(n >= 8))
        order = sorted(protected, key=names.index) + [g for g in names if g not in protected]
        cut = 2 + int(rng.integers(n - 2))  # index in ``order`` of the first load that is cut: at least two loads stay on
        kept = sum(draw[g] for g in order[:cut])
        budget = kept + 1 + int(rng.integers(draw[order[cut]] - 1))
        codes = dict(zip(sorted(names), draw_codes(rng, n)))
        views = {
            "ENGINEER": self.view(
                "ENGINEER",
                B.text("check", "Start-up check", "The reactor is running on the backup supply, which is too small for every load. K is the code of the FIRST load that has to be cut."),
                B.keyvalue("budget", "Backup supply", [("Budget (kW)", budget)]),
            ),
            "SAFETY_OFFICER": self.view(
                "SAFETY_OFFICER",
                B.table(
                    "priority", "Load priority", ["Priority", "Load", "Protected"],
                    [[i + 1, g, PROTECTED if g in protected else "no"] for i, g in enumerate(names)],
                ),
                B.text(
                    "listnote", "How to read the list out",
                    "PROTECTED loads are switched on first, whatever their priority number. Then the other loads follow, priority 1 first. Read the loads out one at a time.",
                ),
            ),
            "OPERATOR": self.view(
                "OPERATOR",
                B.table("draws", "Load draws", ["Load", "Draw (kW)"], [[g, draw[g]] for g in sorted(names)]),
                B.text(
                    "addnote", "How to add up",
                    "Switch the loads on one by one in the order you hear them and keep a running total of their draws. "
                    "The first load that would take the total ABOVE the budget is cut, and so is every load after it.",
                ),
            ),
            "HACKER": self.view("HACKER", B.table("loadcodes", "Load codes", ["Load", "Code"], [[g, codes[g]] for g in sorted(names)])),
        }
        planted = {"names": names, "protected": protected, "order": order, "draw": draw, "budget": budget, "cut": cut}
        return self.finish(views, codes[order[cut]], planted)

    @staticmethod
    def _parse(views):
        table = [(number(p, "a priority"), g, flag) for p, g, flag in rows(views, "SAFETY_OFFICER", "priority")]
        draws = {g: number(d, "a draw") for g, d in rows(views, "OPERATOR", "draws")}
        budget = number(entries(views, "ENGINEER", "budget")["Budget (kW)"], "the budget")
        codes = {g: number(c, "a code") for g, c in rows(views, "HACKER", "loadcodes")}
        return table, draws, budget, codes

    def _code(self, views, textbook: bool) -> list[str]:
        table, draws, budget, codes = self._parse(views)
        first = [g for p, g, f in sorted(table) if f == PROTECTED and not textbook]
        order = first + [g for p, g, f in sorted(table) if g not in first]
        total = 0
        for g in order:
            total += draws.get(g, 0)
            if total > budget:
                if g not in codes:
                    raise Unsolvable("no code for the load that is cut")
                return [str(codes[g])]
        raise Unsolvable("no load has to be cut")

    def solve_from_views(self, views, files, fragments=None):
        return self._code(views, False)

    def textbook_answer(self, views, files, fragments=None):
        return self._code(views, True)

    def _candidates(self, built: BuiltInstance):
        p = built.planted
        n = len(p["names"])
        toggle = [("priority.protected", set_cell("SAFETY_OFFICER", "priority", i, 2, "no" if p["names"][i] in p["protected"] else PROTECTED)) for i in range(n)]
        swaps = [("priority.number", swap_cells("SAFETY_OFFICER", "priority", 0, i, i + 1)) for i in range(n - 1)]
        yield "ENGINEER", [("budget.kw", set_entry("ENGINEER", "budget", 0, 999))]
        yield "SAFETY_OFFICER", toggle + swaps
        yield "OPERATOR", [("draws.kw", set_cell("OPERATOR", "draws", i, 1, 200)) for i in range(n)]
        yield "HACKER", [("codes.swap", swap_cells("HACKER", "loadcodes", 1, i, j)) for i in range(n) for j in range(i + 1, n)]

    def structure(self, built: BuiltInstance) -> list[str]:
        p, errs = built.planted, []
        totals, running = [], 0
        for g in p["order"]:
            running += p["draw"][g]
            totals.append(running)
        if p["budget"] in totals:
            errs.append("a running total equals the budget")
        if not totals[p["cut"] - 1] < p["budget"] < totals[p["cut"]]:
            errs.append("the planted load is not the first one above the budget")
        if p["cut"] < 2:
            errs.append("fewer than two loads stay on")
        if any(p["names"].index(g) < 2 for g in p["protected"]) or p["order"] == p["names"]:
            errs.append("the PROTECTED rule would not change the order")
        if len(set(p["draw"].values())) < 3:
            errs.append("the draws are too alike")
        return errs


TEMPLATE = PowerCut()
