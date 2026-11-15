"""Control Rods (Topological Sort). The exemplar template: read this before writing a new one.

ENGINEER holds the precedence drawing over core channels, HACKER the interlock log that adds and
revokes precedences, OPERATOR the rod table (which rod sits in which channel, bank, worth, state),
SAFETY_OFFICER the house tie-break rule (the quirk). The answer is the one insertion order that
respects every precedence and the tie-break. The textbook answer breaks ties by rod id instead.
"""

from __future__ import annotations

import copy
import heapq
import re

from .. import blocks as B
from ..guard import acyclic, distinct
from ..helpers import pick, sample, shuffled
from ..registry import ParamSpec
from ..template import BuiltInstance, Perturbation, Step, Template, Unsolvable, find_block

_OP = re.compile(r"^\d{4} INTERLOCK (ADD|REVOKE) (\w+)>(\w+)$")
_NOISE = ("HEARTBEAT OK", "COOLANT LOOP NOMINAL", "OPERATOR LOGIN", "DOSIMETER SYNC", "TURBINE TRIP RESET", "BADGE READER POLL")
_BANKS = ("A", "B", "C")
_NORMALIZER = {"kind": "ordered_list"}


def _parse(views):
    """Everything the puzzle needs, from essential blocks only."""
    edges = {(e["from"], e["to"]) for e in find_block(views, "ENGINEER", "drawing")["data"]["edges"]}
    for line in find_block(views, "HACKER", "interlock")["data"]["lines"]:
        m = _OP.match(line)
        if m:
            (edges.add if m.group(1) == "ADD" else edges.discard)((m.group(2), m.group(3)))
    rods = [
        {"id": r[0], "ch": r[1], "bank": r[2], "worth": r[3], "state": r[4]}
        for r in find_block(views, "OPERATOR", "rods")["data"]["rows"]
    ]
    rule = {e["key"]: e["value"] for e in find_block(views, "SAFETY_OFFICER", "tiebreak")["data"]["entries"]}
    bank_rank = {b: i for i, b in enumerate(rule["Bank priority"].split(" > "))}
    sign = -1 if rule["Within a bank"].startswith("HIGHEST") else 1
    return edges, rods, bank_rank, sign


def _kahn(edges, rods, key) -> list[str]:
    """Kahn's algorithm over the withdrawn rods; ``key`` orders the rods that are free at the same time."""
    by_ch = {r["ch"]: r for r in rods}
    todo = {r["id"]: r for r in rods if r["state"] == "WITHDRAWN"}
    indeg = {rid: 0 for rid in todo}
    after: dict[str, list[str]] = {rid: [] for rid in todo}
    for a, b in edges:
        ra, rb = by_ch[a]["id"], by_ch[b]["id"]
        if ra in todo and rb in todo:
            after[ra].append(rb)
            indeg[rb] += 1
    heap = [(key(todo[rid]), rid) for rid in todo if indeg[rid] == 0]
    heapq.heapify(heap)
    order = []
    while heap:
        _, rid = heapq.heappop(heap)
        order.append(rid)
        for nxt in after[rid]:
            indeg[nxt] -= 1
            if indeg[nxt] == 0:
                heapq.heappush(heap, (key(todo[nxt]), nxt))
    if len(order) != len(todo):
        raise Unsolvable("the precedences contain a cycle")
    return order


def _scan(edges, rods, key) -> list[str]:
    """The same order by brute force (used when planting, so the heap solver is checked against it)."""
    by_ch = {r["ch"]: r["id"] for r in rods}
    pending = {r["id"]: r for r in rods if r["state"] == "WITHDRAWN"}
    order = []
    while pending:
        free = [r for r in pending.values() if not any(by_ch[b] == r["id"] and by_ch[a] in pending for a, b in edges)]
        best = min(free, key=key)
        order.append(best["id"])
        del pending[best["id"]]
    return order


class ControlRods(Template):
    id = "control_rods"
    concept = "Topological sorting with a priority tie-break (Kahn's algorithm)"
    titles = {"reactor": "Control Rods", "cs": "Topological Sort"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_rods", "rods", 5, 5, 8, 4, 10),
                ParamSpec("n_log", "interlock log entries", 3, 3, 6, 2, 8),
            )
        return (
            ParamSpec("n_rods", "rods", 6, 6, 12, 5, 14),
            ParamSpec("n_log", "interlock log entries", 4, 4, 10, 3, 12),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.6 + 0.35 * params["n_rods"] + 0.2 * params["n_log"]
        return 3.0 + 0.6 * params["n_rods"] + 0.3 * params["n_log"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n, n_log = params["n_rods"], params["n_log"]
        channels = sample(rng, [f"{c}{d}" for c in "ABCDEFGH" for d in range(1, 9)], n)
        rod_ids = [f"R{x:02d}" for x in sample(rng, range(10, 100), n)]
        worths = [int(w) * 5 for w in sample(rng, range(24, 196), n)]
        banks = [_BANKS[i % 3] for i in range(n)]
        inserted = set(sample(rng, range(n), 1 + int(rng.integers(2))))
        rods = [
            {"id": rod_ids[i], "ch": channels[i], "bank": banks[i], "worth": worths[i], "state": "INSERTED" if i in inserted else "WITHDRAWN"}
            for i in range(n)
        ]
        bank_order = shuffled(rng, _BANKS)
        highest = bool(rng.integers(2))
        bank_rank = {b: i for i, b in enumerate(bank_order)}
        sign = -1 if highest else 1

        def key(r):
            return (bank_rank[r["bank"]], sign * r["worth"])

        # Precedences mostly run AGAINST the house priority (worst rod first, lightly shuffled), so nearly
        # every arrow and log entry forces a rod ahead of one the tie-break would prefer.
        hidden = [r["ch"] for r in sorted(rods, key=key, reverse=True)]
        for _ in range(max(1, n // 4)):
            i = int(rng.integers(n - 1))
            hidden[i], hidden[i + 1] = hidden[i + 1], hidden[i]
        n_revoke = max(1, n_log // 3)
        n_add = n_log - n_revoke
        n_base = n - 1  # sparse on purpose: several rods are free at once, so the tie-break decides
        pairs = sample(rng, [(hidden[i], hidden[j]) for i in range(n) for j in range(i + 1, n)], n_base + n_add)
        base, adds = pairs[:n_base], pairs[n_base:]
        ops = shuffled(rng, [("ADD", e) for e in adds] + [("REVOKE", e) for e in sample(rng, base, min(n_revoke, len(base)))])
        lines, t = [], 400 + int(rng.integers(100))
        for op, (a, b) in ops:
            if rng.random() < 0.4:
                t += 1 + int(rng.integers(6))
                lines.append(f"{t:04d} {pick(rng, _NOISE)}")
            t += 1 + int(rng.integers(6))
            lines.append(f"{t:04d} INTERLOCK {op} {a}>{b}")
        final = (set(base) | {e for op, e in ops if op == "ADD"}) - {e for op, e in ops if op == "REVOKE"}

        answer = _scan(final, rods, key)

        old = [f"{300 + 7 * i:04d} INTERLOCK {pick(rng, ('ADD', 'REVOKE'))} {a}>{b}" for i, (a, b) in enumerate(sample(rng, pairs, 3))]
        views = {
            "ENGINEER": [
                B.graph(
                    "drawing", "Rod channel precedence drawing (rev. C)",
                    [{"id": c, "label": f"Channel {c}"} for c in sorted(channels)],
                    [{"from": a, "to": b} for a, b in sorted(base)],
                ),
                B.text(
                    "legend", "Drawing legend",
                    "An arrow X -> Y means the rod in channel X must be fully inserted before the rod in channel Y may move. "
                    "The drawing shows the as-built interlocks only; later changes are in the interlock controller log.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "inspection", "Channel inspection history",
                    ["Channel", "Last inspected (days ago)", "Finding"],
                    [[c, int(rng.integers(3, 400)), pick(rng, ("clear", "minor scoring", "clear", "re-sleeved"))] for c in sorted(channels)],
                    tier="supplemental",
                ),
                B.text("note", "Shift note", "Guide tubes were re-surveyed last outage. Channel coordinates on the drawing are current.", tier="supplemental"),
            ]),
            "HACKER": [
                B.log("interlock", "Interlock controller log (live)", lines),
                B.text(
                    "logkey", "Log format",
                    "INTERLOCK ADD X>Y creates the precedence X before Y. INTERLOCK REVOKE X>Y deletes it, "
                    "including when it comes from the original drawing. Entries apply in time order; other lines are noise.",
                ),
            ] + ([] if profile == "gentle" else [
                B.log("archive", "Interlock controller log (archived, previous outage, already on the drawing)", old, tier="supplemental"),
                B.keyvalue("controller", "Controller status", [("Firmware", f"ILK-{int(rng.integers(100, 999))}"), ("Uptime h", int(rng.integers(20, 900)))], tier="supplemental"),
            ]),
            "OPERATOR": [
                B.table(
                    "rods", "Rod position table",
                    ["Rod", "Channel", "Bank", "Worth (pcm)", "State"],
                    [[r["id"], r["ch"], r["bank"], r["worth"], r["state"]] for r in sorted(rods, key=lambda r: r["id"])],
                ),
                B.text("rodnote", "Rod table note", "Rods marked INSERTED are already in and need no action. Only WITHDRAWN rods are inserted.", tier="essential"),
                B.panel(
                    "drive", "Rod drive panel",
                    [
                        {"id": "hyd", "label": "Drive hydraulics", "type": "indicator", "value": "READY"},
                        {"id": "speed", "label": "Insertion speed", "type": "dial", "value": int(rng.integers(20, 60)), "unit": "mm/s"},
                        {"id": "scramarm", "label": "Manual SCRAM armed", "type": "switch", "value": False},
                    ],
                    tier="supplemental",
                ),
            ],
            "SAFETY_OFFICER": [
                B.keyvalue(
                    "tiebreak", "Rod insertion house rule",
                    [("Bank priority", " > ".join(bank_order)), ("Within a bank", f"{'HIGHEST' if highest else 'LOWEST'} worth first")],
                ),
                B.text(
                    "procedure", "Rod insertion procedure",
                    "Insert one rod at a time. A rod is free when every rod that must precede it is in. "
                    "When several rods are free at once, take the bank that comes first in the bank priority; "
                    "inside that bank the worth rule decides. Rod ids never decide the order.",
                ),
            ] + ([] if profile == "gentle" else [
                B.text("general", "General precautions", "Confirm rod bottom lights after each insertion. Report any drive stall to the shift supervisor.", tier="supplemental"),
            ]),
        }
        steps = [
            Step(
                "s1",
                "Insertion order of every rod that is still withdrawn: rod ids separated by commas, first rod first (format: R12,R40,R07).",
                _NORMALIZER,
                ",".join(answer),
            )
        ]
        hints = (
            "Nobody can order the rods alone. The drawing, the interlock log and the rod table describe one precedence graph: build that first.",
            "Apply the interlock log to the drawing in time order, translate channels to rods with the rod table, ignore rods that are "
            "already inserted, then keep inserting a rod whose prerequisites are all in.",
            "This is Kahn's algorithm, but whenever more than one rod is free the Safety Officer's rule picks: bank priority first, then worth.",
        )
        misleading = "Any order that respects the arrows is accepted. When several rods are free, insert the lowest rod id first."
        return BuiltInstance(views, steps, hints, misleading, planted={"final": sorted(final), "rods": rods})

    def solve_from_views(self, views, files, fragments=None):
        edges, rods, bank_rank, sign = _parse(views)
        return [",".join(_kahn(edges, rods, lambda r: (bank_rank[r["bank"]], sign * r["worth"])))]

    def textbook_answer(self, views, files, fragments=None):
        edges, rods, _, _ = _parse(views)
        return [",".join(_kahn(edges, rods, lambda r: r["id"]))]

    def _candidates(self, built):
        """(param, role, mutate) candidates per role; ``perturbations`` keeps the first that changes the answer."""
        rows = find_block(built.views, "OPERATOR", "rods")["data"]["rows"]
        n_lines = len(find_block(built.views, "HACKER", "interlock")["data"]["lines"])
        n_edges = len(find_block(built.views, "ENGINEER", "drawing")["data"]["edges"])

        def drop_edge(i):
            return lambda v, f: find_block(v, "ENGINEER", "drawing")["data"]["edges"].pop(i)

        def drop_line(i):
            return lambda v, f: find_block(v, "HACKER", "interlock")["data"]["lines"].pop(i)

        def swap_worth(i, j):
            def mutate(v, f):
                r = find_block(v, "OPERATOR", "rods")["data"]["rows"]
                r[i][3], r[j][3] = r[j][3], r[i][3]
            return mutate

        def swap_channel(i, j):
            def mutate(v, f):
                r = find_block(v, "OPERATOR", "rods")["data"]["rows"]
                r[i][1], r[j][1] = r[j][1], r[i][1]
            return mutate

        def flip_rule(v, f):
            e = find_block(v, "SAFETY_OFFICER", "tiebreak")["data"]["entries"][1]
            e["value"] = ("LOWEST" if e["value"].startswith("HIGHEST") else "HIGHEST") + " worth first"

        def reverse_banks(v, f):
            e = find_block(v, "SAFETY_OFFICER", "tiebreak")["data"]["entries"][0]
            e["value"] = " > ".join(reversed(e["value"].split(" > ")))

        yield "ENGINEER", [("drawing.edge", drop_edge(i)) for i in range(n_edges)]
        yield "HACKER", [("interlock.entry", drop_line(i)) for i in range(n_lines)]
        pairs = [(i, j) for i in range(len(rows)) for j in range(i + 1, len(rows))]
        yield "OPERATOR", [("rods.worth", swap_worth(i, j)) for i, j in pairs] + [("rods.channel", swap_channel(i, j)) for i, j in pairs]
        yield "SAFETY_OFFICER", [("tiebreak.worth_rule", flip_rule), ("tiebreak.bank_priority", reverse_banks)]

    def perturbations(self, built):
        canonical = built.answers
        out = []
        for role, candidates in self._candidates(built):
            for param, mutate in candidates:
                views = copy.deepcopy(built.views)
                mutate(views, {})
                try:
                    changed = self.solve_from_views(views, {}) != canonical
                except Unsolvable:
                    changed = True
                if changed:
                    out.append(Perturbation(param, role, mutate))
                    break
        return out

    def guard_instance(self, built):
        rods, final = built.planted["rods"], [tuple(e) for e in built.planted["final"]]
        errs = acyclic([r["ch"] for r in rods], final) + distinct([r["worth"] for r in rods], "rod worths")
        if sum(r["state"] == "WITHDRAWN" for r in rods) < 4:
            errs.append("fewer than 4 withdrawn rods")
        if self.textbook_answer(built.views, {}) == built.answers:
            errs.append("the tie-break never matters")
        if len(self.perturbations(built)) < 4:
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = ControlRods()
