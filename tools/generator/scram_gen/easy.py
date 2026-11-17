"""Shared pieces of the easy-zone puzzles: the first two zones every team plays (see docs/EASY_ZONES.md).

Each puzzle is a guided relay over the four consoles. Every console opens with a "Your job" block, the answer is a
start-up code K that sits in one console's table, and each console's data is needed to reach it. The templates
subclass :class:`Relay` (core puzzles); the two plain zone metas live in ``templates/easy_metas.py``.
"""

from __future__ import annotations

import copy
from typing import Callable, Iterable, Iterator

from . import blocks as B
from .template import ROLES, BuiltInstance, Perturbation, Step, Template, Unsolvable, Views, find_block

ROLE_NAME = {"ENGINEER": "Engineer", "OPERATOR": "Operator", "SAFETY_OFFICER": "Safety Officer", "HACKER": "Hacker"}
NAME_ROLE = {v: k for k, v in ROLE_NAME.items()}
INT = {"kind": "int"}
FORMAT_EXAMPLE = "123"
# Codes are always three digits (101..199) so that no other number on any console (readings, kW, pump numbers,
# counts, door numbers) can ever equal the answer. The format example is never a real code.
CODE_POOL = tuple(c for c in range(101, 200) if c != int(FORMAT_EXAMPLE))
MIN_CODES = 6
ORDINALS = ("1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th")

# Play position (1 = the first zone a team plays) -> (the three core templates in ramp order, the zone meta).
EASY_ZONES: dict[int, tuple[tuple[str, str, str], str]] = {
    1: (("gauge_check", "rod_order", "power_cut"), "meta_key_join"),
    2: (("pump_circle", "door_state", "alarm_count"), "meta_key_swap"),
}
# The zone budget: the sum of a zone's four par times (a first-time team of four's expected time) must stay inside
# these minutes, which are the time targets of the brief. The parameter ranges are chosen so that even the worst
# draw fits (tests/test_easy_zones.py proves it), so the budget never forces a redraw.
ZONE_PAR_MINUTES = {1: (15.0, 20.0), 2: (25.0, 30.0)}

ParamEdit = Callable[[Views, dict], None]


def job_block(role: str, text: str) -> dict:
    """The first block of every easy console. It is essential text, so it is the tab that opens by default."""
    return B.text(f"job_{role.lower()}", "Your job", text)


def draw_codes(rng, n: int) -> list[int]:
    """``n`` distinct three-digit codes in random order."""
    return [int(CODE_POOL[int(i)]) for i in rng.permutation(len(CODE_POOL))[:n]]


def rows(views: Views, role: str, local_id: str) -> list[list]:
    return find_block(views, role, local_id)["data"]["rows"]


def entries(views: Views, role: str, local_id: str) -> dict:
    return {e["key"]: e["value"] for e in find_block(views, role, local_id)["data"]["entries"]}


def rule_table(views: Views, role: str, local_id: str) -> dict[tuple[str, str], str]:
    """A table whose first column names a state and whose other columns are events: {(state, event): cell}."""
    data = find_block(views, role, local_id)["data"]
    return {(row[0], event): row[1 + i] for row in data["rows"] for i, event in enumerate(data["columns"][1:])}


def cells(blocks: Iterable[dict]) -> Iterator[str]:
    """Every value a console shows in a table or key/value block, as text."""
    for b in blocks:
        if b["kind"] == "table":
            for row in b["data"]["rows"]:
                for c in row:
                    yield str(c)
        elif b["kind"] == "keyvalue":
            for e in b["data"]["entries"]:
                yield str(e["value"])


def set_cell(role: str, local_id: str, row: int, col: int, value) -> ParamEdit:
    def mutate(v: Views, f: dict) -> None:
        rows(v, role, local_id)[row][col] = value

    return mutate


def set_entry(role: str, local_id: str, index: int, value) -> ParamEdit:
    def mutate(v: Views, f: dict) -> None:
        find_block(v, role, local_id)["data"]["entries"][index]["value"] = value

    return mutate


def drop_row(role: str, local_id: str, row: int) -> ParamEdit:
    def mutate(v: Views, f: dict) -> None:
        rows(v, role, local_id).pop(row)

    return mutate


def swap_cells(role: str, local_id: str, col: int, i: int, j: int) -> ParamEdit:
    def mutate(v: Views, f: dict) -> None:
        r = rows(v, role, local_id)
        r[i][col], r[j][col] = r[j][col], r[i][col]

    return mutate


def redraw(make: Callable[[], object], ok: Callable[[object], bool], tries: int = 400):
    """Draw from ``make`` until ``ok``. The acceptance rates of the callers are far above 30%, so running out of tries
    cannot happen in practice; the bound only keeps a bug from looping forever."""
    for _ in range(tries):
        x = make()
        if ok(x):
            return x
    raise RuntimeError("easy-zone puzzle: no valid draw found")


def number(value, what: str) -> int:
    """A table cell as a whole number; anything else means the instance cannot be solved."""
    try:
        return int(value)
    except (TypeError, ValueError):
        raise Unsolvable(f"{what} is not a number") from None


class Relay(Template):
    """A four-console relay whose answer is a start-up code K.

    Subclasses set the class attributes, then implement ``param_specs``, ``cost``, ``build``, ``solve_from_views``,
    ``textbook_answer``, ``_candidates`` and ``structure``. ``build`` must return valid instances by construction;
    ``structure`` re-proves it (the harness runs it on every instance).
    """

    roles_used = ROLES
    easy_zone = 0  # 1 or 2: the easy zone this puzzle belongs to
    slot = 0  # 1..3: its place in the zone's ramp
    handoffs = 0  # the longest chain of handoffs, for the documentation
    cost_band = (0.0, 0.0)  # the band the mean normal-variant cost must stay in (tested)
    answer_home = "ENGINEER"  # the one console whose table holds K
    JOBS: dict[str, str] = {}
    HINTS: tuple[str, str, str] = ("", "", "")
    NUDGE = ""  # the fourth string every instance carries: a true, generic nudge, never a misleading hint
    PROMPT = f"Type the start-up code K, a three-digit number (format: {FORMAT_EXAMPLE})."

    def view(self, role: str, *blocks: dict) -> list[dict]:
        return [job_block(role, self.JOBS[role]), *blocks]

    def finish(self, views: Views, code: int, planted: dict) -> BuiltInstance:
        return BuiltInstance(views, [Step("s1", self.PROMPT, INT, str(code))], self.HINTS, self.NUDGE, planted=planted)

    # ---- harness hooks

    def _candidates(self, built: BuiltInstance) -> Iterator[tuple[str, list[tuple[str, ParamEdit]]]]:
        """(role, [(param, mutate), ...]); ``perturbations`` keeps the first candidate per role that changes the answer."""
        raise NotImplementedError

    def structure(self, built: BuiltInstance) -> list[str]:
        """Violations of the instance's own structure: it must prove the answer is unique."""
        raise NotImplementedError

    def perturbations(self, built: BuiltInstance) -> list[Perturbation]:
        canonical = built.answers
        out: list[Perturbation] = []
        for role, candidates in self._candidates(built):
            for param, mutate in candidates:
                views = copy.deepcopy(built.views)
                try:
                    mutate(views, {})
                except (IndexError, KeyError):
                    continue  # the edit does not fit a damaged instance: the guard then reports the role as uncovered
                try:
                    changed = self.solve_from_views(views, {}) != canonical
                except Unsolvable:
                    changed = True
                if changed:
                    out.append(Perturbation(param, role, mutate))
                    break
        return out

    def guard_instance(self, built: BuiltInstance) -> list[str]:
        errs = self.structure(built)
        code = built.answers[0]
        homes = [r for r in ROLES for c in cells(built.views[r]) if c == code]
        if homes != [self.answer_home]:
            errs.append(f"the answer must appear once, on the {self.answer_home} console only (found on {homes})")
        table = {c for c in cells(built.views[self.answer_home]) if c.isdigit() and 101 <= int(c) <= 199}
        if len(table) < MIN_CODES:
            errs.append(f"the code table has {len(table)} codes; a single console could guess the answer (need {MIN_CODES})")
        try:
            if self.textbook_answer(built.views, {}) == built.answers:
                errs.append("ignoring the stated rule still gives the answer")
        except Unsolvable:
            pass
        covered = {p.role for p in self.perturbations(built)}
        if covered != set(ROLES):
            errs.append(f"these consoles cannot change the answer: {sorted(set(ROLES) - covered)}")
        return errs
