"""The three zone metas. Each consumes the zone's three fragments (one per holder role) and three rule
parts held by three different roles. Views contain rule blocks only; fragments arrive through inventories.
"""

from __future__ import annotations

import copy
import string

from .. import blocks as B
from ..checks import shift_fragment
from ..helpers import sample, shuffled, token
from ..registry import ParamSpec
from ..template import ROLES, BuiltInstance, Perturbation, Step, Template, Unsolvable

AZ = string.ascii_uppercase
_BENCH = "Zone keys are assembled from the three fragments this zone's puzzles released. Each console holds a different part of the procedure."


def _holder(views, local_id: str) -> tuple[str, dict]:
    """Rule parts move between roles per instance, so solvers search every console."""
    for role in ROLES:
        for b in views.get(role, []):
            if b["id"] == local_id or b["id"].endswith(":" + local_id):
                return role, b
    raise Unsolvable(f"no block {local_id!r}")


def _entries(views, local_id: str) -> dict:
    return {e["key"]: e["value"] for e in _holder(views, local_id)[1]["data"]["entries"]}


def _ordered(views, fragments) -> list[str]:
    by_role = {f["role"]: f["text"] for f in fragments}
    try:
        return [by_role[r] for r in _entries(views, "order")["Fragment order (by holder)"].split(", ")]
    except KeyError as e:
        raise Unsolvable(f"no fragment held by {e}") from None


def _order_block(order: list[str]) -> dict:
    return B.keyvalue("order", "Key assembly: fragment order", [("Fragment order (by holder)", ", ".join(order))])


def _views(rng, parts: list[list[dict]], profile: str = "gentle") -> dict:
    """Three rule parts go to three random roles; every console gets the bench note."""
    roles = shuffled(rng, ROLES)
    views = {r: ([B.text(f"bench{i}", "Key assembly bench", _BENCH, tier="supplemental")] if profile != "gentle" or i == 0 else []) for i, r in enumerate(ROLES)}
    for role, blocks in zip(roles, parts):
        views[role] = blocks + views[role]
    return views


class Meta(Template):
    is_meta = True
    roles_used = ()  # the three rule holders are drawn per instance

    def _candidates(self, built):
        raise NotImplementedError

    def perturbations(self, built):
        fragments, canonical, out = built.planted["fragments"], built.answers, []
        for local_id, candidates in self._candidates(built):
            role = _holder(built.views, local_id)[0]
            for param, mutate in candidates:
                views = copy.deepcopy(built.views)
                mutate(views, {})
                try:
                    changed = self.solve_from_views(views, {}, fragments) != canonical
                except Unsolvable:
                    changed = True
                if changed:
                    out.append(Perturbation(param, role, mutate))
                    break
        return out

    def guard_instance(self, built):
        fragments, errs = built.planted["fragments"], []
        if len({f["role"] for f in fragments}) != len(fragments):
            errs.append("fragment holders are not distinct")
        if len(self.perturbations(built)) < 3:
            errs.append("a rule part cannot change the answer")
        if self.textbook_answer(built.views, {}, fragments) == built.answers:
            errs.append("the house rule never matters")
        for i, frag in enumerate(fragments):
            mutated = [dict(f) for f in fragments]
            mutated[i]["text"] = shift_fragment(frag["text"])
            if self.solve_from_views(built.views, {}, mutated) == built.answers:
                errs.append(f"fragment {i} does not change the answer")
        return errs


def _swap_order(i: int, j: int):
    def mutate(v, f):
        e = _holder(v, "order")[1]["data"]["entries"][0]
        parts = e["value"].split(", ")
        parts[i], parts[j] = parts[j], parts[i]
        e["value"] = ", ".join(parts)
    return mutate


_ORDER_CANDIDATES = [("order.swap", _swap_order(i, j)) for i, j in ((0, 1), (1, 2), (0, 2))]


class MetaTaps(Meta):
    """(a) Order the fragments, then read characters at listed positions; the house rule rotates and mirrors the count."""

    id = "meta_taps"
    concept = "String indexing: ordering, rotation and positional selection"
    titles = {"reactor": "Zone Key Assembly", "cs": "Indexing and Rotation"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (ParamSpec("n_taps", "characters read", 4, 4, 9, 3, 11),)
        return (ParamSpec("n_taps", "characters read", 6, 6, 12, 4, 14),)

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.0 + 0.22 * params["n_taps"]
        return 2.0 + 0.4 * params["n_taps"]

    @staticmethod
    def _read(views, fragments, quirk: bool) -> str:
        s = "".join(_ordered(views, fragments))
        positions = [int(r[1]) for r in _holder(views, "taps")[1]["data"]["rows"]]
        if quirk:
            rule = _entries(views, "house")
            rot = int(rule["Rotate left by"]) % len(s)
            s = s[rot:] + s[:rot]
            if rule["Count positions from"] == "RIGHT":
                s = s[::-1]
        try:
            return "".join(s[p - 1] for p in positions)
        except IndexError:
            raise Unsolvable("position outside the assembled string") from None

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        order = [f["role"] for f in shuffled(rng, fragments)]
        size = sum(len(f["text"]) for f in fragments)
        rot = int(rng.integers(1, size))
        from_right = bool(rng.integers(2))
        n = min(params["n_taps"], size)
        # one tap inside every fragment, the rest anywhere (source index in the assembled string, before the house rule)
        src, start = [], 0
        for role in order:
            width = len(next(f["text"] for f in fragments if f["role"] == role))
            src.append(start + int(rng.integers(width)))
            start += width
        src = shuffled(rng, src + sample(rng, [i for i in range(size) if i not in src], n - len(src)))
        rotated = [(i - rot) % size for i in src]
        positions = [(size - 1 - i if from_right else i) + 1 for i in rotated]
        views = _views(rng, [
            [_order_block(order), B.text("ordernote", "Key assembly: step 1", "Write the three fragments one after another in the order listed, with nothing between them.")],
            [
                B.table("taps", "Key assembly: tap positions", ["Tap", "Position"], [[i + 1, p] for i, p in enumerate(positions)]),
                B.text("tapnote", "Key assembly: step 3", "Read one character per tap, in tap order. Position 1 is the first character counted."),
            ],
            [
                B.keyvalue("house", "Key assembly: house rule (step 2)", [("Rotate left by", rot), ("Count positions from", "RIGHT" if from_right else "LEFT")]),
                B.text(
                    "housenote", "Key assembly: step 2",
                    "Before any position is read, rotate the assembled string left by the stated number of characters "
                    "(the first characters move to the end). Positions are then counted from the stated end of the rotated string.",
                ),
            ],
        ], profile=profile)
        built = BuiltInstance(views, [], self._hints(), self._misleading(), planted={"fragments": fragments})
        answer = self._read(views, fragments, True)
        built.steps = [Step("s1", f"The {n} tapped characters in tap order, as one word with no spaces (format: QXKZTM).", {"kind": "string"}, answer)]
        return built

    @staticmethod
    def _hints():
        return (
            "Three consoles each hold one step of the assembly, and three inventories each hold one fragment. Put all six pieces on the table.",
            "Step 1 joins the fragments in the listed holder order. Step 2 changes that string before step 3 reads characters from it.",
            "Join the fragments, rotate the whole string left, then count each tap position from the end the house rule names. Position 1 is that end's first character.",
        )

    @staticmethod
    def _misleading():
        return "The rotation only matters for keys longer than the fragments. Read the tap positions straight off the joined fragments, left to right."

    def solve_from_views(self, views, files, fragments=None):
        return [self._read(views, fragments, True)]

    def textbook_answer(self, views, files, fragments=None):
        return [self._read(views, fragments, False)]

    def _candidates(self, built):
        def bump_tap(i):
            def mutate(v, f):
                rows = _holder(v, "taps")[1]["data"]["rows"]
                rows[i][1] = rows[i][1] % 18 + 1
            return mutate

        def flip_end(v, f):
            e = _holder(v, "house")[1]["data"]["entries"][1]
            e["value"] = "LEFT" if e["value"] == "RIGHT" else "RIGHT"

        def bump_rot(v, f):
            _holder(v, "house")[1]["data"]["entries"][0]["value"] += 1

        n = len(_holder(built.views, "taps")[1]["data"]["rows"])
        yield "order", _ORDER_CANDIDATES
        yield "taps", [("taps.position", bump_tap(i)) for i in range(n)]
        yield "house", [("house.count_from", flip_end), ("house.rotation", bump_rot)]


class MetaCipher(Meta):
    """(b) Vigenere over a house alphabet: the key word and the alphabet sit in two different manuals."""

    id = "meta_cipher"
    concept = "Polyalphabetic (Vigenere) substitution over a custom alphabet"
    titles = {"reactor": "Zone Key Cipher", "cs": "Vigenere Cipher"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (ParamSpec("key_len", "key word letters", 3, 3, 6, 3, 8),)
        return (ParamSpec("key_len", "key word letters", 4, 4, 10, 3, 12),)

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.1 + 0.3 * params["key_len"]
        return 2.5 + 0.35 * params["key_len"]

    @staticmethod
    def _encrypt(views, fragments, house: bool) -> str:
        take = int(_entries(views, "order")["Letters taken from each fragment"])
        plain = "".join(t[:take] for t in _ordered(views, fragments))
        key = _entries(views, "keyword")["Key word"]
        alphabet = _entries(views, "alphabet")["House alphabet"] if house else AZ
        try:
            return "".join(alphabet[(alphabet.index(p) + alphabet.index(key[i % len(key)])) % 26] for i, p in enumerate(plain))
        except ValueError:
            raise Unsolvable("letter outside the alphabet") from None

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        order = [f["role"] for f in shuffled(rng, fragments)]
        take = 3
        order_block = _order_block(order)
        order_block["data"]["entries"].append({"key": "Letters taken from each fragment", "value": take})
        views = _views(rng, [
            [order_block, B.text("ordernote", "Cipher: plaintext", "The plaintext is the first letters of each fragment, fragments in the listed holder order, joined with nothing between them.")],
            [
                B.keyvalue("keyword", "Cipher: key word", [("Key word", token(rng, params["key_len"], AZ))]),
                B.text("keynote", "Cipher: how the key is used", "Add the value of each plaintext letter and the value of the key letter under it, wrapping after the last letter. Repeat the key word when it runs out. The sum is the ciphertext letter."),
            ],
            [
                B.keyvalue("alphabet", "Cipher: house alphabet", [("House alphabet", "".join(shuffled(rng, AZ)))]),
                B.text("alphanote", "Cipher: letter values", "Letter values are positions in the house alphabet, its first letter being 0. The sum is turned back into a letter with the same alphabet. The ordinary A-Z order is never used."),
            ],
        ], profile=profile)
        built = BuiltInstance(views, [], self._hints(), self._misleading(), planted={"fragments": fragments})
        answer = self._encrypt(views, fragments, True)
        built.steps = [Step("s1", f"The {take * len(fragments)}-letter ciphertext as one word (format: QXKZTMWPA).", {"kind": "string"}, answer)]
        return built

    @staticmethod
    def _hints():
        return (
            "This is a letter-by-letter cipher. One console knows the plaintext recipe, one the key word, one what a letter is worth.",
            "Line the key word up under the plaintext, repeating it. Each pair of letters is added to give one ciphertext letter.",
            "It is a Vigenere encryption, but every letter value and every result comes from the house alphabet's order, starting at 0, not from A-Z.",
        )

    @staticmethod
    def _misleading():
        return "The house alphabet is only for decoding old keys. Encrypt with the ordinary alphabet: A is 0, B is 1, and so on."

    def solve_from_views(self, views, files, fragments=None):
        return [self._encrypt(views, fragments, True)]

    def textbook_answer(self, views, files, fragments=None):
        return [self._encrypt(views, fragments, False)]

    def _candidates(self, built):
        def rotate_key(v, f):
            e = _holder(v, "keyword")[1]["data"]["entries"][0]
            e["value"] = shift_fragment(e["value"])

        def swap_alphabet(i):
            def mutate(v, f):
                e = _holder(v, "alphabet")[1]["data"]["entries"][0]
                a = list(e["value"])
                a[i], a[i + 1] = a[i + 1], a[i]
                e["value"] = "".join(a)
            return mutate

        yield "order", _ORDER_CANDIDATES
        yield "keyword", [("keyword.letters", rotate_key)]
        yield "alphabet", [("alphabet.order", swap_alphabet(i)) for i in range(25)]


class MetaLookup(Meta):
    """(c) Letters become numbers through a code table; a third console's weights decide how they add up."""

    id = "meta_lookup"
    concept = "Table lookup and weighted checksums"
    titles = {"reactor": "Zone Key Ledger", "cs": "Lookup Tables and Checksums"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (ParamSpec("max_weight", "largest position weight", 2, 2, 5, 2, 7),)
        return (ParamSpec("max_weight", "largest position weight", 2, 2, 8, 2, 9),)

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.3 + 0.3 * params["max_weight"]
        return 3.0 + 0.4 * params["max_weight"]

    @staticmethod
    def _sums(views, fragments, weighted: bool) -> str:
        codes = {r[0]: int(r[1]) for r in _holder(views, "codes")[1]["data"]["rows"]}
        weights = [int(r[1]) for r in _holder(views, "weights")[1]["data"]["rows"]]
        out = []
        for text in _ordered(views, fragments):
            try:
                out.append(sum(codes[ch] * (weights[i % len(weights)] if weighted else 1) for i, ch in enumerate(text)))
            except KeyError:
                raise Unsolvable("letter missing from the code table") from None
        return ",".join(str(x) for x in out)

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        order = [f["role"] for f in shuffled(rng, fragments)]
        width = max(len(f["text"]) for f in fragments)
        weights = [1 + int(w) for w in rng.integers(params["max_weight"], size=width)]
        weights[int(rng.integers(width))] = params["max_weight"]
        codes = sample(rng, range(11, 100), 26)
        views = _views(rng, [
            [_order_block(order), B.text("ordernote", "Ledger: line order", "The ledger has one line per fragment, in the listed holder order. Each line is worked out separately.")],
            [
                B.table("codes", "Ledger: letter codes", ["Letter", "Code"], [[ch, codes[i]] for i, ch in enumerate(AZ)]),
                B.text("codenote", "Ledger: letter codes in use", "Every letter of a fragment is replaced by its code from this table."),
            ],
            [
                B.table("weights", "Ledger: position weights (house rule)", ["Letter position", "Weight"], [[i + 1, w] for i, w in enumerate(weights)]),
                B.text("weightnote", "Ledger: line totals", "A line total is NOT the plain sum of its codes. Multiply the code of the letter in each position by that position's weight, then add the products."),
            ],
        ], profile=profile)
        built = BuiltInstance(views, [], self._hints(), self._misleading(), planted={"fragments": fragments})
        answer = self._sums(views, fragments, True)
        built.steps = [Step("s1", "The three line totals in ledger order, separated by commas (format: 412,388,507).", {"kind": "ordered_list"}, answer)]
        return built

    @staticmethod
    def _hints():
        return (
            "Each fragment turns into one number. The code table, the weights and the line order are on three different consoles.",
            "Replace every letter of a fragment by its code. The position of the letter inside the fragment decides how much that code counts.",
            "For each fragment in the listed order: code of letter 1 times weight 1, plus code of letter 2 times weight 2, and so on. Report the three totals.",
        )

    @staticmethod
    def _misleading():
        return "The position weights apply only to fragments longer than eight letters. For these, just add up the six codes of each fragment."

    def solve_from_views(self, views, files, fragments=None):
        return [self._sums(views, fragments, True)]

    def textbook_answer(self, views, files, fragments=None):
        return [self._sums(views, fragments, False)]

    def _candidates(self, built):
        def bump(local_id, i):
            def mutate(v, f):
                _holder(v, local_id)[1]["data"]["rows"][i][1] += 1
            return mutate

        yield "order", _ORDER_CANDIDATES
        yield "codes", [("codes.value", bump("codes", i)) for i in range(26)]
        yield "weights", [("weights.value", bump("weights", i)) for i in range(len(_holder(built.views, "weights")[1]["data"]["rows"]))]


TEMPLATES = [MetaTaps(), MetaCipher(), MetaLookup()]
