"""The two zone metas of the easy zones (docs/EASY_ZONES.md): build the zone key from the three fragments.

Three consoles each hold one step of a plain recipe; the three inventories hold one fragment each. The one role without
a fragment always holds a step, so all four consoles matter, and the fragment holder without a step is the builder.
``meta_key_join`` (Zone 1): put the fragments in a listed order, keep the letters at listed places, count the places from
the listed end. ``meta_key_swap`` (Zone 2): the same order and places (always from the left), then swap every kept letter
through a swap table. The textbook answer ignores one stated step: the listed order for ``meta_key_join`` (the draw never
lists the order the puzzles were solved in), the swap table for ``meta_key_swap`` (it has no letter that stays put).
"""

from __future__ import annotations

import string

from .. import blocks as B
from ..easy import NAME_ROLE, ROLE_NAME, job_block, redraw
from ..helpers import sample, shuffled
from ..registry import ParamSpec
from ..template import ROLES, BuiltInstance, Step, Unsolvable
from .metas import _ORDER_CANDIDATES, Meta, _holder

ALPHABET = string.ascii_uppercase  # the swap table lists all 26 letters, so it covers whatever a fragment holds
ORDER_KEY = "Put the fragments in this order (by holder)"
KEEP_KEY = "Keep the letters at places"
END_KEY = "Count the places from the"
EXAMPLE = "QXKZTMWPAHVDRLB"
FRAGMENT_SENTENCE = "Your inventory holds one fragment of the key: read it out when your team asks for it."
RULE_JOB = {
    "order": "Tell the team: the order in which the three fragments are joined, by holder.",
    "keep": "Tell the team: which places to keep from every fragment.",
    "end": "Tell the team: which end to count the places from.",
    "swap": "Tell the team: what every kept letter becomes. Look it up in your swap table when they ask.",
}
BUILDER_JOB = "Ask your teammates for their steps, build the key and type it in."


def _job(has_fragment: bool, rule: str | None) -> str:
    parts = ["Your job: help to build the zone key."]
    if has_fragment:
        parts.append(FRAGMENT_SENTENCE)
    parts.append(RULE_JOB[rule] if rule else BUILDER_JOB)
    return " ".join(parts)


def _entry(views, local_id: str, key: str):
    for e in _holder(views, local_id)[1]["data"]["entries"]:
        if e["key"] == key:
            return e["value"]
    raise Unsolvable(f"no {key!r} entry")


def _order_blocks(order: list[str]) -> list[dict]:
    return [
        B.keyvalue("order", "Step 1: the order of the fragments", [(ORDER_KEY, ", ".join(order))]),
        B.text("ordernote", "Step 1: how", "Each fragment belongs to the console whose inventory holds it. Write the three fragments one after the other, in the order listed."),
    ]


class EasyMeta(Meta):
    """Shared by the two easy metas. Subclasses give the three steps (``steps``) and how the key is built (``_key``)."""

    easy_zone = 0
    slot = 4
    handoffs = 1
    cost_band = (0.0, 0.0)
    rules: tuple[str, str, str] = ("order", "keep", "end")
    order_must_differ = False  # the listed order is never the order the puzzles were solved in
    HINTS: tuple[str, str, str] = ("", "", "")
    NUDGE = "Say your piece out loud, then let one person write the key down while the others check every letter."

    def steps(self, rng, order: list[str], places: list[int], fragments) -> tuple[dict[str, list[dict]], str]:
        """The blocks of each step by name, and the key worked out straight from what was drawn."""
        raise NotImplementedError

    def _key(self, views, fragments, textbook: bool) -> str:
        raise NotImplementedError

    def param_specs(self, profile="gentle"):
        return (ParamSpec("n_keep", "letters kept from each fragment", 2, 2, 5, 2, 6),)

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        holders = [f["role"] for f in fragments]  # the order the puzzles were solved in
        size = min(len(f["text"]) for f in fragments)
        k = min(params["n_keep"], size)
        order = redraw(lambda: shuffled(rng, holders), lambda o: o != holders or not self.order_must_differ)
        places = sorted(int(p) for p in sample(rng, range(1, size + 1), k))
        spare = [r for r in ROLES if r not in holders]
        rule_roles = shuffled(rng, spare + shuffled(rng, holders)[: 3 - len(spare)])
        parts, key = self.steps(rng, order, places, fragments)
        views = {}
        for role in ROLES:
            rule = next((name for name, r in zip(self.rules, rule_roles) if r == role), None)
            views[role] = [job_block(role, _job(role in holders, rule)), *(parts[rule] if rule else [])]
        prompt = f"Type the zone key: the letters you kept, one fragment after the other, as one word with no spaces (format: {EXAMPLE[: 3 * k]})."
        return BuiltInstance(views, [Step("s1", prompt, {"kind": "string"}, key)], self.HINTS, self.NUDGE, planted={"fragments": fragments, "places": places, "order": order})

    @staticmethod
    def _order(views, fragments) -> list[str]:
        by_role = {f["role"]: f["text"] for f in fragments}
        try:
            return [by_role[NAME_ROLE[n]] for n in _entry(views, "order", ORDER_KEY).split(", ")]
        except KeyError as e:
            raise Unsolvable(f"no fragment for {e}") from None

    @staticmethod
    def _places(views) -> list[int]:
        try:
            return [int(x) for x in str(_entry(views, "keep", KEEP_KEY)).split(", ")]
        except ValueError:
            raise Unsolvable("the places are not numbers") from None

    def solve_from_views(self, views, files, fragments=None):
        return [self._key(views, fragments, False)]

    def textbook_answer(self, views, files, fragments=None):
        return [self._key(views, fragments, True)]

    def guard_instance(self, built):
        errs = super().guard_instance(built)
        holders = {f["role"] for f in built.planted["fragments"]}
        if any(r not in holders and len(built.views[r]) < 2 for r in ROLES):
            errs.append("the console without a fragment holds no step")
        return errs

    def _place_candidates(self, built):
        size = min(len(f["text"]) for f in built.planted["fragments"])

        def bump(i):
            def mutate(v, f):
                entry = next(e for e in _holder(v, "keep")[1]["data"]["entries"] if e["key"] == KEEP_KEY)
                places = [int(x) for x in str(entry["value"]).split(", ")]
                places[i] = places[i] % size + 1
                entry["value"] = ", ".join(str(p) for p in places)

            return mutate

        return [("keep.place", bump(i)) for i in range(len(built.planted["places"]))]

    @staticmethod
    def _keep_blocks(places: list[int], note: str) -> list[dict]:
        return [
            B.keyvalue("keep", "Step 2: the letters to keep", [(KEEP_KEY, ", ".join(str(p) for p in places))]),
            B.text("keepnote", "Step 2: how", note),
        ]


class KeyJoin(EasyMeta):
    id = "meta_key_join"
    concept = "Joining pieces in a stated order and reading letters at stated places"
    titles = {"reactor": "Zone Key Join", "cs": "build the zone key from three fragments"}
    easy_zone = 1
    cost_band = (1.7, 2.1)
    rules = ("order", "keep", "end")
    order_must_differ = True
    HINTS = (
        "Three consoles each hold one step of the recipe, and three inventories each hold one fragment. Put all six pieces on the table by saying them out loud.",
        "Step 1 says which fragment comes first, second and third. Step 2 says which places to keep from every fragment. Step 3 says which end to count the places from.",
        "Take the first fragment, count the places from the stated end and write down the letters at the kept places. Do the same for the second and the third fragment, and put all the letters one after the other.",
    )

    def cost(self, params, profile="gentle"):
        return 1.3 + 0.2 * params["n_keep"]

    def steps(self, rng, order, places, fragments):
        end = ("LEFT", "RIGHT")[int(rng.integers(2))]
        by_role = {f["role"]: f["text"] for f in fragments}
        key = "".join((by_role[r][p - 1] if end == "LEFT" else by_role[r][-p]) for r in order for p in places)
        return {
            "order": _order_blocks([ROLE_NAME[r] for r in order]),
            "keep": self._keep_blocks(places, "From every fragment, keep only the letters at these places and drop all the others. Step 3 says where place 1 is."),
            "end": [
                B.keyvalue("end", "Step 3: where to count from", [(END_KEY, f"{end} end")]),
                B.text("endnote", "Step 3: how", "From the LEFT end, place 1 is the first letter on the left. From the RIGHT end, place 1 is the last letter on the right. Count the places of every fragment from the stated end."),
            ],
        }, key

    def _key(self, views, fragments, textbook: bool) -> str:
        # the textbook way joins the fragments in the order the puzzles were solved in and skips step 1
        texts = [f["text"] for f in fragments] if textbook else self._order(views, fragments)
        end = _entry(views, "end", END_KEY)
        if end not in ("LEFT end", "RIGHT end"):
            raise Unsolvable("no end to count from")
        try:
            return "".join((t[p - 1] if end == "LEFT end" else t[-p]) for t in texts for p in self._places(views))
        except IndexError:
            raise Unsolvable("a place is outside the fragment") from None

    def _candidates(self, built):
        def flip(v, f):
            e = _holder(v, "end")[1]["data"]["entries"][0]
            e["value"] = "LEFT end" if e["value"] == "RIGHT end" else "RIGHT end"

        yield "order", _ORDER_CANDIDATES
        yield "keep", self._place_candidates(built)
        yield "end", [("end.direction", flip)]


class KeySwap(EasyMeta):
    id = "meta_key_swap"
    concept = "Joining pieces, reading letters at stated places and swapping letters through a table"
    titles = {"reactor": "Zone Key Swap", "cs": "build the zone key and swap its letters"}
    easy_zone = 2
    cost_band = (2.85, 3.25)
    rules = ("order", "keep", "swap")
    HINTS = (
        "Three consoles each hold one step of the recipe, and three inventories each hold one fragment. Put all six pieces on the table by saying them out loud.",
        "Step 1 says which fragment comes first, second and third. Step 2 says which places to keep from every fragment, counted from the left. Step 3 is a swap table: it says what every kept letter becomes.",
        "Keep the letters at the stated places of each fragment, then replace every kept letter by the letter next to it in the swap table. Write the new letters one after the other, in the fragment order.",
    )

    def cost(self, params, profile="gentle"):
        return 2.3 + 0.25 * params["n_keep"]

    def steps(self, rng, order, places, fragments):
        swap = dict(zip(ALPHABET, redraw(lambda: shuffled(rng, ALPHABET), lambda s: all(a != b for a, b in zip(ALPHABET, s)))))
        by_role = {f["role"]: f["text"] for f in fragments}
        key = "".join(swap[by_role[r][p - 1]] for r in order for p in places)
        return {
            "order": _order_blocks([ROLE_NAME[r] for r in order]),
            "keep": self._keep_blocks(places, "From every fragment, keep only the letters at these places and drop all the others. Place 1 is the first letter on the left."),
            "swap": [
                B.table("swap", "Step 3: the swap table", ["Letter", "Becomes"], [[a, swap[a]] for a in ALPHABET]),
                B.text("swapnote", "Step 3: how", "Replace every kept letter by the letter beside it in this table. No letter stays the same."),
            ],
        }, key

    def _key(self, views, fragments, textbook: bool) -> str:
        texts, places = self._order(views, fragments), self._places(views)
        swap = {a: b for a, b in _holder(views, "swap")[1]["data"]["rows"]}
        try:
            kept = [t[p - 1] for t in texts for p in places]
            return "".join(kept if textbook else [swap[c] for c in kept])  # the textbook way skips the swap table
        except (IndexError, KeyError):
            raise Unsolvable("a kept letter has no swap") from None

    def _candidates(self, built):
        def change(i):
            def mutate(v, f):
                row = _holder(v, "swap")[1]["data"]["rows"][i]
                row[1] = ALPHABET[(ALPHABET.index(row[1]) + 1) % len(ALPHABET)]

            return mutate

        yield "order", _ORDER_CANDIDATES
        yield "keep", self._place_candidates(built)
        yield "swap", [("swap.letter", change(i)) for i in range(len(ALPHABET))]


TEMPLATES = [KeyJoin(), KeySwap()]
