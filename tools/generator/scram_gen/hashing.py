"""Salted answer and key hashes, as the server computes them (apps/server/src/packs.ts)."""

from __future__ import annotations

import hashlib

from .normalize import answer_hash_input, key_hash_input, normalize_answer


def sha256_hex(data: str | bytes) -> str:
    return hashlib.sha256(data.encode("utf-8") if isinstance(data, str) else data).hexdigest()


def answer_hash(salt: str, instance_id: str, step_id: str, normalized: str) -> str:
    return sha256_hex(answer_hash_input(salt, instance_id, step_id, normalized))


def key_hash(salt: str, role: str, key: str) -> str:
    return sha256_hex(key_hash_input(salt, role, key))


def step_hashes(salt: str, instance_id: str, step_id: str, normalizer: dict, plaintext: str) -> list[str]:
    """One hash, or for floats the three neighbouring fixed-point buckets (the answer tolerance)."""
    normalized = normalize_answer(normalizer, plaintext)
    if normalized == "invalid" or normalized == "":
        raise ValueError(f"answer {plaintext!r} does not normalize under {normalizer}")
    if normalizer["kind"] == "float":
        n = int(normalized)
        return [answer_hash(salt, instance_id, step_id, str(b)) for b in (n - 1, n, n + 1)]
    return [answer_hash(salt, instance_id, step_id, normalized)]
