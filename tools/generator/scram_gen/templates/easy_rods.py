"""Rod Order: insert the rods in the right order. Zone 1, puzzle 2, three handoffs (the Control Rods relay).

The ENGINEER's start-up check asks for the code of the rod that goes in Nth place. The OPERATOR knows which rods are
OUT, the SAFETY_OFFICER holds the insertion rules (a rule counts only when both of its rods are OUT) and finds the
rod in that place, the HACKER holds every rod's code. Chain: (Engineer + Operator) -> Safety Officer -> Hacker ->
Engineer. The textbook answer ignores which rods are OUT: it orders all rods with all rules.
"""

from __future__ import annotations

from .. import blocks as B
from ..easy import ORDINALS, Relay, draw_codes, entries, number, rows, set_cell, set_entry, swap_cells, drop_row
from ..helpers import sample, shuffled
from ..registry import ParamSpec
from ..template import BuiltInstance, Unsolvable

N_IN = 3  # rods already inserted: they make the decoy rules and keep the code table at 6 rods or more


def _order(rules: list[tuple[str, str]], rods: set[str], strict: bool) -> list[str]:
    """The insertion order of ``rods`` under ``rules``. Strict: exactly one rod may be free at each step."""
    before = {r: set() for r in rods}
    for a, b in rules:
        before[b].add(a)
    order: list[str] = []
    done: set[str] = set()
    while len(order) < len(rods):
        free = sorted(r for r in rods if r not in done and before[r] <= done)
        if not free:
            raise Unsolvable("the rules go in a circle")
        if strict and len(free) > 1:
            raise Unsolvable("more than one rod could go next")
        order.append(free[0])
        done.add(free[0])
    return order


class RodOrder(Relay):
    id = "rod_order"
    concept = "Ordering items from rules, and ignoring rules that do not apply"
    titles = {"reactor": "Rod Order", "cs": "insert the rods in the right order"}
    easy_zone, slot, handoffs = 1, 2, 3
    cost_band = (3.0, 3.5)
    answer_home = "HACKER"
    JOBS = {
        "ENGINEER": "Your job: ask for the right rod and type its code. Your start-up check names a place (1st, 2nd, 3rd ...). Tell the Safety Officer: which place the check asks for. When the Hacker gives you the code of the rod in that place, type it as K.",
        "OPERATOR": "Your job: say which rods are OUT. Look at your rod positions. Tell the Safety Officer: the id of every rod that is OUT. Rods that are IN need nothing.",
        "SAFETY_OFFICER": "Your job: put the OUT rods in order. Ask the Operator which rods are OUT and the Engineer which place is wanted. Use only the rules where BOTH rods are OUT. Tell the Hacker: the id of the rod that goes in the wanted place.",
        "HACKER": "Your job: look up rod codes. Wait until the Safety Officer names a rod, then find that rod in your code table. Tell the Engineer: the code of that rod.",
    }
    HINTS = (
        "Every console starts with a tab called Your job. The Engineer asks for a place, the Operator says which rods are OUT, the Safety Officer finds the order, and the Hacker looks up the code.",
        "Cross out every insertion rule that mentions a rod that is IN. The rules that are left put the OUT rods in one single order. Count along that order to the place the Engineer asked for.",
        "Take the rod that stands in the place the Engineer asked for. The Hacker finds that rod in the code table, and the Engineer types that code.",
    )
    NUDGE = "Say the rod ids slowly: the letter R and then the two digits, so that nobody mixes them up."

    def param_specs(self, profile="gentle"):
        return (
            ParamSpec("n_out", "rods that are OUT", 3, 3, 6, 3, 7),
            ParamSpec("n_decoys", "rules that do not count", 2, 2, 5, 1, 6),
        )

    def cost(self, params, profile="gentle"):
        return 1.5 + 0.35 * params["n_out"] + 0.12 * params["n_decoys"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n_out, n_decoys = params["n_out"], params["n_decoys"]
        ids = [f"R{x}" for x in sample(rng, range(11, 100), n_out + N_IN)]
        order = sample(rng, ids, n_out)  # the OUT rods, in their true insertion order
        ins = [r for r in ids if r not in order]
        chain = [(order[i], order[i + 1]) for i in range(n_out - 1)]
        pool = [(a, b) for i, a in enumerate(sorted(ids)) for b in sorted(ids)[i + 1 :] if a in ins or b in ins]
        decoys = [(a, b) if rng.integers(2) else (b, a) for a, b in sample(rng, pool, n_decoys)]
        rules = shuffled(rng, chain + decoys)
        place = 1 + int(rng.integers(n_out))
        codes = dict(zip(sorted(ids), draw_codes(rng, len(ids))))
        views = {
            "ENGINEER": self.view(
                "ENGINEER",
                B.text("check", "Start-up check", "The reactor starts only when you enter code K. K is the code of the rod that goes into the core in the place shown below."),
                B.keyvalue("place", "Place asked for", [("Place", ORDINALS[place - 1])]),
            ),
            "OPERATOR": self.view(
                "OPERATOR",
                B.table("positions", "Rod positions", ["Rod", "Position"], [[r, "IN" if r in ins else "OUT"] for r in sorted(ids)]),
                B.text("posnote", "What the positions mean", "OUT means the rod is not inserted yet and has to go in. IN means the rod is already in."),
            ),
            "SAFETY_OFFICER": self.view(
                "SAFETY_OFFICER",
                B.table("rules", "Insertion rules", ["Rule", "This rod goes in first", "Then this rod"], [[i + 1, a, b] for i, (a, b) in enumerate(rules)]),
                B.text(
                    "rulenote", "Which rules count",
                    "A rule counts only when BOTH of its rods are OUT. Ignore every rule that mentions a rod that is IN. "
                    "The rules that count put the OUT rods in exactly one order.",
                ),
            ),
            "HACKER": self.view("HACKER", B.table("rodcodes", "Rod codes", ["Rod", "Code"], [[r, codes[r]] for r in sorted(ids)])),
        }
        planted = {"order": order, "ins": ins, "rules": rules, "place": place, "n_out": n_out}
        return self.finish(views, codes[order[place - 1]], planted)

    @staticmethod
    def _parse(views):
        state = {r: s for r, s in rows(views, "OPERATOR", "positions")}
        rules = [(a, b) for _n, a, b in rows(views, "SAFETY_OFFICER", "rules")]
        place_text = entries(views, "ENGINEER", "place")["Place"]
        if place_text not in ORDINALS:
            raise Unsolvable("no place asked for")
        codes = {r: number(c, "a code") for r, c in rows(views, "HACKER", "rodcodes")}
        return state, rules, ORDINALS.index(place_text), codes

    def _code(self, views, textbook: bool) -> list[str]:
        state, rules, place, codes = self._parse(views)
        if textbook:  # ignores which rods are OUT: every rod, every rule, ties by rod id
            rods, kept, strict = set(state), rules, False
        else:
            rods = {r for r, s in state.items() if s == "OUT"}
            kept, strict = [(a, b) for a, b in rules if a in rods and b in rods], True
        order = _order(kept, rods, strict)
        if place >= len(order) or order[place] not in codes:
            raise Unsolvable("no rod in that place")
        return [str(codes[order[place]])]

    def solve_from_views(self, views, files, fragments=None):
        return self._code(views, False)

    def textbook_answer(self, views, files, fragments=None):
        return self._code(views, True)

    def _candidates(self, built: BuiltInstance):
        p = built.planted
        n_rods = len(p["order"]) + len(p["ins"])
        out_rows = self._out_rows(p)

        def flip(i: int):
            return set_cell("OPERATOR", "positions", i, 1, "IN" if i in out_rows else "OUT")

        yield "ENGINEER", [("place.asked", set_entry("ENGINEER", "place", 0, ORDINALS[p["place"] % p["n_out"]]))]
        yield "OPERATOR", [("positions.flip", flip(i)) for i in range(n_rods)]
        yield "SAFETY_OFFICER", [("rules.drop", drop_row("SAFETY_OFFICER", "rules", i)) for i in range(len(p["rules"]))]
        yield "HACKER", [("codes.swap", swap_cells("HACKER", "rodcodes", 1, i, j)) for i in range(n_rods) for j in range(i + 1, n_rods)]

    @staticmethod
    def _out_rows(p) -> set[int]:
        """Row numbers (rods sorted by id) of the OUT rods."""
        rods = sorted([*p["order"], *p["ins"]])
        return {i for i, r in enumerate(rods) if r in p["order"]}

    def structure(self, built: BuiltInstance) -> list[str]:
        p, errs = built.planted, []
        out = set(p["order"])
        counted = [(a, b) for a, b in p["rules"] if a in out and b in out]
        if len(counted) != len(p["order"]) - 1:
            errs.append("the rules that count are not exactly a chain through the OUT rods")
        try:
            if _order(counted, out, True) != p["order"]:
                errs.append("the rules that count do not give the planted order")
        except Unsolvable as e:
            errs.append(str(e))
        if len({tuple(sorted(r)) for r in p["rules"]}) != len(p["rules"]):
            errs.append("two rules are about the same pair of rods")
        if not 1 <= p["place"] <= len(p["order"]):
            errs.append("the place asked for is outside the order")
        return errs


TEMPLATE = RodOrder()
