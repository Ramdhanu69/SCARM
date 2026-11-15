"""Door Lock (Finite Automata).

SAFETY_OFFICER holds the lock controller's transition table and the keypad order (the quirk: codes are
ranked in keypad order, not ASCII order). ENGINEER holds the door layout (entry state, unlocked states),
OPERATOR the keypad constraints (dead keys, the worn key that must be pressed), HACKER the first key
presses of the code. The answer is the shortest accepted code, ties broken key by key in keypad order.
The textbook answer breaks ties in ASCII order instead.

Planting: the entry state leads through the tapped keys onto a chain c0..cm of controller states. Only
the chain's forward keys ever gain depth, the worn key is never a forward key, and it loops on c0 (and
on other chain states). So every shortest code is the chain plus exactly one worn-key loop, and one
chain step offers two keys whose keypad order is the reverse of their ASCII order: the quirk always bites.
"""

from __future__ import annotations

import copy
import re
from collections import deque

from .. import blocks as B
from ..helpers import pick, sample, shuffled
from ..registry import ParamSpec
from ..template import BuiltInstance, Perturbation, Step, Template, Unsolvable, find_block

_ALPHABET = "23456789CFHJKLMNPRTVWX"  # no vowels: a code never spells a word that some shown text contains
_TAP = re.compile(r"^\d{4} TAP KEY (\S)$")
_NOISE = ("BADGE READER POLL", "DOOR SENSOR CLOSED", "KEYPAD BACKLIGHT ON", "HEARTBEAT OK", "BOLT MOTOR IDLE", "TAMPER LOOP OK")
_NORMALIZER = {"kind": "string"}


def _parse(views):
    """Everything the puzzle needs, from essential blocks only."""
    table = find_block(views, "SAFETY_OFFICER", "transitions")["data"]
    keys = [str(c) for c in table["columns"][1:]]
    delta = {str(row[0]): dict(zip(keys, (str(c) for c in row[1:]))) for row in table["rows"]}
    order = str(find_block(views, "SAFETY_OFFICER", "keyorder")["data"]["entries"][0]["value"]).split()
    keypad = {e["key"]: str(e["value"]) for e in find_block(views, "OPERATOR", "keypad")["data"]["entries"]}
    prefix = [m.group(1) for m in map(_TAP.match, find_block(views, "HACKER", "keytap")["data"]["lines"]) if m]
    layout = find_block(views, "ENGINEER", "latches")["data"]["rows"]
    starts = [str(r[0]) for r in layout if r[1] == "ENTRY"]
    accept = {str(r[0]) for r in layout if r[1] == "UNLOCKED"}
    try:
        dead, worn = set(keypad["Dead keys"].split()), keypad["Worn key"]
    except KeyError as e:
        raise Unsolvable(f"keypad entry {e} is missing") from None
    if len(starts) != 1 or not accept:
        raise Unsolvable("the door layout needs one ENTRY state and an UNLOCKED state")
    if sorted(order) != sorted(keys) or worn not in keys or worn in dead:
        raise Unsolvable("the keypad order or the worn key does not match the transition table")
    if any(nxt not in delta for row in delta.values() for nxt in row.values()) or starts[0] not in delta:
        raise Unsolvable("the transition table names an unknown state")
    return delta, keys, order, dead, worn, prefix, starts[0], accept


def _after_prefix(delta, dead, worn, prefix, start):
    state, seen = start, False
    for k in prefix:
        if k in dead or k not in delta[state]:
            raise Unsolvable("a tapped key cannot be pressed")
        state, seen = delta[state][k], seen or k == worn
    return state, seen


def _greedy_code(delta, order, dead, worn, prefix, start, accept) -> str:
    """Distances to an unlocked state over (state, worn key pressed), then a greedy walk in ``order``."""
    live = [k for k in order if k not in dead]
    nodes = [(s, seen) for s in delta for seen in (False, True)]
    step = {n: [(delta[n[0]][k], n[1] or k == worn) for k in live] for n in nodes}
    before: dict = {n: [] for n in nodes}
    for n in nodes:
        for nxt in step[n]:
            before[nxt].append(n)
    dist = {n: 0 for n in nodes if n[0] in accept and n[1]}
    queue = deque(dist)
    while queue:
        n = queue.popleft()
        for p in before[n]:
            if p not in dist:
                dist[p] = dist[n] + 1
                queue.append(p)
    node = _after_prefix(delta, dead, worn, prefix, start)
    if node not in dist:
        raise Unsolvable("no code opens the door")
    code = list(prefix)
    while dist[node] > 0:
        k, node = next((k, nxt) for k, nxt in zip(live, step[node]) if dist.get(nxt) == dist[node] - 1)
        code.append(k)
    return "".join(code)


def _first_code(delta, order, dead, worn, prefix, start, accept) -> str:
    """The same code by a forward breadth-first search that expands keys in ``order`` (used when planting)."""
    live = [k for k in order if k not in dead]
    node = _after_prefix(delta, dead, worn, prefix, start)
    best = {node: ""}
    queue = deque([node])
    while queue:
        node = queue.popleft()
        if node[0] in accept and node[1]:
            return "".join(prefix) + best[node]
        for k in live:
            nxt = (delta[node[0]][k], node[1] or k == worn)
            if nxt not in best:
                best[nxt] = best[node] + k
                queue.append(nxt)
    raise Unsolvable("no code opens the door")


class DoorLock(Template):
    id = "door_lock"
    concept = "Shortest accepted string of a finite automaton (breadth-first search with a custom symbol order)"
    titles = {"reactor": "Door Lock", "cs": "Finite Automata"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_states", "controller states", 8, 8, 11, 8, 13),
                ParamSpec("n_keys", "keypad keys", 4, 4, 7, 4, 8),
            )
        return (
            ParamSpec("n_states", "controller states", 8, 8, 13, 7, 14),
            ParamSpec("n_keys", "keypad keys", 5, 5, 10, 5, 12),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 0.2 + 0.33 * params["n_states"] + 0.22 * params["n_keys"]
        return 0.2 + 0.7 * params["n_states"] + 0.4 * params["n_keys"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n, n_keys = params["n_states"], params["n_keys"]
        m = 2 + (n - 8) * 3 // 5  # chain length; the code has m + 3 keys
        keys = sorted(sample(rng, _ALPHABET, n_keys))
        house = shuffled(rng, keys)
        pool = shuffled(rng, keys)
        n_dead = 1 if n_keys < 8 else 2
        dead, worn, free = pool[:n_dead], pool[n_dead], pool[n_dead + 1 :]
        x, y = sorted(sample(rng, free, 2), reverse=True)  # ASCII prefers y; the keypad order must prefer x
        ix, iy = house.index(x), house.index(y)
        if ix > iy:
            house[ix], house[iy] = y, x
        prefix = [pick(rng, free), pick(rng, free)]

        labels = [f"Q{v:02d}" for v in sample(rng, range(10, 100), n)]
        entry, second, chain = labels[0], labels[1], labels[2 : 3 + m]
        spare_exit, alarm, extras = labels[3 + m], labels[4 + m], labels[5 + m :]
        depth = {entry: -2, second: -1, spare_exit: m, **{c: i for i, c in enumerate(chain)}}
        for e in extras:
            depth[e] = int(rng.integers(0, m))

        def at_most(d):
            return pick(rng, [s for s in labels if s != alarm and depth[s] <= d] + [alarm])

        delta: dict[str, dict[str, str]] = {}
        for s in labels:
            delta[s] = {}
            for k in keys:
                if s == alarm:
                    delta[s][k] = alarm
                elif k in dead:
                    delta[s][k] = pick(rng, labels)
                else:
                    delta[s][k] = at_most(max(depth[s], 0))  # a live key never gains depth, except below
        delta[entry][prefix[0]] = second
        delta[second][prefix[1]] = chain[0]
        twin = int(rng.integers(m))
        for i in range(m):
            forward = [x, y] if i == twin else sample(rng, free, 1 + int(rng.integers(2)))
            for k in forward:
                delta[chain[i]][k] = chain[i + 1]
        loops = {0, *sample(rng, range(m), 1 + int(rng.integers(2)))}
        for i in sorted(loops):
            delta[chain[i]][worn] = chain[i]
        delta[chain[0]][dead[0]] = spare_exit  # the dead key would be a shortcut

        accept = {chain[m], spare_exit}
        answer = _first_code(delta, house, set(dead), worn, prefix, entry, accept)

        def position(s):
            return "ENTRY" if s == entry else "UNLOCKED" if s in accept else "ALARM" if s == alarm else "LOCKED"

        lines, t = [], 100 + int(rng.integers(300))
        for k in prefix:
            if rng.random() < 0.6:
                t += 1 + int(rng.integers(5))
                lines.append(f"{t:04d} {pick(rng, _NOISE)}")
            t += 1 + int(rng.integers(5))
            lines.append(f"{t:04d} TAP KEY {k}")
        t += 1 + int(rng.integers(5))
        lines.append(f"{t:04d} TAP POWER LOST")
        old = [f"{20 + 9 * i:04d} TAP KEY {pick(rng, keys)}" for i in range(4)]
        order_rows = sorted(labels)
        views = {
            "ENGINEER": [
                B.table("latches", "Door latch survey", ["Controller state", "Bolt position"], [[s, position(s)] for s in order_rows]),
                B.text(
                    "layoutkey", "Latch survey legend",
                    "ENTRY is the controller state when the keypad wakes up, before any key is pressed. The door opens only if the "
                    "controller is in an UNLOCKED state right after the last key of the code. LOCKED states keep the bolts shut; "
                    "in the ALARM state the keypad is frozen.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "hinges", "Door hardware inspection",
                    ["Part", "Last serviced (days ago)", "Finding"],
                    [[p, int(rng.integers(5, 500)), pick(rng, ("ok", "ok", "lubricated", "seal replaced"))] for p in ("Upper hinge", "Lower hinge", "Bolt motor", "Door seal")],
                    tier="supplemental",
                ),
                B.text("doornote", "Fitter's note", "State names are stamped on the controller board and match the lock manual exactly.", tier="supplemental"),
            ]),
            "OPERATOR": [
                B.keyvalue("keypad", "Keypad condition report", [("Dead keys", " ".join(sorted(dead))), ("Worn key", worn)]),
                B.text(
                    "keynote", "Keypad condition notes",
                    "Dead keys do not register at all: no usable code contains one. The worn key is polished by daily use: "
                    "the valid code presses it at least once.",
                ),
                B.panel(
                    "doorpanel", "Airlock door panel",
                    [
                        {"id": "bolts", "label": "Bolts", "type": "indicator", "value": "ENGAGED"},
                        {"id": "pressure", "label": "Airlock pressure", "type": "readout", "value": int(rng.integers(95, 106)), "unit": "kPa"},
                        {"id": "override", "label": "Manual override", "type": "switch", "value": False},
                    ],
                    tier="supplemental",
                ),
            ],
            "HACKER": [
                B.log("keytap", "Keypad wire tap (this door)", lines),
                B.text(
                    "tapnote", "Wire tap notes",
                    "The tap sat on the keypad cable while the valid code was entered and lost power part-way through. "
                    "Each line 'TAP KEY x' is one key press, in order: the valid code starts with exactly these keys and then continues. "
                    "All other lines are noise.",
                ),
            ] + ([] if profile == "gentle" else [
                B.log("oldtap", "Keypad wire tap (archived, storage room door)", old, tier="supplemental"),
                B.keyvalue("tapdev", "Tap device status", [("Battery mV", int(rng.integers(2900, 3300))), ("Buffer", "truncated")], tier="supplemental"),
            ]),
            "SAFETY_OFFICER": [
                B.table("transitions", "Lock controller manual: state table", ["State", *keys], [[s, *(delta[s][k] for k in keys)] for s in order_rows]),
                B.keyvalue("keyorder", "Keypad layout", [("Keypad order, first key to last key", " ".join(house))]),
                B.text(
                    "coderule", "Lock code house rule",
                    "State table: a row is the current controller state, a column is the key pressed, the cell is the next state. "
                    "The valid code is always the shortest key sequence that opens the door within every known constraint. "
                    "If several sequences are equally short, compare them key by key from the first key: the sequence whose key comes "
                    "earlier in the keypad order wins. The keypad order replaces alphabetical and numeric order entirely.",
                ),
            ] + ([] if profile == "gentle" else [
                B.text("doorsafety", "Airlock precautions", "Three wrong codes freeze the keypad for ten minutes. Never prop the inner door open.", tier="supplemental"),
            ]),
        }
        steps = [
            Step(
                "s1",
                "The valid code for this door: its keys in pressing order with no separators (format: 4EKE2).",
                _NORMALIZER,
                answer,
            )
        ]
        hints = (
            "No console holds the whole lock. The state table, the latch survey, the keypad report and the wire tap describe one search problem.",
            "Start in the entry state, replay the tapped keys, then search breadth-first over pairs (controller state, worn key pressed yet) "
            "using only keys that are not dead, until an unlocked state is reached with the worn key pressed.",
            "Several codes are equally short. Rank them key by key in the Safety Officer's keypad order, not alphabetically: expand the keys "
            "in that order during the breadth-first search and keep the first code found.",
        )
        misleading = "Any shortest code opens the door. If two are equally short, take the one that sorts first: digits before letters, then alphabetical."
        return BuiltInstance(views, steps, hints, misleading, planted={"length": m + 3})

    def solve_from_views(self, views, files, fragments=None):
        delta, _, order, dead, worn, prefix, start, accept = _parse(views)
        return [_greedy_code(delta, order, dead, worn, prefix, start, accept)]

    def textbook_answer(self, views, files, fragments=None):
        delta, keys, _, dead, worn, prefix, start, accept = _parse(views)
        return [_greedy_code(delta, sorted(keys), dead, worn, prefix, start, accept)]

    def _candidates(self, built):
        """(role, [(param, mutate)]) groups; ``perturbations`` keeps the first candidate of a group that changes the answer."""
        delta, keys, order, dead, worn, prefix, _, _ = _parse(built.views)
        layout = find_block(built.views, "ENGINEER", "latches")["data"]["rows"]
        tap_lines = [i for i, line in enumerate(find_block(built.views, "HACKER", "keytap")["data"]["lines"]) if _TAP.match(line)]
        states = sorted(delta)
        live = [k for k in keys if k not in dead]

        def swap_position(i, j):
            def mutate(v, f):
                r = find_block(v, "ENGINEER", "latches")["data"]["rows"]
                r[i][1], r[j][1] = r[j][1], r[i][1]
            return mutate

        def set_keypad(entry, value):
            def mutate(v, f):
                find_block(v, "OPERATOR", "keypad")["data"]["entries"][entry]["value"] = value
            return mutate

        def set_tap(i, k):
            def mutate(v, f):
                lines = find_block(v, "HACKER", "keytap")["data"]["lines"]
                lines[i] = lines[i][:-1] + k
            return mutate

        def swap_order(i, j):
            def mutate(v, f):
                e = find_block(v, "SAFETY_OFFICER", "keyorder")["data"]["entries"][0]
                o = e["value"].split()
                o[i], o[j] = o[j], o[i]
                e["value"] = " ".join(o)
            return mutate

        def set_cell(r, c, state):
            def mutate(v, f):
                find_block(v, "SAFETY_OFFICER", "transitions")["data"]["rows"][r][c] = state
            return mutate

        special = [i for i, r in enumerate(layout) if r[1] in ("ENTRY", "UNLOCKED")]
        yield "ENGINEER", [
            ("latches.position", swap_position(i, j)) for i in special for j in range(len(layout)) if layout[i][1] != layout[j][1]
        ]
        yield "OPERATOR", [("keypad.dead_keys", set_keypad(0, " ".join(sorted(dead - {k})))) for k in sorted(dead)]
        yield "OPERATOR", [("keypad.worn_key", set_keypad(1, k)) for k in live if k != worn]
        yield "HACKER", [("keytap.key", set_tap(i, k)) for i in tap_lines for k in live if k != prefix[tap_lines.index(i)]]
        pairs = [(i, j) for i in range(len(order)) for j in range(i + 1, len(order))]
        yield "SAFETY_OFFICER", [("keyorder.order", swap_order(i, j)) for i, j in pairs]
        yield "SAFETY_OFFICER", [
            ("transitions.cell", set_cell(r, c + 1, states[(r + 1) % len(states)])) for r in range(len(states)) for c in range(len(keys))
        ]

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
        # The answer is the minimum of a total order (length, then keypad order), so it is unique once it exists.
        errs = []
        try:
            if self.solve_from_views(built.views, {}) != built.answers:
                errs.append("the two searches disagree on the code")
            if self.textbook_answer(built.views, {}) == built.answers:
                errs.append("the keypad order never matters")
        except Unsolvable as e:
            return [str(e)]
        if len(built.answers[0]) != built.planted["length"]:
            errs.append("the code is not the planted chain")
        if {p.role for p in self.perturbations(built)} != set(self.roles_used):
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = DoorLock()
