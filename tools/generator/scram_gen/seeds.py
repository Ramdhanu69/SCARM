"""Seed derivation. Every stream hangs off (master seed, team key, label), never off row order."""

from __future__ import annotations

import hashlib
import os

import numpy as np

from pathlib import Path

DEV_SEED_MAX = 9999
ENV_VAR = "SCRAM_MASTER_SEED"


def hash32(s: str) -> int:
    return int.from_bytes(hashlib.sha256(s.encode("utf-8")).digest()[:4], "big")


def seed_seq(master: int, team_key: str, *path: int) -> np.random.SeedSequence:
    return np.random.SeedSequence(entropy=master, spawn_key=(hash32(team_key), *path))


def team_seed(master: int, team_key: str) -> np.random.SeedSequence:
    return seed_seq(master, team_key)


def stream(master: int, team_key: str, label: str, *index: int) -> np.random.Generator:
    return np.random.default_rng(seed_seq(master, team_key, hash32(label), *index))


def slot_stream(master: int, team_key: str, slot_key: str, variant_index: int, attempt: int = 0) -> np.random.Generator:
    """Per slot and variant. A redraw appends its attempt index, so attempt 0 keeps the plain three-part key."""
    extra = (attempt,) if attempt else ()
    return stream(master, team_key, "slot:" + slot_key, variant_index, *extra)


def pack_salt(master: int, team_key: str) -> str:
    words = seed_seq(master, team_key, hash32("salt")).generate_state(4, dtype=np.uint32)
    return "".join(f"{int(w):08x}" for w in words)


def instance_id(salt: str, slot_id: str, variant: str) -> str:
    return hashlib.sha256(f"{salt}:instance:{slot_id}:{variant}".encode()).hexdigest()[:12]


def resolve_master_seed(arg: str, dev: bool, seed_file: str | Path | None = None) -> int:
    """`ENV` reads SCRAM_MASTER_SEED (or data/secrets/master_seed.txt). Seeds 0-9999 are dev seeds and need ``dev``. The value is never echoed."""
    source = "--master-seed"
    raw = ""
    if seed_file:
        p = Path(seed_file)
        if not p.is_file():
            raise SystemExit(f"seed file {p} not found")
        raw = p.read_text(encoding="utf-8").strip()
        source = str(p)
    elif arg == "ENV":
        raw = os.environ.get(ENV_VAR, "").strip()
        source = ENV_VAR
        if not raw and os.path.exists("data/secrets/master_seed.txt"):
            try:
                raw = Path("data/secrets/master_seed.txt").read_text(encoding="utf-8").strip()
                source = "data/secrets/master_seed.txt"
            except Exception:
                pass
        if not raw:
            raise SystemExit(f"{ENV_VAR} is not set; refusing to generate")
    else:
        raw, source = arg, "--master-seed"
        if not dev:
            raise SystemExit(f"a literal --master-seed is for dev packs only; event packs take the seed from {ENV_VAR} (--master-seed ENV)")

    try:
        if raw.startswith(("0x", "0X")):
            seed = int(raw, 16)
        elif raw.isdigit():
            seed = int(raw)
        elif len(raw) >= 16 and all(c in "0123456789abcdefABCDEF" for c in raw):
            seed = int(raw, 16)
        else:
            seed = int(raw)
    except ValueError:
        raise SystemExit(f"{source} must be a non-negative integer") from None

    if seed < 0:
        raise SystemExit(f"{source} must be a non-negative integer")
    if arg != "ENV" and not seed_file and seed > DEV_SEED_MAX:
        raise SystemExit(f"literal seeds must be dev seeds (0-{DEV_SEED_MAX})")
    if seed <= DEV_SEED_MAX and not dev and not seed_file:
        raise SystemExit(f"{source} is a dev seed (0-{DEV_SEED_MAX}); pass --dev to use it, or set a real event seed")
    return seed
