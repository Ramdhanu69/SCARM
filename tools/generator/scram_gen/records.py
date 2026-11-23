"""The honeypot decoy and the records that connect the zones (docs/GENERATOR.md, "Honeypot and records").

Both are laid on top of a finished slot and draw only from their own streams, so every other byte of a pack is what
the generator made without them.
"""

from __future__ import annotations

import re
from dataclasses import replace

import numpy as np

from .checks import _plaintext, normalized, serialize
from .normalize import normalize_answer
from .template import BuiltInstance, Fragment, Template, Unsolvable

# Longer than any bit string answer (breaker_panel has at most 14 breakers), so the decoy never has the shape of an
# honest answer of any kind, yet it normalizes under every kind: a number, a word, a list token, a bit string.
DECOY_DIGITS = 16
# Play positions whose core puzzles unlock a record. From play position RECORDS_USED_FROM on, a puzzle with a
# whole-number step applies one record of a zone played before it; the easy zones only collect.
RECORD_ZONES = (1, 2, 3)
RECORDS_USED_FROM = 3
RECORD_NAMES = (
    "Coolant Constant", "Turbine Offset", "Rod Margin", "Pump Factor", "Valve Index", "Steam Bias",
    "Grid Constant", "Core Offset", "Relay Factor", "Shield Margin", "Flux Index", "Feed Bias",
)
# The default inclusive range of a record's value (``Config.record_values``): two digits, so a team cannot guess it
# in a few tries, yet easy to add or subtract in the head.
RECORD_VALUES = (11, 89)
OPS = ("add", "subtract")
_FORMAT = re.compile(r"\s*\(format:[^()]*\)\.?\s*$")


def make_decoy(rng: np.random.Generator, built: BuiltInstance) -> str:
    """A 16-digit string of 0 and 1 starting with 1 that no step accepts."""
    while True:
        text = "1" + "".join(str(int(b)) for b in rng.integers(2, size=DECOY_DIGITS - 1))
        if all(normalize_answer(s.normalizer, text) not in ("invalid", "", normalize_answer(s.normalizer, s.answer)) for s in built.steps):
            return text


def make_record(rng: np.random.Generator, name: str, values: tuple[int, int] = RECORD_VALUES) -> dict:
    return {"name": name, "value": int(rng.integers(values[0], values[1] + 1))}


def int_step(built: BuiltInstance) -> int | None:
    """The step a record applies to: the first whole-number step. Puzzles without one use no record."""
    return next((i for i, s in enumerate(built.steps) if s.normalizer["kind"] == "int"), None)


def apply_op(value: int, record: dict, op: str) -> int:
    return value + record["value"] if op == "add" else value - record["value"]


def with_record(built: BuiltInstance, record: dict, op: str) -> BuiltInstance:
    """The instance whose whole-number step asks for the template's answer with the record applied.

    The sentence goes before the prompt's "(format: N)" ending, which the client reads as the answer example.
    """
    i = int_step(built)
    s = built.steps[i]
    m = _FORMAT.search(s.prompt)
    head, tail = (s.prompt[: m.start()], s.prompt[m.start():]) if m else (s.prompt.rstrip("."), ".")
    if op == "add":
        line = f". Then add the {record['name']} from your team's Manual to that number and enter the sum"
    else:
        line = f". Then subtract the {record['name']} (in your team's Manual) from that number and enter the difference"
    steps = list(built.steps)
    steps[i] = replace(s, prompt=head.rstrip(".") + line + tail, answer=str(apply_op(int(s.answer), record, op)))
    return replace(built, steps=steps)


def record_errors(template: Template, raw: BuiltInstance, done: BuiltInstance, record: dict, op: str, fragments: list[Fragment] | None = None) -> list[str]:
    """The reference solver plus the record gives the new answer, the answer stays a whole number >= 0, and no shown
    string carries it. Adding or subtracting a known number is one-to-one, so the template's uniqueness proof holds."""
    i = int_step(raw)
    views, files = serialize(raw)
    try:
        solved = list(template.solve_from_views(views, files, fragments))
    except Unsolvable as e:
        return [f"record: {e}"]
    solved[i] = str(apply_op(int(solved[i]), record, op))
    errs = []
    if normalized(done, solved) != normalized(done, done.answers):
        errs.append("record: the solver with the record applied disagrees with the answer")
    if int(done.steps[i].answer) < 0:
        errs.append("record: the answer with the record applied is negative")
    if done.steps[i].answer == raw.steps[i].answer:
        errs.append("record: the record does not change the answer")
    return errs + [f"record: {e}" for e in _plaintext(template, done)]
