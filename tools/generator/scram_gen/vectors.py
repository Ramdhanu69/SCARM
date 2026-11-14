"""Normalizer/hash parity vectors shared with the TypeScript side (tests/vectors.json)."""

from __future__ import annotations

import json
from pathlib import Path

from .hashing import answer_hash, key_hash
from .normalize import answer_hash_input, key_hash_input, normalize_answer

VECTORS_FILE = Path(__file__).resolve().parents[1] / "tests" / "vectors.json"

_INPUTS: dict[str, tuple[dict, list[str]]] = {
    "int": ({"kind": "int"}, [
        "42", " 42 ", "+42", "-42", "0042", "-0", "+0", "000", "-007", "1,234", "1_000", "1 000", "4.2", "abc", "", "--5", "-", "+",
        "1e3", "0x10", "4２", "٣", "12\n", " 12﻿", "12\u0085", "1 2", "99999999999999999999999999",
    ]),
    "float0": ({"kind": "float", "decimals": 0}, ["2.5", "-2.5", "0.49", "-0.5", "7", "abc", ""]),
    "float2": ({"kind": "float", "decimals": 2}, [
        "3.14159", "-3.145", ".5", "5.", "-.5", "+2.50", "1,234.5", "abc", "", ".", "1e3", "-0.004", "0.005", "2.675", "1.005",
        "99999999999999999999999", "1" + "0" * 320, "-1" + "0" * 320, "0.125", "1 000.25", "1..2", "１.5",
    ]),
    "float6": ({"kind": "float", "decimals": 6}, ["0.1234565", "-12.000001", "123456789012345.678", "0"]),
    "string": ({"kind": "string"}, [
        "Hello  World", "  MiXed\tCase\n", "ÉCOLE", "straße", "İstanbul", "ΟΔΟΣ", "a b", "a  b", "",
        "tab\there", "﻿bom", "x\u0085y", "x\x1cy", "KEY-ab12-CD34", " 　wide　 ", "line1\r\nline2",
    ]),
    "ordered_list": ({"kind": "ordered_list"}, [
        "R1, R2,R3", "r1;r2 r3", "R1->R2->R3", "a.b_c, D", "", ",,,", "É1, K2", "İa", "x,x,y", "1.5, 2", "[P3, P1]", "A-B",
    ]),
    "unordered_set": ({"kind": "unordered_set"}, ["b, a, b", "Z9 a1 A1", "", "c;b;a", "10, 9, 2", "{V3,v1,V2}", "_x .y x"]),
    "bitstring": ({"kind": "bitstring"}, ["1010", "10 10", "1_0,1", "", "102", "abc", " 0 ", "１０", "0b101", "1\n0"]),
}
_KEYS = ["KEY-ab12-CD34", "  key-AB12   cd34 ", "KÉY x", ""]
_SALT, _INSTANCE, _STEP = "0123456789abcdef0123456789abcdef", "a1b2c3d4e5f6", "s1"


def build_vectors() -> dict:
    answers = []
    for normalizer, inputs in _INPUTS.values():
        for raw in inputs:
            normalized = normalize_answer(normalizer, raw)
            answers.append({
                "normalizer": normalizer, "input": raw, "normalized": normalized,
                "hashInput": answer_hash_input(_SALT, _INSTANCE, _STEP, normalized),
                "hash": answer_hash(_SALT, _INSTANCE, _STEP, normalized),
            })
    keys = [
        {"role": role, "key": key, "hashInput": key_hash_input(_SALT, role, key), "hash": key_hash(_SALT, role, key)}
        for role, key in zip(("ENGINEER", "OPERATOR", "SAFETY_OFFICER", "HACKER"), _KEYS)
    ]
    return {"salt": _SALT, "instanceId": _INSTANCE, "stepId": _STEP, "answers": answers, "keys": keys}


def dumps() -> str:
    return json.dumps(build_vectors(), indent=1, ensure_ascii=True) + "\n"


def write() -> None:
    VECTORS_FILE.write_text(dumps(), encoding="utf-8", newline="\n")


def stale() -> bool:
    return not VECTORS_FILE.exists() or VECTORS_FILE.read_text(encoding="utf-8") != dumps()
