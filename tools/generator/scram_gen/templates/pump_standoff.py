"""Pump Standoff (OS Deadlock).

ENGINEER holds who owned each valve lock at shift start, HACKER the lock manager log that grants,
releases and blocks since then, OPERATOR the priority of every pump controller, SAFETY_OFFICER the
victim rule (the quirk): abort the controller on a circular wait that the priority rule names, with
the lock count breaking ties, and look again after every abort. The answer is the abort order.
The textbook answer aborts the highest controller id on a circular wait instead.
"""

from __future__ import annotations

import copy
import re

from .. import blocks as B
from ..helpers import pick, sample, shuffled
from ..registry import ParamSpec
from ..template import BuiltInstance, Perturbation, Step, Template, Unsolvable, find_block

_LINE = re.compile(r"^\d{4} (\w+) (GRANT|RELEASE|WAIT) (\w+)$")
_NOISE = ("LOCKMGR HEARTBEAT", "AUDIT FLUSH", "NTP SYNC OK", "WATCHDOG PING", "SESSION KEEPALIVE")
_VALVES = ("MOV", "FCV", "SV", "CV")
_PUMPS = ("RCP", "CCW", "AFW", "SWS")
_NORMALIZER = {"kind": "ordered_list"}


def _parse(views):
    """Final lock holders, final waits, priorities and the two rule signs, from essential blocks only."""
    holder: dict[str, str] = {}
    for lock, _valve, who in find_block(views, "ENGINEER", "ownership")["data"]["rows"]:
        if who != "FREE":
            holder[lock] = who
    waiting: dict[str, str] = {}
    for line in find_block(views, "HACKER", "lockmgr")["data"]["lines"]:
        m = _LINE.match(line)
        if not m:
            continue
        who, op, lock = m.groups()
        if op == "GRANT":
            holder[lock] = who
            if waiting.get(who) == lock:
                del waiting[who]
        elif op == "RELEASE":
            if holder.get(lock) == who:
                del holder[lock]
        else:
            waiting[who] = lock
    prio = {r[0]: r[2] for r in find_block(views, "OPERATOR", "controllers")["data"]["rows"]}
    rule = {e["key"]: e["value"] for e in find_block(views, "SAFETY_OFFICER", "victimrule")["data"]["entries"]}
    p_sign = 1 if rule["Abort first"].startswith("LOWEST") else -1
    h_sign = 1 if rule["On equal priority"].startswith("FEWEST") else -1
    return holder, waiting, prio, p_sign, h_sign


def _on_circles(nxt: dict[str, str]) -> set[str]:
    """Controllers on a cycle of the wait-for graph (every controller waits for at most one other)."""
    out: set[str] = set()
    for start in nxt:
        seen, p = [], start
        while p in nxt and p not in seen:
            seen.append(p)
            p = nxt[p]
        if p in seen:
            out.update(seen[seen.index(p):])
    return out


def _aborts(holder, waiting, key) -> list[str]:
    """Abort one controller at a time until no circular wait is left; ``key(controller, locks held)`` ranks the victims."""
    holder, waiting = dict(holder), dict(waiting)
    order = []
    while True:
        stuck = _on_circles({p: holder[lock] for p, lock in waiting.items() if lock in holder and holder[lock] != p})
        if not stuck:
            break
        ranked = sorted((key(p, sum(1 for h in holder.values() if h == p)), p) for p in stuck)
        if len(ranked) > 1 and ranked[0][0] == ranked[1][0]:
            raise Unsolvable("the victim rule does not single out one controller")
        victim = ranked[0][1]
        order.append(victim)
        holder = {lock: h for lock, h in holder.items() if h != victim}
        waiting.pop(victim, None)
    if not order:
        raise Unsolvable("nothing is deadlocked")
    return order


def _interleave(rng, seqs) -> list:
    """A random merge of the sequences that keeps each one's internal order."""
    seqs = [list(s) for s in seqs if s]
    out = []
    while seqs:
        i = int(rng.integers(len(seqs)))
        out.append(seqs[i].pop(0))
        if not seqs[i]:
            seqs.pop(i)
    return out


class PumpStandoff(Template):
    id = "pump_standoff"
    concept = "Deadlock detection on a wait-for graph and victim selection"
    titles = {"reactor": "Pump Standoff", "cs": "OS Deadlock"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_procs", "pump controllers", 6, 6, 9, 6, 10),
                ParamSpec("n_extra", "extra log events", 2, 2, 5, 2, 7),
            )
        return (
            ParamSpec("n_procs", "pump controllers", 6, 6, 12, 6, 14),
            ParamSpec("n_extra", "extra log events", 3, 3, 9, 2, 12),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.4 + 0.35 * params["n_procs"] + 0.25 * params["n_extra"]
        return 3.0 + 0.65 * params["n_procs"] + 0.3 * params["n_extra"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n, n_extra = params["n_procs"], params["n_extra"]
        procs = [f"K{x}" for x in sample(rng, range(10, 100), n)]
        lock_ids = [f"L{x}" for x in sample(rng, range(10, 100), 90)]
        lowest, fewest = bool(rng.integers(2)), bool(rng.integers(2))
        # Always at least two circles: a one-entry kill list could be guessed.
        n_circles = 2 + (n >= 11)
        sizes = [2 + int(rng.integers(2)) for _ in range(n_circles)]
        while sum(sizes) > n - 2:  # leave room for the two outsiders
            sizes[sizes.index(max(sizes))] -= 1

        holder: dict[str, str] = {}  # final state
        waits: dict[str, str] = {}
        prio: dict[str, int] = {}
        group: dict[str, int] = {}

        def new_lock(owner):
            lock = lock_ids.pop()
            holder[lock] = owner
            return lock

        # Each circle: member i waits for a lock of member i+1. The victim never has the highest id of its
        # circle (so the textbook pick is wrong) and the first circle always needs the lock-count tie-break.
        victims, keep_initial, pos = [], [], 0
        victim_prios = sample(rng, range(3, 8), n_circles)
        for c, (size, pv) in enumerate(zip(sizes, victim_prios)):
            members = procs[pos : pos + size]
            pos += size
            ring = [new_lock(members[(i + 1) % size]) for i in range(size)]
            keep_initial.append(pick(rng, ring))
            victim = pick(rng, [p for p in members if p != max(members)])
            tied = pick(rng, [p for p in members if p != victim]) if c == 0 or rng.random() < 0.5 else None
            for i, p in enumerate(members):
                waits[p], group[p] = ring[i], c
                if p == victim:
                    prio[p], extra = pv, 0 if fewest else 1
                elif p == tied:
                    prio[p], extra = pv, 1 if fewest else 0
                else:
                    prio[p] = int(rng.integers(pv + 1, 10)) if lowest else int(rng.integers(1, pv))
                    extra = int(rng.random() < 0.35)
                for _ in range(extra):
                    new_lock(p)
            victims.append(victim)
        answer = sorted(victims, key=lambda p: prio[p] if lowest else -prio[p])

        # Outsiders: one waits behind a circle (and looks like the obvious victim), one runs freely, the rest
        # wait for the runner or just hold a lock. None of them is on a circle.
        tail, runner, rest = procs[pos], procs[pos + 1], procs[pos + 2 :]
        waits[tail] = pick(rng, sorted(holder))
        group[tail] = group[holder[waits[tail]]]
        prio[tail] = int(rng.integers(1, min(victim_prios))) if lowest else int(rng.integers(max(victim_prios) + 1, 10))
        if rng.random() < 0.5:
            new_lock(tail)
        runner_locks = [new_lock(runner) for _ in range(1 + int(rng.integers(2)))]
        prio[runner], group[runner] = int(rng.integers(1, 10)), n_circles
        for p in rest:
            prio[p], group[p] = int(rng.integers(1, 10)), n_circles
            if rng.random() < 0.6:
                waits[p] = pick(rng, runner_locks)
            else:
                new_lock(p)

        # How each final holding came about: on the shift-start table, granted in the log, or taken over in the log.
        initial: dict[str, str] = {}
        early, grants = [], []
        for lock, owner in list(holder.items()):
            r = 0.0 if lock in keep_initial else rng.random()
            if r < 0.5:
                initial[lock] = owner
            elif r < 0.8:
                initial[lock] = "FREE"
                grants.append((owner, "GRANT", lock))
            else:
                other = pick(rng, [p for p in procs if p != owner])
                initial[lock] = other
                early.append([(other, "RELEASE", lock)])
                grants.append((owner, "GRANT", lock))
        # A circular wait that resolved itself: the runner got the lock it was blocked on.
        resolved, loser = [], next((p for p in rest if p in waits), None)
        if loser is not None:
            lock = new_lock(runner)
            initial[lock] = loser
            resolved = [(loser, "WAIT", waits[loser]), (runner, "WAIT", lock), (loser, "RELEASE", lock), (runner, "GRANT", lock)]
        # Stale holdings: locks that end up free.
        n_stale = n_extra // 3
        for _ in range(n_stale):
            lock, who = lock_ids.pop(), pick(rng, procs)
            if rng.random() < 0.5:
                initial[lock] = "FREE"
                early.append([(who, "GRANT", lock), (who, "RELEASE", lock)])
            else:
                initial[lock] = who
                early.append([(who, "RELEASE", lock)])

        seqs = []
        for g in range(n_circles + 1):
            blocked = shuffled(rng, [(p, "WAIT", waits[p]) for p in procs if p in waits and group[p] == g and p != loser])
            if g == n_circles:
                blocked = _interleave(rng, [blocked, resolved])
            seqs.append(shuffled(rng, [e for e in grants if group[e[0]] == g]) + blocked)
        events = [f"{who} {op} {lock}" for who, op, lock in _interleave(rng, early) + _interleave(rng, seqs)]
        for _ in range(n_extra - n_stale):
            events.insert(int(rng.integers(len(events) + 1)), pick(rng, _NOISE))
        lines, t = [], 400 + int(rng.integers(100))
        for event in events:
            t += 1 + int(rng.integers(6))
            lines.append(f"{t:04d} {event}")

        locks = sorted(initial)
        valve_no = sample(rng, range(100, 999), len(locks))
        by_id = sorted(procs)
        archive = [f"{300 + 7 * i:04d} {p} {pick(rng, ('GRANT', 'RELEASE', 'WAIT'))} {pick(rng, locks)}" for i, p in enumerate(sample(rng, procs, 3))]
        views = {
            "ENGINEER": [
                B.table(
                    "ownership", "Valve lock ownership at shift start",
                    ["Lock", "Valve", "Held by"],
                    [[lock, f"{pick(rng, _VALVES)}-{valve_no[i]}", initial[lock]] for i, lock in enumerate(locks)],
                ),
                B.text(
                    "ownlegend", "Ownership table legend",
                    "Every valve has one lock and a lock has at most one holder; FREE means nobody holds it. The table is the snapshot "
                    "taken at shift start. Every grant and release since then is in the lock manager log and overrides this table.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "valvework", "Valve maintenance backlog",
                    ["Lock", "Open work orders", "Last stroke test (days ago)"],
                    [[lock, int(rng.integers(0, 4)), int(rng.integers(2, 300))] for lock in locks],
                    tier="supplemental",
                ),
                B.text("ownnote", "Shift note", "Lock numbers follow the valve tag register, not the loop a valve sits in.", tier="supplemental"),
            ]),
            "HACKER": [
                B.log("lockmgr", "Lock manager log (since shift start)", lines),
                B.text(
                    "logkey", "Lock manager log format",
                    "Each entry is: time, controller, action, lock. GRANT: the controller now holds the lock. RELEASE: the lock is free again. "
                    "WAIT: the controller is blocked on that lock and stays blocked until a later GRANT gives it that same lock. "
                    "Entries apply in time order on top of the shift-start ownership table; lines without an action are noise.",
                ),
            ] + ([] if profile == "gentle" else [
                B.log("archive", "Lock manager log (previous shift, already cleared)", archive, tier="supplemental"),
                B.keyvalue("lmstatus", "Lock manager status", [("Build", f"LMG-{int(rng.integers(100, 999))}"), ("Uptime h", int(rng.integers(20, 900)))], tier="supplemental"),
            ]),
            "OPERATOR": [
                B.table(
                    "controllers", "Pump controller table",
                    ["Controller", "Pump", "Priority", "Mode"],
                    [[p, f"{pick(rng, _PUMPS)}-{i + 1}{pick(rng, 'AB')}", prio[p], pick(rng, ("AUTO", "AUTO", "MANUAL"))] for i, p in enumerate(by_id)],
                ),
                B.text("prionote", "Controller table note", "Every pump controller has exactly one priority number from 1 to 9. Several controllers may share a number.", tier="essential"),
                B.panel(
                    "pumppanel", "Pump group panel",
                    [
                        {"id": "bus", "label": "Controller bus", "type": "indicator", "value": "DEGRADED"},
                        {"id": "flow", "label": "Group flow", "type": "readout", "value": int(rng.integers(100, 900)), "unit": "L/s"},
                        {"id": "inhibit", "label": "Auto-restart inhibit", "type": "switch", "value": True},
                    ],
                    tier="supplemental",
                ),
            ],
            "SAFETY_OFFICER": [
                B.keyvalue(
                    "victimrule", "Standoff victim house rule",
                    [
                        ("Abort first", f"{'LOWEST' if lowest else 'HIGHEST'} priority number"),
                        ("On equal priority", f"{'FEWEST' if fewest else 'MOST'} locks held"),
                    ],
                ),
                B.text(
                    "breakproc", "Standoff breaking procedure",
                    "A standoff is a circular wait: a controller waits for a lock held by a second controller, which waits for a lock held by "
                    "a third, and so on back to the first. A controller that waits behind a circle without being on it is NOT part of the standoff. "
                    "While any circular wait remains, abort exactly one controller: among ALL controllers that are on a circle right now, the "
                    "one the victim rule names (priority first; on equal priority the number of locks the controller holds at that moment). "
                    "An aborted controller releases every lock it holds and stops waiting, which breaks its circle; then look again. "
                    "Controller ids never decide.",
                ),
            ] + ([] if profile == "gentle" else [
                B.text("general", "General precautions", "Confirm pump coast-down before restarting an aborted controller. Log every abort with the shift supervisor.", tier="supplemental"),
            ]),
        }
        steps = [
            Step(
                "s1",
                "Controllers to abort, in the order the procedure aborts them: controller ids separated by commas, first abort first (format: K01,K02).",
                _NORMALIZER,
                ",".join(answer),
            )
        ]
        hints = (
            "Nobody sees the standoff alone. The shift-start table and the lock manager log together say who holds and who waits; "
            "the controller table and the house rule say who goes.",
            "Replay the log on top of the shift-start table to get the final holder of every lock and the lock each blocked controller "
            "still waits for. Draw an arrow from each blocked controller to the holder of its lock and look for closed loops.",
            "Only controllers on a closed loop are candidates. Pick one victim over all loops with the Safety Officer's rule, remove it and "
            "its locks, redraw the loops, and repeat until none is left: one abort per loop, in the order the rule picks them.",
        )
        misleading = "Every blocked controller is part of the standoff. Abort the blocked controller with the highest id first and repeat."
        return BuiltInstance(views, steps, hints, misleading, planted={"victims": answer})

    def solve_from_views(self, views, files, fragments=None):
        holder, waiting, prio, p_sign, h_sign = _parse(views)

        def key(p, held):
            if p not in prio:
                raise Unsolvable(f"controller {p} has no priority")
            return (p_sign * prio[p], h_sign * held)

        return [",".join(_aborts(holder, waiting, key))]

    def textbook_answer(self, views, files, fragments=None):
        holder, waiting, _, _, _ = _parse(views)
        return [",".join(_aborts(holder, waiting, lambda p, held: tuple(-ord(ch) for ch in p)))]

    def _candidates(self, built):
        """(param, mutate) candidates per role; ``perturbations`` keeps the first that changes the answer."""
        owned = [i for i, r in enumerate(find_block(built.views, "ENGINEER", "ownership")["data"]["rows"]) if r[2] != "FREE"]
        n_lines = len(find_block(built.views, "HACKER", "lockmgr")["data"]["lines"])
        n_ctrl = len(find_block(built.views, "OPERATOR", "controllers")["data"]["rows"])

        def free_lock(i):
            def mutate(v, f):
                find_block(v, "ENGINEER", "ownership")["data"]["rows"][i][2] = "FREE"
            return mutate

        def drop_line(i):
            return lambda v, f: find_block(v, "HACKER", "lockmgr")["data"]["lines"].pop(i)

        def swap_priority(i, j):
            def mutate(v, f):
                r = find_block(v, "OPERATOR", "controllers")["data"]["rows"]
                r[i][2], r[j][2] = r[j][2], r[i][2]
            return mutate

        def flip(index, a, b):
            def mutate(v, f):
                e = find_block(v, "SAFETY_OFFICER", "victimrule")["data"]["entries"][index]
                head, rest = e["value"].split(" ", 1)
                e["value"] = f"{b if head == a else a} {rest}"
            return mutate

        yield "ENGINEER", [("ownership.holder", free_lock(i)) for i in owned]
        yield "HACKER", [("lockmgr.entry", drop_line(i)) for i in range(n_lines)]
        yield "OPERATOR", [("controllers.priority", swap_priority(i, j)) for i in range(n_ctrl) for j in range(i + 1, n_ctrl)]
        yield "SAFETY_OFFICER", [("victimrule.priority", flip(0, "LOWEST", "HIGHEST")), ("victimrule.locks", flip(1, "FEWEST", "MOST"))]

    def perturbations(self, built):
        canonical = built.answers
        out = []
        for role, candidates in self._candidates(built):
            for param, mutate in candidates:
                views = {**built.views, role: copy.deepcopy(built.views[role])}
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
        # The solver raises whenever the rule leaves two candidates, so agreeing with the plant proves uniqueness.
        try:
            if self.solve_from_views(built.views, {}) != built.answers:
                return ["the planted victims are not what the rule selects"]
        except Unsolvable as e:
            return [f"unsolvable: {e}"]
        errs = []
        if self.textbook_answer(built.views, {}) == built.answers:
            errs.append("the victim rule never matters")
        if len(self.perturbations(built)) < 4:
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = PumpStandoff()
