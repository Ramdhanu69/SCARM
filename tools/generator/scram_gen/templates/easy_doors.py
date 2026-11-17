"""Door Log: follow one door through the events that count. Zone 2, puzzle 2, three handoffs plus a stated trap rule.

The HACKER holds the card-reader status; the stated trap rule is that every log line from an OFFLINE reader is
ignored. The OPERATOR holds the door's event log and the door number and reads out the events that count. The
SAFETY_OFFICER holds the door rules (four states, three events) and the starting state, and follows the events to the
final state. The ENGINEER holds a code for every final state and door. Chain: Hacker -> Operator -> Safety Officer ->
Engineer (the Operator also tells the Engineer the door number). The textbook answer ignores the OFFLINE note: it
follows every line of the log, and the draw makes sure that ends in another state.
"""

from __future__ import annotations

from .. import blocks as B
from ..easy import Relay, draw_codes, entries, redraw, rows, rule_table, set_cell, set_entry
from ..helpers import sample
from ..registry import ParamSpec
from ..template import BuiltInstance, Unsolvable

STATES = ("LOCKED", "ARMED", "OPEN", "ALARM")
EVENTS = ("CARD", "CODE", "TIMER")
READERS = ("A", "B", "C", "D")
DOORS = (1, 2, 3)
START_KEY = "Starting state"
DOOR_KEY = "Door number"


def _walk(rules: dict, start: str, events: list[str]) -> list[str]:
    """The states a door goes through, the starting state first."""
    state, path = start, [start]
    for e in events:
        if (state, e) not in rules:
            raise Unsolvable(f"no rule for {state} and {e}")
        state = rules[(state, e)]
        path.append(state)
    return path


class DoorState(Relay):
    id = "door_state"
    concept = "Following a rule table step by step, and ignoring a source that is marked offline"
    titles = {"reactor": "Door Log", "cs": "follow the door through its events"}
    easy_zone, slot, handoffs = 2, 2, 3
    cost_band = (4.8, 5.4)
    answer_home = "ENGINEER"
    JOBS = {
        "HACKER": "Your job: say which card reader is OFFLINE. Look at your reader status. Tell the Operator: the letter of the reader that is OFFLINE.",
        "OPERATOR": "Your job: read out the events that count. Ask the Hacker which reader is OFFLINE and skip every line of the log that comes from that reader. Tell the Safety Officer: the events that are left, from the top of the log to the bottom, one at a time. Tell the Engineer: the door number.",
        "SAFETY_OFFICER": "Your job: follow the door through its events. Start in your starting state. For every event the Operator reads out, look up the new state in your door rules. Tell the Engineer: the state the door is in after the last event.",
        "ENGINEER": "Your job: type the start-up code K. Wait until the Operator gives you the door number and the Safety Officer gives you the final state. Find that state's row and that door's column in your code table, and type the code.",
    }
    HINTS = (
        "Every console starts with a tab called Your job. The Hacker names the OFFLINE reader, the Operator reads out the events that count, the Safety Officer follows the door rules, and the Engineer looks up the code.",
        "Cross out every line of the log that comes from the OFFLINE reader. Start in the starting state. For each event, in time order, find the row of the state the door is in and the column of the event: the cell is the new state.",
        "The state after the last event that counts is the final state. The Engineer finds the row of that state and the column of the door number, and types the code in that cell.",
    )
    NUDGE = "Say the state after every event out loud, so that the others can follow along and catch a slip."

    def param_specs(self, profile="gentle"):
        return (
            ParamSpec("n_events", "events that count", 4, 4, 7, 3, 8),
            ParamSpec("n_offline", "lines from the OFFLINE reader", 1, 1, 4, 1, 5),
        )

    def cost(self, params, profile="gentle"):
        return 2.9 + 0.38 * params["n_events"] + 0.15 * params["n_offline"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n_valid, n_off = params["n_events"], params["n_offline"]

        def draw_rules():
            return {(s, e): STATES[int(rng.integers(len(STATES)))] for s in STATES for e in EVENTS}

        def rules_ok(r):
            rows_ = [{r[s, e] for e in EVENTS} for s in STATES]
            return all(len(x) >= 2 for x in rows_) and set().union(*rows_) == set(STATES)

        rules = redraw(draw_rules, rules_ok)

        def draw_walk():
            start = STATES[int(rng.integers(len(STATES)))]
            events = [EVENTS[int(rng.integers(len(EVENTS)))] for _ in range(n_valid)]
            return start, events

        def walk_ok(w):
            path = _walk(rules, *w)
            return len(set(path)) >= 3 and path[-1] != w[0]

        start, valid = redraw(draw_walk, walk_ok)
        final = _walk(rules, start, valid)[-1]
        offline = READERS[int(rng.integers(len(READERS)))]
        online = [r for r in READERS if r != offline]

        def draw_log():
            slots = set(int(x) for x in sample(rng, range(n_valid + n_off), n_off))
            it, lines = iter(valid), []
            for i in range(n_valid + n_off):
                if i in slots:
                    lines.append((offline, EVENTS[int(rng.integers(len(EVENTS)))], False))
                else:
                    lines.append((online[int(rng.integers(len(online)))], next(it), True))
            return lines

        def log_ok(lines):
            return len({r for r, _e, ok in lines if ok}) >= 2 and _walk(rules, start, [e for _r, e, _ok in lines])[-1] != final

        lines = redraw(draw_log, log_ok)
        minutes = sorted(int(x) for x in sample(rng, range(60), len(lines)))
        log = [[f"08:{m:02d}", r, e] for m, (r, e, _ok) in zip(minutes, lines)]
        door = DOORS[int(rng.integers(len(DOORS)))]
        codes = draw_codes(rng, len(STATES) * len(DOORS))
        code_of = {(s, d): codes[i * len(DOORS) + j] for i, s in enumerate(STATES) for j, d in enumerate(DOORS)}
        views = {
            "HACKER": self.view(
                "HACKER",
                B.table("status", "Card reader status", ["Reader", "Status"], [[r, "OFFLINE" if r == offline else "ONLINE"] for r in READERS]),
                B.text("statusnote", "Rule about OFFLINE readers", "A reader marked OFFLINE sends wrong events. Every line of the door log that comes from an OFFLINE reader must be ignored."),
            ),
            "OPERATOR": self.view(
                "OPERATOR",
                B.keyvalue("door", "Door", [(DOOR_KEY, door)]),
                B.table("log", "Door event log", ["Time", "Reader", "Event"], log),
                B.text("lognote", "How to read the log", "Read the log from the top to the bottom. Skip every line from the OFFLINE reader. Read out the event of every other line."),
            ),
            "SAFETY_OFFICER": self.view(
                "SAFETY_OFFICER",
                B.keyvalue("start", "Starting state", [(START_KEY, start)]),
                B.table("rules", "Door rules: new state", ["Door is", *EVENTS], [[s, *[rules[s, e] for e in EVENTS]] for s in STATES]),
                B.text("rulenote", "How to use the rules", "To find the new state: go to the row of the state the door is in now, then to the column of the event. The cell is the new state. Do this for every event, one after the other."),
            ),
            "ENGINEER": self.view(
                "ENGINEER",
                B.text("check", "Start-up check", "The reactor starts only when you enter code K. K is the code of the state the door ends in. Use the row of that state and the column of the door."),
                B.table("doorcodes", "Door codes", ["Final state", *[f"Door {d}" for d in DOORS]], [[s, *[code_of[s, d] for d in DOORS]] for s in STATES]),
            ),
        }
        planted = {"rules": rules, "start": start, "valid": valid, "final": final, "offline": offline, "log": log, "door": door}
        return self.finish(views, code_of[final, door], planted)

    @staticmethod
    def _parse(views):
        offline = {r for r, s in rows(views, "HACKER", "status") if s == "OFFLINE"}
        door = entries(views, "OPERATOR", "door")[DOOR_KEY]
        log = [(r, e) for _t, r, e in rows(views, "OPERATOR", "log")]
        start = entries(views, "SAFETY_OFFICER", "start")[START_KEY]
        rules = rule_table(views, "SAFETY_OFFICER", "rules")
        codes = {}
        for state, *cols in rows(views, "ENGINEER", "doorcodes"):
            for d, c in zip(DOORS, cols):
                codes[state, d] = c
        return offline, door, log, start, rules, codes

    def _code(self, views, textbook: bool) -> list[str]:
        offline, door, log, start, rules, codes = self._parse(views)
        events = [e for r, e in log if textbook or r not in offline]
        final = _walk(rules, start, events)[-1]
        if (final, door) not in codes:
            raise Unsolvable("no code for that state and door")
        return [str(codes[final, door])]

    def solve_from_views(self, views, files, fragments=None):
        return self._code(views, False)

    def textbook_answer(self, views, files, fragments=None):
        return self._code(views, True)

    def _candidates(self, built: BuiltInstance):
        p = built.planted
        other = lambda x, pool: next(y for y in pool if y != x)  # noqa: E731
        yield "HACKER", [("status.offline", set_cell("HACKER", "status", READERS.index(p["offline"]), 1, "ONLINE"))]
        yield "OPERATOR", [
            *[("log.event", set_cell("OPERATOR", "log", i, 2, other(line[2], EVENTS))) for i, line in enumerate(p["log"])],
            ("door.number", set_entry("OPERATOR", "door", 0, other(p["door"], DOORS))),
        ]
        yield "SAFETY_OFFICER", [
            ("start.state", set_entry("SAFETY_OFFICER", "start", 0, other(p["start"], STATES))),
            *[("rules.cell", set_cell("SAFETY_OFFICER", "rules", i, 1 + j, other(p["rules"][s, e], STATES))) for i, s in enumerate(STATES) for j, e in enumerate(EVENTS)],
        ]
        yield "ENGINEER", [("codes.cell", set_cell("ENGINEER", "doorcodes", i, 1 + j, 0)) for i in range(len(STATES)) for j in range(len(DOORS))]

    def structure(self, built: BuiltInstance) -> list[str]:
        p, errs = built.planted, []
        rules = p["rules"]
        path = _walk(rules, p["start"], p["valid"])
        if path[-1] != p["final"] or len(set(path)) < 3 or p["final"] == p["start"]:
            errs.append("the door does not go through at least three states and end somewhere new")
        if any(len({rules[s, e] for e in EVENTS}) < 2 for s in STATES) or {v for v in rules.values()} != set(STATES):
            errs.append("a state is a dead end, or a state can never be reached")
        if [e for _t, r, e in p["log"] if r != p["offline"]] != p["valid"]:
            errs.append("the log lines that count are not the planted events")
        if _walk(rules, p["start"], [e for _t, _r, e in p["log"]])[-1] == p["final"]:
            errs.append("ignoring the OFFLINE reader still gives the same final state")
        if len({r for _t, r, _e in p["log"] if r != p["offline"]}) < 2:
            errs.append("only one reader counts, so the OFFLINE note is too easy to spot")
        return errs


TEMPLATE = DoorState()
