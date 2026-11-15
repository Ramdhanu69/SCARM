"""Breaker Panel (Boolean Logic / SAT).

OPERATOR holds the gate network and the lamps it must light, HACKER a DIMACS-like clause file over
solver variables, ENGINEER the breaker <-> sense wire <-> solver variable map and the answer bit
order, SAFETY_OFFICER the lockout tags and the house wiring rule (the quirk): wires on one harness
are active-low. Exactly one breaker line-up satisfies everything. The textbook answer ignores the
Safety Officer's sheet: every wire active-high, no lockouts, smallest model.
"""

from __future__ import annotations

import copy
import functools
import hashlib

import numpy as np

from .. import blocks as B
from ..helpers import pick, sample, shuffled
from ..registry import ParamSpec
from ..template import BuiltInstance, FileSpec, Perturbation, Step, Template, Unsolvable, find_block

_FILE = "interlock_export.cnf"
_NORMALIZER = {"kind": "bitstring"}
_GATES = {
    "AND": lambda a, b: a & b,
    "OR": lambda a, b: a | b,
    "XOR": lambda a, b: a ^ b,
    "NAND": lambda a, b: ~(a & b),
    "NOR": lambda a, b: ~(a | b),
}
_GATE_NAMES = tuple(_GATES)
_FLIP_RULE = {"MUST BE OPEN": "MUST BE CLOSED", "MUST BE CLOSED": "MUST BE OPEN", "EXACTLY ONE CLOSED": "MUST BE OPEN"}
_MAX_BREAKERS = 14


@functools.lru_cache(maxsize=None)
def _space(n: int) -> np.ndarray:
    """Every open/closed combination: row = combination, column = breaker (table row order), True = CLOSED."""
    s = ((np.arange(1 << n)[:, None] >> np.arange(n)) & 1).astype(bool)
    s.setflags(write=False)
    return s


def _clause_text(clauses) -> bytes:
    n_vars = max((abs(x) for c in clauses for x in c), default=0)
    lines = [
        "c interlock permissive export",
        "c one clause per line: solver variable numbers, a minus sign means NOT, 0 ends the clause",
        f"p cnf {n_vars} {len(clauses)}",
    ]
    lines += [" ".join(str(x) for x in c) + " 0" for c in clauses]
    return ("\n".join(lines) + "\n").encode("ascii")


def _parse_clauses(data: bytes) -> list[list[int]]:
    clauses = []
    for line in data.decode("ascii").splitlines():
        if not line.strip() or line[0] in "cp":
            continue
        lits = [int(x) for x in line.split()]
        if lits[-1] != 0 or len(lits) < 2 or 0 in lits[:-1]:
            raise Unsolvable("malformed clause line")
        clauses.append(lits[:-1])
    return clauses


def _set_file(views, files, data: bytes) -> None:
    link = find_block(views, "HACKER", "cnf")["data"]
    files[link["name"]] = data
    link["size"], link["sha256"] = len(data), hashlib.sha256(data).hexdigest()


def _parse(views, files) -> dict:
    """Everything the puzzle needs, from essential blocks and the clause file only."""
    try:
        rows = find_block(views, "ENGINEER", "wiremap")["data"]["rows"]
        sense = {e["key"]: e["value"] for e in find_block(views, "SAFETY_OFFICER", "sense")["data"]["entries"]}
        return {
            "breakers": [{"pos": r[0], "id": r[1], "wire": r[2], "harness": r[3], "var": r[4]} for r in rows],
            "gates": [tuple(r) for r in find_block(views, "OPERATOR", "gates")["data"]["rows"]],
            "lamps": [tuple(r) for r in find_block(views, "OPERATOR", "lamps")["data"]["rows"]],
            "clauses": _parse_clauses(files[find_block(views, "HACKER", "cnf")["data"]["name"]]),
            "low": sense["Active-low harness"],
            "lockouts": [(r[1], r[2].split()) for r in find_block(views, "SAFETY_OFFICER", "lockouts")["data"]["rows"]],
        }
    except (KeyError, IndexError, ValueError) as e:
        raise Unsolvable(f"unreadable instance: {e!r}") from None


def _models(p: dict, house: bool, lockouts: bool = True) -> list[str]:
    """Every line-up that satisfies the lamps and the clauses, as sorted answer bitstrings.

    ``house`` applies the Safety Officer's sheet (active-low harness, and the lockout tags unless
    ``lockouts`` is False); without it every wire is active-high and no tag applies.
    """
    b = p["breakers"]
    n = len(b)
    if not 0 < n <= _MAX_BREAKERS:
        raise Unsolvable("breaker count out of range")
    try:
        closed = _space(n)
        wire = closed ^ np.array([house and x["harness"] == p["low"] for x in b])
        sig = {x["wire"]: wire[:, i] for i, x in enumerate(b)}
        for gid, fn, in_a, in_b in p["gates"]:
            sig[gid] = _GATES[fn](sig[in_a], sig[in_b])
        ok = np.ones(1 << n, dtype=bool)
        for _, gid, state in p["lamps"]:
            ok &= sig[gid] == (state == "LIT")
        var = {x["var"]: wire[:, i] for i, x in enumerate(b)}
        for clause in p["clauses"]:
            held = np.zeros(1 << n, dtype=bool)
            for lit in clause:
                held |= var[lit] if lit > 0 else ~var[-lit]
            ok &= held
        if house and lockouts:
            index = {x["id"]: i for i, x in enumerate(b)}
            for rule, ids in p["lockouts"]:
                cols = closed[:, [index[i] for i in ids]]
                if rule == "MUST BE OPEN":
                    ok &= ~cols.any(axis=1)
                elif rule == "MUST BE CLOSED":
                    ok &= cols.all(axis=1)
                elif rule == "EXACTLY ONE CLOSED":
                    ok &= cols.sum(axis=1) == 1
                else:
                    raise Unsolvable(f"unknown lockout rule {rule!r}")
    except KeyError as e:
        raise Unsolvable(f"unknown wire, gate, variable or breaker {e}") from None
    # Bit weight of each breaker in the answer: Report position 1 is the leftmost digit.
    rank = {i: k for k, i in enumerate(sorted(range(n), key=lambda i: b[i]["pos"]))}
    weight = np.array([1 << (n - 1 - rank[i]) for i in range(n)])
    return sorted(format(int(c), f"0{n}b") for c in (closed[ok] * weight).sum(axis=1))


class BreakerPanel(Template):
    id = "breaker_panel"
    concept = "Boolean satisfiability: turning gates, clauses and side constraints into one search for the unique model"
    titles = {"reactor": "Breaker Panel", "cs": "Boolean Logic / SAT"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_breakers", "breakers", 5, 5, 8, 5, 10),
                ParamSpec("n_gates", "gates", 3, 3, 6, 2, 8),
            )
        return (
            ParamSpec("n_breakers", "breakers", 7, 7, 12, 6, _MAX_BREAKERS),
            ParamSpec("n_gates", "gates", 4, 4, 9, 3, 12),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.1 + 0.4 * params["n_breakers"] + 0.25 * params["n_gates"]
        return 1.3 + 0.7 * params["n_breakers"] + 0.4 * params["n_gates"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n, n_gates = params["n_breakers"], params["n_gates"]
        ids = sorted(f"B{x:02d}" for x in sample(rng, range(10, 100), n))
        wires = [f"W{x:02d}" for x in sample(rng, range(10, 100), n)]
        letters = sample(rng, "KMRTVY", 3)
        harness = shuffled(rng, [letters[i % 3] for i in range(n)])
        low = letters[0]
        variables = [int(v) + 1 for v in rng.permutation(n)]
        positions = [int(v) + 1 for v in rng.permutation(n)]
        while True:
            state = [bool(x) for x in rng.integers(2, size=n)]
            if 2 <= sum(state) <= n - 2:
                break
        planted = sum(1 << i for i in range(n) if state[i])

        closed = _space(n)
        wire = closed ^ np.array([h == low for h in harness])

        # Gate network: early gates read wires, later gates consume earlier outputs; the 2-3 unconsumed gates feed lamps.
        for _ in range(20):
            gates, unused = [], []
            sig = {w: wire[:, i] for i, w in enumerate(wires)}
            for j in range(n_gates):
                in_a = pick(rng, wires)
                if len(unused) >= 3 or (len(unused) >= 2 and rng.random() < 0.6):
                    in_b = unused.pop(0)
                else:
                    in_b = pick(rng, [w for w in wires if w != in_a])
                in_a, in_b = shuffled(rng, [in_a, in_b])
                fn = pick(rng, _GATE_NAMES)
                gates.append((f"G{j + 1}", fn, in_a, in_b))
                sig[f"G{j + 1}"] = _GATES[fn](sig[in_a], sig[in_b])
                unused.append(f"G{j + 1}")
            lamps = [(f"L{k + 1}", gid, "LIT" if sig[gid][planted] else "DARK") for k, gid in enumerate(unused)]
            ok = np.ones(1 << n, dtype=bool)
            for _, gid, lamp_state in lamps:
                ok &= sig[gid] == (lamp_state == "LIT")
            if int(ok.sum()) >= max(24, (1 << n) // 8):
                break

        # Clauses: each one is true for the planted line-up and removes at least one other line-up; a few stay for the tags.
        count, clauses = int(ok.sum()), []
        target = 4 + int(rng.integers(3))
        for _ in range(600):
            if count <= target:
                break
            size = 2 if not clauses or rng.random() < 0.15 else 3
            lits = [(i, bool(rng.integers(2))) for i in sample(rng, range(n), size)]
            if not any(bool(wire[planted, i]) == positive for i, positive in lits):
                lits[0] = (lits[0][0], not lits[0][1])
            held = np.zeros(1 << n, dtype=bool)
            for i, positive in lits:
                held |= wire[:, i] if positive else ~wire[:, i]
            new = ok & held
            left = int(new.sum())
            if 2 <= left < count:
                ok, count = new, left
                clauses.append(sorted((variables[i] if positive else -variables[i] for i, positive in lits), key=abs))
        clauses = shuffled(rng, clauses)

        # Lockout tags, true for the planted line-up, remove every line-up that is left.
        others = [int(m) for m in np.flatnonzero(ok) if int(m) != planted]
        is_closed = [i for i in range(n) if state[i]]
        is_open = [i for i in range(n) if not state[i]]
        best = None
        for _ in range(3):
            group = sorted([pick(rng, is_closed)] + sample(rng, is_open, 2))
            kills = [m for m in others if int(closed[m, group].sum()) != 1]
            if best is None or len(kills) > len(best[1]):
                best = (group, kills)
        lockouts = [("EXACTLY ONE CLOSED", best[0])]
        others = [m for m in others if m not in best[1]]
        while others:
            i = pick(rng, [i for i in range(n) if bool(closed[others[0], i]) != state[i]])
            lockouts.append(("MUST BE CLOSED" if state[i] else "MUST BE OPEN", [i]))
            others = [m for m in others if bool(closed[m, i]) == state[i]]
        lockouts = shuffled(rng, lockouts)
        tags = sorted(sample(rng, range(100, 1000), len(lockouts)))

        answer = "".join("1" if state[i] else "0" for i in sorted(range(n), key=lambda i: positions[i]))
        cnf = FileSpec(_FILE, _clause_text(clauses), "text/plain", ["HACKER"])

        views = {
            "ENGINEER": [
                B.table(
                    "wiremap", "Breaker sense wiring schedule",
                    ["Report position", "Breaker", "Sense wire", "Harness", "Solver variable"],
                    [[positions[i], ids[i], wires[i], harness[i], variables[i]] for i in range(n)],
                ),
                B.text(
                    "mapnote", "Wiring schedule notes",
                    "Each breaker has exactly one sense wire. Solver variable k of the interlock export is TRUE exactly when the "
                    "mapped sense wire carries logic 1. Report one digit per breaker in ascending Report position (position 1 is "
                    "the first digit): 1 = CLOSED, 0 = OPEN. The harness letter names the cable loom the wire runs in.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "cables", "Cable pull list",
                    ["Sense wire", "Length (m)", "Terminal block"],
                    [[w, int(rng.integers(8, 90)), f"TB{int(rng.integers(1, 9))}"] for w in sorted(wires)],
                    tier="supplemental",
                ),
                B.text("engnote", "Shift note", "Looms were re-tagged after the last outage; the harness letters on the schedule are current.", tier="supplemental"),
            ]),
            "OPERATOR": [
                B.table("gates", "Interlock gate schedule", ["Gate", "Function", "Input 1", "Input 2"], [list(g) for g in gates]),
                B.table("lamps", "Permissive lamp requirements", ["Lamp", "Fed by gate", "Required state"], [list(x) for x in lamps]),
                B.text(
                    "gatekey", "Gate schedule notes",
                    "Every gate reads two inputs, each a sense wire (Wxx) or the output of another gate (Gx), and drives logic 1 or 0. "
                    "AND, OR and XOR are the usual functions; NAND and NOR are AND and OR with the output inverted. A lamp is LIT when "
                    "the gate feeding it outputs 1 and DARK when it outputs 0. The restart permissive needs every lamp in its required state.",
                ),
                B.panel(
                    "bus", "Switchgear bus status",
                    [
                        {"id": "volts", "label": "Bus voltage", "type": "dial", "value": int(rng.integers(405, 425)), "unit": "V"},
                        {"id": "charger", "label": "Battery charger", "type": "indicator", "value": "FLOAT"},
                        {"id": "local", "label": "Local control enabled", "type": "switch", "value": True},
                    ],
                    tier="supplemental",
                ),
            ],
            "HACKER": [
                B.file_link("cnf", "Interlock solver export (clause file)", cnf),
                B.text(
                    "cnfkey", "Clause file format",
                    "The export lists clauses over solver variables. A number k means 'variable k is TRUE', -k means 'variable k is "
                    "FALSE'. A clause holds when at least one of its entries holds, and every clause must hold. Lines starting with c "
                    "are comments, the p line gives the variable and clause counts, and the 0 at the end of a line closes the clause.",
                ),
            ] + ([] if profile == "gentle" else [
                B.log(
                    "solverlog", "Interlock solver service log",
                    [f"{int(t):04d} {pick(rng, ('EXPORT WRITTEN', 'WATCHDOG OK', 'CONFIG RELOAD', 'CLIENT POLL'))}" for t in sorted(sample(rng, range(100, 2400), 5))],
                    tier="supplemental",
                ),
                B.keyvalue("solverinfo", "Solver service status", [("Build", f"ILS-{int(rng.integers(100, 999))}"), ("Clients", int(rng.integers(1, 6)))], tier="supplemental"),
            ]),
            "SAFETY_OFFICER": [
                B.table(
                    "lockouts", "Active lockout tags",
                    ["Tag", "Rule", "Breakers"],
                    [[f"LT{tag}", rule, " ".join(ids[i] for i in members)] for tag, (rule, members) in zip(tags, lockouts)],
                ),
                B.keyvalue("sense", "Sense wiring house rule", [("Active-low harness", low)]),
                B.text(
                    "loto", "Lockout and sense wiring procedure",
                    "The final line-up must respect every lockout tag. MUST BE OPEN and MUST BE CLOSED apply to each breaker listed on "
                    "the tag; EXACTLY ONE CLOSED means one breaker on the tag is closed and all the others on it are open. House wiring "
                    "rule: a sense wire on the active-low harness carries logic 1 when its breaker is OPEN and logic 0 when it is CLOSED. "
                    "Wires on every other harness carry logic 1 when the breaker is CLOSED. The rule holds wherever the wire is used, "
                    "gates and solver variables alike.",
                ),
            ] + ([] if profile == "gentle" else [
                B.text("precautions", "General precautions", "Verify dead before touching. Tags are removed only by the person who hung them.", tier="supplemental"),
            ]),
        }
        steps = [
            Step(
                "s1",
                "State of every breaker in the Engineer's Report position order, position 1 first: 1 = CLOSED, 0 = OPEN, digits only (format: 0110100).",
                _NORMALIZER,
                answer,
            )
        ]
        hints = (
            "No single console describes the panel. The gate schedule, the clause file and the lockout tags all constrain the same "
            "breakers: first agree how a breaker state becomes a wire level and a solver variable.",
            "Use the Engineer's schedule to rewrite every gate, lamp and clause in terms of breaker states, add the lockout tags, "
            "then try every open/closed combination and keep the ones that satisfy everything.",
            "This is a satisfiability search with exactly one model, but a breaker on the Safety Officer's active-low harness drives "
            "its wire and its solver variable with the opposite sense: closed means logic 0.",
        )
        misleading = "A wire is at logic 1 whenever its breaker is closed. If several line-ups satisfy the clause file and the lamps, report the smallest bitstring."
        return BuiltInstance(views, steps, hints, misleading, files=[cnf], planted={"state": state})

    def solve_from_views(self, views, files, fragments=None):
        models = _models(_parse(views, files), house=True)
        if len(models) != 1:
            raise Unsolvable(f"{len(models)} line-ups satisfy the panel")
        return models

    def textbook_answer(self, views, files, fragments=None):
        models = _models(_parse(views, files), house=False)
        if not models:
            raise Unsolvable("no line-up satisfies the clause file and the lamps")
        return models[:1]

    def _candidates(self, built, files):
        """(param, mutate) candidates per role; ``perturbations`` keeps the first that changes the answer."""
        p = _parse(built.views, files)
        n = len(p["breakers"])
        pairs = [(i, j) for i in range(n) for j in range(i + 1, n)]

        def swap_cell(col, i, j):
            def mutate(v, f):
                r = find_block(v, "ENGINEER", "wiremap")["data"]["rows"]
                r[i][col], r[j][col] = r[j][col], r[i][col]
            return mutate

        def flip_lamp(i):
            def mutate(v, f):
                r = find_block(v, "OPERATOR", "lamps")["data"]["rows"][i]
                r[2] = "DARK" if r[2] == "LIT" else "LIT"
            return mutate

        def edit_clause(i, flips):
            clauses = [list(c) for c in p["clauses"]]
            clauses[i] = [-x if k in flips else x for k, x in enumerate(clauses[i])]
            data = _clause_text(clauses)
            return lambda v, f: _set_file(v, f, data)

        def set_low(letter):
            def mutate(v, f):
                find_block(v, "SAFETY_OFFICER", "sense")["data"]["entries"][0]["value"] = letter
            return mutate

        def flip_tag(i):
            def mutate(v, f):
                r = find_block(v, "SAFETY_OFFICER", "lockouts")["data"]["rows"][i]
                r[1] = _FLIP_RULE[r[1]]
            return mutate

        yield "ENGINEER", [("wiremap.variable", swap_cell(4, i, j)) for i, j in pairs[:6]] + [("wiremap.position", swap_cell(0, i, j)) for i, j in pairs]
        yield "OPERATOR", [("lamps.required_state", flip_lamp(i)) for i in range(len(p["lamps"]))]
        yield "HACKER", [
            ("cnf.clause", edit_clause(i, flips))
            for i, c in enumerate(p["clauses"])
            for flips in [set(range(len(c)))] + [{k} for k in range(len(c))]
        ]
        letters = sorted({x["harness"] for x in p["breakers"]} - {p["low"]})
        yield "SAFETY_OFFICER", [("sense.active_low", set_low(x)) for x in letters] + [("lockouts.rule", flip_tag(i)) for i in range(len(p["lockouts"]))]

    def perturbations(self, built):
        canonical = built.answers
        base = {f.name: f.data for f in built.files}
        out = []
        for role, candidates in self._candidates(built, base):
            for param, mutate in candidates:
                views, files = copy.deepcopy(built.views), dict(base)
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
        files = {f.name: f.data for f in built.files}
        p = _parse(built.views, files)
        errs = []
        if _models(p, house=True) != built.answers:
            errs.append("the planted line-up is not the unique model")
        if len(p["clauses"]) < 4:
            errs.append("fewer than 4 clauses")
        if len(_models(p, house=True, lockouts=False)) < 2:
            errs.append("the lockout tags are not needed")
        try:
            if self.textbook_answer(built.views, files) == built.answers:
                errs.append("the active-low harness never matters")
        except Unsolvable:
            pass
        if len(self.perturbations(built)) < 4:
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = BreakerPanel()
