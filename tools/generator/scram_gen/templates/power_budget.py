"""Power Budget (Knapsack).

ENGINEER holds the subsystems and their measured draw, OPERATOR the criticality of each, HACKER a
file of criticality modifiers, SAFETY_OFFICER the load-shedding rules (the quirk): the bus budget,
subsystems that must run or are locked out, and draws rounded up to the breaker step. Step 1 is the
best total criticality, step 2 the unique selection that reaches it. The textbook answer is a plain
0/1 knapsack on the raw draws (modifiers applied) that ignores the standing orders and the rounding.
"""

from __future__ import annotations

import copy
import hashlib

from .. import blocks as B
from ..helpers import parse_csv, pick, sample, shuffled, to_csv
from ..registry import ParamSpec
from ..template import BuiltInstance, FileSpec, Perturbation, Step, Template, Unsolvable, find_block

_FILE = "diag_modifiers.csv"
_COLUMNS = ("subsystem", "delta", "source")
_DELTAS = (-9, -8, -7, -6, -5, -4, -3, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12)
_MUST, _OFF = "MUST RUN", "LOCKED OUT"
_SUBSYSTEMS = (
    "Feedwater pump A", "Feedwater pump B", "Control room HVAC", "Spent fuel pool cooling", "Containment spray",
    "Turbine lube oil", "Instrument air compressor", "Radiation monitoring", "Emergency lighting", "Reactor protection racks",
    "Chemistry sampling", "Condensate polisher", "Service water pump", "Hydrogen recombiner", "Battery charger", "Seal injection pump",
)


def _modifier_rows(files, link) -> list[list[str]]:
    if link["name"] not in files:
        raise Unsolvable(f"missing file {link['name']}")
    return [[r[c] for c in _COLUMNS] for r in parse_csv(files[link["name"]])]


def _write_modifier_rows(views, files, rows) -> None:
    link = find_block(views, "HACKER", "modfile")["data"]
    data = to_csv(_COLUMNS, rows)
    files[link["name"]] = data
    link["size"], link["sha256"] = len(data), hashlib.sha256(data).hexdigest()


def _parse(views, files):
    """Draws, effective criticalities, budget, breaker step and the standing orders, from essential blocks only."""
    draws = {r[0]: r[2] for r in find_block(views, "ENGINEER", "loads")["data"]["rows"]}
    values = {r[0]: r[1] for r in find_block(views, "OPERATOR", "criticality")["data"]["rows"]}
    if set(draws) != set(values):
        raise Unsolvable("the load survey and the criticality table list different subsystems")
    for ident, delta, _ in _modifier_rows(files, find_block(views, "HACKER", "modfile")["data"]):
        if ident in values:
            values[ident] += int(delta)
    limits = {e["key"]: e["value"] for e in find_block(views, "SAFETY_OFFICER", "limits")["data"]["entries"]}
    orders = find_block(views, "SAFETY_OFFICER", "orders")["data"]["rows"]
    must = {r[0] for r in orders if r[1] == _MUST}
    off = {r[0] for r in orders if r[1] == _OFF}
    return draws, values, limits["Bus budget (kW)"], limits["Breaker step (kW)"], must, off


def _knapsack(items, cap) -> tuple[int, set]:
    """0/1 knapsack over (id, weight, value): the best value and one best selection (lightest first)."""
    best: dict[int, tuple[int, tuple]] = {0: (0, ())}
    for ident, weight, value in items:
        nxt = dict(best)
        for w, (v, chosen) in best.items():
            nw, nv = w + weight, v + value
            if nw <= cap and (nw not in nxt or nv > nxt[nw][0]):
                nxt[nw] = (nv, chosen + (ident,))
        best = nxt
    top = max(v for v, _ in best.values())
    return top, set(best[min(w for w, (v, _) in best.items() if v == top)][1])


def _best_selections(units, values, cap, must, off) -> tuple[int | None, list[int]]:
    """The best total value and every selection bitmask that reaches it, by enumeration of all subsets."""
    n = len(units)
    weight, value = [0] * (1 << n), [0] * (1 << n)
    best, masks = None, []
    for mask in range(1 << n):
        if mask:
            low = mask & -mask
            i = low.bit_length() - 1
            weight[mask] = weight[mask ^ low] + units[i]
            value[mask] = value[mask ^ low] + values[i]
        if mask & off or mask & must != must or weight[mask] > cap:
            continue
        if best is None or value[mask] > best:
            best, masks = value[mask], [mask]
        elif value[mask] == best:
            masks.append(mask)
    return best, masks


class PowerBudget(Template):
    id = "power_budget"
    concept = "0/1 knapsack with forced and excluded items"
    titles = {"reactor": "Power Budget", "cs": "Knapsack"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_items", "subsystems", 5, 5, 8, 4, 10),
                ParamSpec("n_mods", "modifier rows", 1, 1, 4, 1, 5),
            )
        return (
            ParamSpec("n_items", "subsystems", 7, 7, 13, 7, 14),
            ParamSpec("n_mods", "modifier rows", 2, 2, 7, 1, 8),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.4 + 0.45 * params["n_items"] + 0.2 * params["n_mods"]
        return 2.5 + 0.7 * params["n_items"] + 0.3 * params["n_mods"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n = params["n_items"]
        ids = [f"S{x}" for x in sample(rng, range(10, 100), n)]
        names = sample(rng, _SUBSYSTEMS, n)
        step = pick(rng, (5, 10, 20, 25))
        draws = [d + 2 if d % step == 0 else d for d in sample(rng, range(31, 190), n)]
        crit = sample(rng, range(12, 60), n)
        mods = {i: pick(rng, _DELTAS) for i in sample(rng, range(n), params["n_mods"])}
        values = [crit[i] + mods.get(i, 0) for i in range(n)]
        units = [-(-d // step) for d in draws]
        budget = int(step * sum(units) * (0.4 + 0.2 * rng.random())) // 5 * 5
        cap = budget // step

        # The standing orders bite: lock out a subsystem the plain knapsack would power, force one it would shed.
        _, naive = _knapsack([(i, draws[i], values[i]) for i in range(n)], budget)
        outside = [i for i in range(n) if i not in naive]
        off = [pick(rng, sorted(naive))] if naive else []
        must = [pick(rng, outside)] if outside else []
        if n >= 10:
            off.append(pick(rng, [i for i in range(n) if i not in off + must]))
        if n >= 11:
            fits = [i for i in range(n) if i not in off + must and sum(units[j] for j in must) + units[i] <= cap]
            if fits:
                must.append(pick(rng, fits))
        best, masks = _best_selections(units, values, cap, sum(1 << i for i in must), sum(1 << i for i in off))
        chosen = [i for i in range(n) if masks and masks[0] >> i & 1]

        by_id = sorted(range(n), key=lambda i: ids[i])
        mod_rows = [[ids[i], f"{mods[i]:+d}", f"DIAG-{int(rng.integers(10, 99))}"] for i in shuffled(rng, sorted(mods))]
        mod_file = FileSpec(_FILE, to_csv(_COLUMNS, mod_rows), "text/csv", ["HACKER"])
        orders = sorted([(ids[i], _MUST) for i in must] + [(ids[i], _OFF) for i in off])
        views = {
            "ENGINEER": [
                B.table(
                    "loads", "Emergency bus load survey",
                    ["Id", "Subsystem", "Draw (kW)", "Feeder"],
                    [[ids[i], names[i], draws[i], f"F{int(rng.integers(1, 9))}"] for i in by_id],
                ),
                B.text(
                    "loadnote", "Load survey note",
                    "Draw is the measured steady-state draw in kW from the last survey. A subsystem is either fully powered or fully shed; "
                    "there is no partial load.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "nameplate", "Nameplate ratings (design values, not measured)",
                    ["Id", "Nameplate (kW)", "Voltage (V)"],
                    [[ids[i], draws[i] + int(rng.integers(5, 40)), int(pick(rng, (400, 690)))] for i in by_id],
                    tier="supplemental",
                ),
                B.text("surveynote", "Survey remark", "Feeder numbers refer to the emergency switchboard, not to the normal supply.", tier="supplemental"),
            ]),
            "OPERATOR": [
                B.table(
                    "criticality", "Subsystem criticality table",
                    ["Id", "Criticality", "Last shed (days ago)"],
                    [[ids[i], crit[i], int(rng.integers(3, 400))] for i in by_id],
                ),
                B.text(
                    "critnote", "Criticality table note",
                    "Criticality is the shift supervisor's score for keeping a subsystem powered: higher is better. "
                    "The total criticality of a selection is the plain sum over the powered subsystems.",
                ),
                B.panel(
                    "buspanel", "Emergency bus panel",
                    [
                        {"id": "dg", "label": "Diesel generator", "type": "indicator", "value": "RUNNING"},
                        {"id": "freq", "label": "Bus frequency", "type": "readout", "value": int(rng.integers(49, 51)), "unit": "Hz"},
                        {"id": "tie", "label": "Bus tie closed", "type": "switch", "value": False},
                    ],
                    tier="supplemental",
                ),
            ],
            "HACKER": [
                B.file_link("modfile", "Live diagnostics export", mod_file),
                B.text(
                    "modkey", "Diagnostics export format",
                    "One row per affected subsystem: subsystem is its id, delta a signed whole number, source the diagnostic channel (no meaning). "
                    "Add every delta to the Operator's criticality of that subsystem before anything is optimised. "
                    "Subsystems without a row keep their criticality.",
                ),
            ] + ([] if profile == "gentle" else [
                B.log(
                    "diaglog", "Diagnostics channel log",
                    [f"{500 + 11 * i:04d} DIAG-{int(rng.integers(10, 99))} {pick(rng, ('SELFTEST PASS', 'RESYNC', 'BUFFER FLUSH'))}" for i in range(3)],
                    tier="supplemental",
                ),
            ]),
            "SAFETY_OFFICER": [
                B.keyvalue("limits", "Emergency bus limits", [("Bus budget (kW)", budget), ("Breaker step (kW)", step)]),
                B.table(
                    "orders", "Standing orders",
                    ["Subsystem id", "Order", "Reference"],
                    [[ident, order, f"SO-{int(rng.integers(100, 999))}"] for ident, order in orders],
                ),
                B.text(
                    "loadrule", "Load shedding house rules",
                    "1. A subsystem under a MUST RUN order stays powered no matter what. "
                    "2. A subsystem under a LOCKED OUT order stays off no matter what. "
                    "3. Before adding up, round every powered subsystem's draw UP to the next multiple of the breaker step "
                    "(a draw that already is a multiple stays as it is). The rounded draws together must not exceed the bus budget. "
                    "Among all selections that obey these rules, power the one with the highest total criticality.",
                ),
            ] + ([] if profile == "gentle" else [
                B.text("general", "General precautions", "Shed loads one breaker at a time and confirm bus voltage after each operation.", tier="supplemental"),
            ]),
        }
        steps = [
            Step("s1", "Highest total criticality that can stay powered, as a whole number (format: 123).", {"kind": "int"}, str(best or 0)),
            Step(
                "s2",
                "Ids of the subsystems that stay powered, separated by commas, in any order (format: S01,S02,S03).",
                {"kind": "unordered_set"},
                ",".join(sorted(ids[i] for i in chosen)) or "none",
            ),
        ]
        hints = (
            "Four consoles, one selection problem: draws, criticalities, the diagnostics deltas and the Safety Officer's limits all feed the same choice.",
            "First fix the numbers: add the deltas to the criticalities and round each draw up to the breaker step. "
            "Then power the MUST RUN subsystems, strike the LOCKED OUT ones, and see how much budget is left.",
            "With the forced subsystems in and the locked-out ones gone, the rest is a 0/1 knapsack on the rounded draws and the remaining "
            "budget. With this few subsystems you can also simply try every combination.",
        )
        misleading = "Round each draw to the NEAREST breaker step, and treat MUST RUN as a recommendation: drop it when that raises the total."
        return BuiltInstance(views, steps, hints, misleading, files=[mod_file], planted={"n_best": len(masks)})

    def solve_from_views(self, views, files, fragments=None):
        draws, values, budget, step, must, off = _parse(views, files)
        if must & off or not must <= set(draws):
            raise Unsolvable("the standing orders contradict each other or name an unknown subsystem")
        units = {i: -(-d // step) for i, d in draws.items()}
        left = budget // step - sum(units[i] for i in must)
        if left < 0:
            raise Unsolvable("the MUST RUN subsystems alone exceed the budget")
        value, chosen = _knapsack([(i, units[i], values[i]) for i in sorted(draws) if i not in must | off], left)
        return [str(value + sum(values[i] for i in must)), ",".join(sorted(must | chosen))]

    def textbook_answer(self, views, files, fragments=None):
        draws, values, budget, _, _, _ = _parse(views, files)
        value, chosen = _knapsack([(i, draws[i], values[i]) for i in sorted(draws)], budget)
        return [str(value), ",".join(sorted(chosen))]

    def _candidates(self, built):
        """(param, mutate) candidates per role; ``perturbations`` keeps the first that changes the answer."""
        files = {f.name: f.data for f in built.files}
        n_items = len(find_block(built.views, "ENGINEER", "loads")["data"]["rows"])
        n_mods = len(_modifier_rows(files, find_block(built.views, "HACKER", "modfile")["data"]))
        n_orders = len(find_block(built.views, "SAFETY_OFFICER", "orders")["data"]["rows"])

        def overload(i):
            def mutate(v, f):
                find_block(v, "ENGINEER", "loads")["data"]["rows"][i][2] += 1000
            return mutate

        def devalue(i):
            def mutate(v, f):
                find_block(v, "OPERATOR", "criticality")["data"]["rows"][i][1] = 1
            return mutate

        def shift_delta(i, by):
            def mutate(v, f):
                rows = _modifier_rows(f, find_block(v, "HACKER", "modfile")["data"])
                rows[i][1] = f"{int(rows[i][1]) + by:+d}"
                _write_modifier_rows(v, f, rows)
            return mutate

        def flip_order(i):
            def mutate(v, f):
                row = find_block(v, "SAFETY_OFFICER", "orders")["data"]["rows"][i]
                row[1] = _OFF if row[1] == _MUST else _MUST
            return mutate

        yield "ENGINEER", [("loads.draw", overload(i)) for i in range(n_items)]
        yield "OPERATOR", [("criticality.value", devalue(i)) for i in range(n_items)]
        yield "HACKER", [("modifiers.delta", shift_delta(i, by)) for by in (-7, 60) for i in range(n_mods)]
        yield "SAFETY_OFFICER", [("orders.order", flip_order(i)) for i in range(n_orders)]

    def perturbations(self, built):
        canonical = built.answers
        base = {f.name: f.data for f in built.files}
        out = []
        for role, candidates in self._candidates(built):
            for param, mutate in candidates:
                views, files = {**built.views, role: copy.deepcopy(built.views[role])}, dict(base)
                mutate(views, files)
                try:
                    changed = self.solve_from_views(views, files) != canonical
                except Unsolvable:
                    changed = True
                if changed:
                    out.append(Perturbation(param, role, mutate))
                    break
        return out

    def guard_instance(self, built):
        errs = []
        if built.planted["n_best"] != 1:
            errs.append(f"the best selection is not unique ({built.planted['n_best']} selections)")
        files = {f.name: f.data for f in built.files}
        if self.textbook_answer(built.views, files) == built.answers:
            errs.append("the house rules never matter")
        if len(self.perturbations(built)) < 4:
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = PowerBudget()
