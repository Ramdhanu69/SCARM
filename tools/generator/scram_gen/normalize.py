"""Answer normalizers. Must stay byte-identical to packages/shared/src/normalize.ts (tests/vectors.json checks both)."""

from __future__ import annotations

import math
import re

# JavaScript's whitespace set (String.prototype.trim and regex \s); Python's own differs at the edges.
_WS = "\t\n\v\f\r    -     　﻿"
_TRIM = re.compile(f"^[{_WS}]+|[{_WS}]+$")
_WS_RUN = re.compile(f"[{_WS}]+")
_SEPARATORS = re.compile(f"[{_WS}_,]")
_NON_TOKEN = re.compile(r"[^a-z0-9_.]+")
_INT = re.compile(r"[+-]?[0-9]+")
_FLOAT = re.compile(r"[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)")
_BITS = re.compile(r"[01]+")


def _trim(s: str) -> str:
    return _TRIM.sub("", s)


def _tokens(s: str) -> list[str]:
    return [t for t in _NON_TOKEN.split(s.lower()) if t]


def _js_number_string(x: float) -> str:
    """String(Math.floor(x)) for a finite or infinite double, as JavaScript prints it."""
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    n = math.floor(x)
    if abs(n) < 2**53:
        return str(n)
    # Beyond exact integers JavaScript prints the shortest round-trip digits, zero-padded up to 1e21.
    text = repr(float(n))
    if "e" not in text:
        return text.removesuffix(".0")
    mantissa, exponent = text.split("e")
    if int(exponent) >= 21:
        return text
    sign = "-" if mantissa.startswith("-") else ""
    digits = mantissa.lstrip("-").replace(".", "")
    return sign + digits + "0" * (int(exponent) - len(digits) + 1)


def normalize_answer(normalizer: dict, raw: str) -> str:
    s = _trim(raw)
    kind = normalizer["kind"]
    if kind == "int":
        c = _SEPARATORS.sub("", s)
        if not _INT.fullmatch(c):
            return "invalid"
        digits = c.lstrip("+-")
        digits = digits.lstrip("0") or "0"
        return f"-{digits}" if c.startswith("-") and digits != "0" else digits
    if kind == "float":
        c = _SEPARATORS.sub("", s)
        if not _FLOAT.fullmatch(c):
            return "invalid"
        return _js_number_string(float(c) * 10 ** normalizer["decimals"] + 0.5)
    if kind == "string":
        return _WS_RUN.sub(" ", s.lower())
    if kind == "ordered_list":
        return ",".join(_tokens(s))
    if kind == "unordered_set":
        return ",".join(sorted(set(_tokens(s))))
    if kind == "bitstring":
        c = _SEPARATORS.sub("", s)
        return c if _BITS.fullmatch(c) else "invalid"
    raise ValueError(f"unknown normalizer kind {kind!r}")


def answer_hash_input(salt: str, instance_id: str, step_id: str, normalized: str) -> str:
    return f"{salt}:{instance_id}:{step_id}:{normalized}"


def key_hash_input(salt: str, role: str, key: str) -> str:
    return f"{salt}:key:{role}:{_WS_RUN.sub(' ', _trim(key).lower())}"
