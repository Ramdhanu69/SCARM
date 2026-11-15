"""Coolant Network (Max Flow).

ENGINEER holds the one-way piping sheet (routing and the two terminals), OPERATOR the rated valve
capacity of every pipe, HACKER a sensor file whose measured capacities replace the rated ones, and
SAFETY_OFFICER the lockout list (the quirk): a locked-out pipe carries nothing and is never reported
as a bottleneck. Step 1 is the maximum flow, step 2 the unique minimum cut. The textbook answer
runs max flow on the corrected capacities but ignores the lockouts.
"""

from __future__ import annotations

import copy
import hashlib
from collections import deque

from .. import blocks as B
from ..helpers import parse_csv, pick, sample, shuffled, to_csv
from ..registry import ParamSpec
from ..template import BuiltInstance, FileSpec, Perturbation, Step, Template, Unsolvable, find_block

_FILE = "flow_sensors.csv"
_COLUMNS = ("pipe", "measured_lps", "sensor")
_REASONS = ("weld inspection", "valve actuator removed", "leak repair", "radiography in progress")
_MATERIALS = ("SS316L", "SA-106B", "SS304", "Inconel 690")


def _sensor_rows(files, link) -> list[list[str]]:
    if link["name"] not in files:
        raise Unsolvable(f"missing file {link['name']}")
    return [[r[c] for c in _COLUMNS] for r in parse_csv(files[link["name"]])]


def _write_sensor_rows(views, files, rows) -> None:
    link = find_block(views, "HACKER", "sensorfile")["data"]
    data = to_csv(_COLUMNS, rows)
    files[link["name"]] = data
    link["size"], link["sha256"] = len(data), hashlib.sha256(data).hexdigest()


def _parse(views, files):
    """Junctions, terminals, pipes as (id, from, to, capacity) and the locked-out pipe ids, from essential blocks only."""
    sheet = find_block(views, "ENGINEER", "topology")["data"]
    ends = {e["key"]: e["value"] for e in find_block(views, "ENGINEER", "terminals")["data"]["entries"]}
    nodes = [n["id"] for n in sheet["nodes"]]
    src, dst = ends.get("Source junction"), ends.get("Sink junction")
    if src not in nodes or dst not in nodes or src == dst:
        raise Unsolvable("the terminals are not two junctions of the piping sheet")
    caps = {r[0]: r[2] for r in find_block(views, "OPERATOR", "valves")["data"]["rows"]}
    for pipe, measured, _ in _sensor_rows(files, find_block(views, "HACKER", "sensorfile")["data"]):
        caps[pipe] = int(measured)
    locked = {r[0] for r in find_block(views, "SAFETY_OFFICER", "lockout")["data"]["rows"]}
    pipes = []
    for e in sheet["edges"]:
        if e["id"] not in caps or e["from"] not in nodes or e["to"] not in nodes:
            raise Unsolvable(f"pipe {e['id']} has no capacity or leaves the sheet")
        pipes.append((e["id"], e["from"], e["to"], caps[e["id"]]))
    return nodes, src, dst, pipes, locked


def _max_flow(nodes, src, dst, pipes) -> tuple[int, list[str]]:
    """Edmonds-Karp. Returns the flow and the open pipes leaving the junctions the source still reaches."""
    residual: dict[tuple[str, str], int] = {}
    adj: dict[str, list[str]] = {n: [] for n in nodes}
    for _, u, v, cap in pipes:
        if cap <= 0 or u == v:
            continue
        for a, b in ((u, v), (v, u)):
            if (a, b) not in residual:
                residual[(a, b)] = 0
                adj[a].append(b)
        residual[(u, v)] += cap
    total = 0
    while True:
        parent: dict[str, str | None] = {src: None}
        queue = deque([src])
        while queue:
            u = queue.popleft()
            for v in adj[u]:
                if v not in parent and residual[(u, v)] > 0:
                    parent[v] = u
                    queue.append(v)
        if dst not in parent:
            break
        path, v = [], dst
        while parent[v] is not None:
            path.append((parent[v], v))
            v = parent[v]
        push = min(residual[e] for e in path)
        for u, v in path:
            residual[(u, v)] -= push
            residual[(v, u)] += push
        total += push
    return total, sorted(pid for pid, u, v, cap in pipes if cap > 0 and u in parent and v not in parent)


def _answer(views, files, use_lockout: bool) -> list[str]:
    nodes, src, dst, pipes, locked = _parse(views, files)
    if not use_lockout:
        locked = set()
    flow, cut = _max_flow(nodes, src, dst, [(pid, u, v, 0 if pid in locked else cap) for pid, u, v, cap in pipes])
    if flow == 0:
        raise Unsolvable("no coolant can reach the sink")
    return [str(flow), ",".join(cut)]


def _all_cuts(n, pairs, caps) -> list[tuple[int, int]]:
    """(capacity, bitmask of crossing pipes) of every source-side set; junction 0 is the source, n-1 the sink."""
    out = []
    for inner in range(1 << (n - 2)):
        side = 1 | (inner << 1)
        value = cross = 0
        for k, (u, v) in enumerate(pairs):
            if side >> u & 1 and not side >> v & 1:
                value += caps[k]
                cross |= 1 << k
        out.append((value, cross))
    return out


def _min_cuts(cuts, caps, closed) -> tuple[int, set[int]]:
    """The minimum cut value with the ``closed`` pipes shut, and every distinct set of open pipes that achieves it."""
    off = sum(1 << b for b in closed)
    best, sets = -1, set()
    for value, cross in cuts:
        for b in closed:
            if cross >> b & 1:
                value -= caps[b]
        if best < 0 or value < best:
            best, sets = value, {cross & ~off}
        elif value == best:
            sets.add(cross & ~off)
    return best, sets


class CoolantNetwork(Template):
    id = "coolant_network"
    concept = "Maximum flow and minimum cut (Ford-Fulkerson with augmenting paths)"
    titles = {"reactor": "Coolant Network", "cs": "Max Flow"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_junctions", "junctions", 4, 4, 7, 4, 8),
                ParamSpec("n_extra", "extra pipes", 2, 2, 5, 1, 7),
            )
        return (
            ParamSpec("n_junctions", "junctions", 5, 5, 11, 5, 12),
            ParamSpec("n_extra", "extra pipes", 3, 3, 9, 2, 10),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.3 + 0.42 * params["n_junctions"] + 0.3 * params["n_extra"]
        return 2.6 + 0.7 * params["n_junctions"] + 0.5 * params["n_extra"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n = params["n_junctions"]
        # Junction 0 is the source and n-1 the sink of a hidden flow order; every pipe runs forward in it.
        pairs = {(int(rng.integers(0, v)), v) for v in range(1, n - 1)}
        for v in range(1, n - 1):
            if not any(a == v for a, _ in pairs):
                pairs.add((v, int(rng.integers(v + 1, n))))
        if sum(a == 0 for a, _ in pairs) < 2:
            pairs.add((0, int(rng.integers(2, n - 1))))
        if sum(b == n - 1 for _, b in pairs) < 2:
            pairs.add((int(rng.integers(1, n - 2)), n - 1))
        spare = [(a, b) for a in range(n) for b in range(a + 1, n) if (a, b) not in pairs and (a, b) != (0, n - 1)]
        pairs = shuffled(rng, sorted(pairs) + sample(rng, spare, max(0, n + params["n_extra"] - len(pairs))))
        m = len(pairs)
        junctions = [f"J{x}" for x in sample(rng, range(1, 40), n)]
        pids = [f"P{x}" for x in sample(rng, range(10, 100), m)]
        rated = sample(rng, range(4, 40), m)
        measured = {}
        for k in sample(rng, range(m), max(2, m // 4)):
            measured[k] = int(rng.integers(1, rated[k])) if rng.random() < 0.65 else rated[k] + int(rng.integers(3, 13))
        caps = [measured.get(k, rated[k]) for k in range(m)]

        # Lock out a pipe whose loss lowers the flow and leaves exactly one minimum cut (then maybe a second pipe).
        # A cut of two or more pipes is preferred, so that rated and measured capacities can both sit on it.
        cuts = _all_cuts(n, pairs, caps)
        open_flow, _ = _min_cuts(cuts, caps, [])
        order = shuffled(rng, range(m))

        def lock_one_more(locked, ceiling):
            fallback = None
            for b in order:
                if b in locked:
                    continue
                flow, sets = _min_cuts(cuts, caps, locked + [b])
                if 0 < flow < ceiling and len(sets) == 1:
                    if min(sets) & (min(sets) - 1):
                        return locked + [b]
                    fallback = fallback or locked + [b]
            return fallback

        locked = lock_one_more([], open_flow) or [order[0]]
        if m >= 13:
            locked = lock_one_more(locked, open_flow) or locked
        flow, sets = _min_cuts(cuts, caps, locked)
        on_cut = [k for k in range(m) if min(sets) >> k & 1]
        cut = sorted(pids[k] for k in on_cut)
        # Both the valve table and the sensor export must matter: put one pipe of each kind on the cut
        # without touching any effective capacity.
        if on_cut and not any(k in measured for k in on_cut):
            k = pick(rng, on_cut)
            measured[k], rated[k] = caps[k], caps[k] + int(rng.integers(3, 13))
        elif on_cut and all(k in measured for k in on_cut):
            k = pick(rng, on_cut)
            del measured[k]
            rated[k] = caps[k]

        by_id = sorted(range(m), key=lambda k: pids[k])
        sensor_rows = [[pids[k], measured[k], f"FT-{int(rng.integers(100, 999))}"] for k in shuffled(rng, sorted(measured))]
        sensor_file = FileSpec(_FILE, to_csv(_COLUMNS, sensor_rows), "text/csv", ["HACKER"])
        open_pipes = [k for k in by_id if k not in locked]
        views = {
            "ENGINEER": [
                B.graph(
                    "topology", "Primary coolant piping sheet (isometric 3 of 3)",
                    [{"id": j, "label": f"Junction {j}"} for j in sorted(junctions, key=lambda j: int(j[1:]))],
                    [{"from": junctions[pairs[k][0]], "to": junctions[pairs[k][1]], "id": pids[k], "label": pids[k]} for k in by_id],
                ),
                B.keyvalue("terminals", "Flow path terminals", [("Source junction", junctions[0]), ("Sink junction", junctions[-1])]),
                B.text(
                    "pipelegend", "Piping sheet legend",
                    "An arrow X -> Y is a one-way pipe (check valve): coolant only moves from X to Y. The pipe id is printed on the arrow. "
                    "Coolant enters at the source junction and must reach the sink junction; no junction stores coolant, so what flows in "
                    "flows out. The sheet shows routing only: capacities are on the Operator's valve table.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "pipespec", "Pipe specification (as built)",
                    ["Pipe", "DN (mm)", "Material", "Length (m)"],
                    [[pids[k], int(pick(rng, (80, 100, 150, 200, 250))), pick(rng, _MATERIALS), int(rng.integers(4, 60))] for k in by_id],
                    tier="supplemental",
                ),
                B.text("isonote", "Drafting note", "Junction numbers follow the construction sequence, not the flow direction.", tier="supplemental"),
            ]),
            "OPERATOR": [
                B.table(
                    "valves", "Valve line-up table",
                    ["Pipe", "Valve", "Rated capacity (L/s)"],
                    [[pids[k], f"MOV-{int(rng.integers(100, 999))}", rated[k]] for k in by_id],
                ),
                B.text(
                    "valvenote", "Valve table note",
                    "Rated capacity is the most a pipe can carry with its valve fully open, in litres per second. A pipe may carry any amount "
                    "from nothing up to its capacity. The table is from the last line-up and knows nothing about sensor recalibrations or lockouts.",
                ),
                B.panel(
                    "pumpdeck", "Coolant pump deck",
                    [
                        {"id": "suction", "label": "Suction pressure", "type": "readout", "value": int(rng.integers(300, 600)), "unit": "kPa"},
                        {"id": "speed", "label": "Pump speed", "type": "dial", "value": int(rng.integers(60, 100)), "unit": "%"},
                        {"id": "standby", "label": "Standby pump armed", "type": "switch", "value": True},
                    ],
                    tier="supplemental",
                ),
            ],
            "HACKER": [
                B.file_link("sensorfile", "Ultrasonic flow sensor export", sensor_file),
                B.text(
                    "sensorkey", "Sensor export format",
                    "One row per recalibrated pipe: pipe is the pipe id, measured_lps the real capacity in L/s found by the sensor, sensor the "
                    "sensor tag (no meaning). For a pipe that has a row, the measured value REPLACES the rated capacity from the valve table. "
                    "Pipes without a row keep their rated capacity.",
                ),
            ] + ([] if profile == "gentle" else [
                B.log(
                    "sensorlog", "Sensor gateway log (previous campaign, superseded by the export)",
                    [f"{300 + 9 * i:04d} FT-{int(rng.integers(100, 999))} {pids[k]} {int(rng.integers(2, 45))} L/s" for i, k in enumerate(sample(rng, range(m), 3))],
                    tier="supplemental",
                ),
                B.keyvalue("gateway", "Sensor gateway status", [("Firmware", f"UFS-{int(rng.integers(100, 999))}"), ("Polling s", int(rng.integers(2, 30)))], tier="supplemental"),
            ]),
            "SAFETY_OFFICER": [
                B.table(
                    "lockout", "Active lockout / tagout list",
                    ["Pipe", "Tag", "Reason"],
                    [[pids[k], f"LOTO-{int(rng.integers(1000, 9999))}", pick(rng, _REASONS)] for k in sorted(locked, key=lambda k: pids[k])],
                ),
                B.text(
                    "lockrule", "Lockout house rule",
                    "A pipe on the active lockout list is closed: it carries NO flow, whatever its rated or measured capacity says. "
                    "The bottleneck is the minimum cut: the set of pipes that, each running at full capacity, separate everything the source "
                    "can still feed from the rest of the network. A locked-out pipe is never reported as part of the bottleneck.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "cleared", "Tags cleared last outage (pipes back in service)",
                    ["Pipe", "Tag", "Status"],
                    [[pids[k], f"LOTO-{int(rng.integers(1000, 9999))}", "CLEARED"] for k in sample(rng, open_pipes, 2)],
                    tier="supplemental",
                ),
                B.text("precautions", "General precautions", "Verify zero energy before breaking any flange. Tags are removed only by the person who hung them.", tier="supplemental"),
            ]),
        }
        steps = [
            Step("s1", "Maximum coolant flow that can reach the sink junction from the source junction, in whole L/s (format: 57).", {"kind": "int"}, str(flow)),
            Step(
                "s2",
                "Ids of the pipes that form the bottleneck (the minimum cut) at that flow, separated by commas, in any order (format: P01,P02).",
                {"kind": "unordered_set"},
                ",".join(cut),
            ),
        ]
        hints = (
            "No console has the whole network: the piping sheet has the routing, the valve table the capacities, "
            "the sensor export corrects some of them and the lockout list closes pipes.",
            "Give every pipe one capacity: the rated value, replaced by the measured value when the sensor export lists the pipe, "
            "and zero when the pipe is locked out. Then push as much flow as possible from the source to the sink.",
            "Run a max-flow algorithm with augmenting paths on the corrected network. When no path is left, mark every junction the source "
            "can still reach: the bottleneck pipes are the open pipes leading from a marked junction to an unmarked one.",
        )
        misleading = "Sensor readings are advisory: use the rated capacities from the valve table, and count a locked-out pipe at half its capacity."
        planted = {"flow": flow, "open_flow": open_flow, "n_min_cuts": len(sets)}
        return BuiltInstance(views, steps, hints, misleading, files=[sensor_file], planted=planted)

    def solve_from_views(self, views, files, fragments=None):
        return _answer(views, files, use_lockout=True)

    def textbook_answer(self, views, files, fragments=None):
        return _answer(views, files, use_lockout=False)

    def _candidates(self, built):
        """(param, mutate) candidates per role; ``perturbations`` keeps the first that changes the answer."""
        files = {f.name: f.data for f in built.files}
        edges = find_block(built.views, "ENGINEER", "topology")["data"]["edges"]
        n_valves = len(find_block(built.views, "OPERATOR", "valves")["data"]["rows"])
        n_sensor = len(_sensor_rows(files, find_block(built.views, "HACKER", "sensorfile")["data"]))
        locked = [r[0] for r in find_block(built.views, "SAFETY_OFFICER", "lockout")["data"]["rows"]]

        def drop_pipe(i):
            return lambda v, f: find_block(v, "ENGINEER", "topology")["data"]["edges"].pop(i)

        def set_rated(i, delta):
            def mutate(v, f):
                row = find_block(v, "OPERATOR", "valves")["data"]["rows"][i]
                row[2] = row[2] + delta if delta else 1
            return mutate

        def set_measured(i, delta):
            def mutate(v, f):
                rows = _sensor_rows(f, find_block(v, "HACKER", "sensorfile")["data"])
                rows[i][1] = int(rows[i][1]) + delta if delta else 1
                _write_sensor_rows(v, f, rows)
            return mutate

        def relock(i, pipe):
            def mutate(v, f):
                find_block(v, "SAFETY_OFFICER", "lockout")["data"]["rows"][i][0] = pipe
            return mutate

        yield "ENGINEER", [("topology.pipe", drop_pipe(i)) for i in range(len(edges))]
        yield "OPERATOR", [("valves.capacity", set_rated(i, d)) for d in (0, 15) for i in range(n_valves)]
        yield "HACKER", [("sensors.measured", set_measured(i, d)) for d in (0, 15) for i in range(n_sensor)]
        others = [e["id"] for e in edges if e["id"] not in locked]
        yield "SAFETY_OFFICER", [("lockout.pipe", relock(i, p)) for i in range(len(locked)) for p in others]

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
        planted, errs = built.planted, []
        if planted["flow"] <= 0:
            errs.append("no coolant reaches the sink")
        if planted["n_min_cuts"] != 1:
            errs.append(f"the minimum cut is not unique ({planted['n_min_cuts']} cuts)")
        if planted["flow"] >= planted["open_flow"]:
            errs.append("the lockout does not lower the flow")
        if len(self.perturbations(built)) < 4:
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = CoolantNetwork()
