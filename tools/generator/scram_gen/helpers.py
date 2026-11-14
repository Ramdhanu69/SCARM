"""Small shared helpers for templates: random picks, graphs, text tables, hexdumps, CSV, sqlite."""

from __future__ import annotations

import csv
import io
import sqlite3
from typing import Sequence

import numpy as np


def pick(rng: np.random.Generator, seq: Sequence):
    return seq[int(rng.integers(len(seq)))]


def shuffled(rng: np.random.Generator, seq: Sequence) -> list:
    return [seq[int(i)] for i in rng.permutation(len(seq))]


def sample(rng: np.random.Generator, seq: Sequence, n: int) -> list:
    """``n`` distinct items in random order."""
    return shuffled(rng, seq)[:n]


def token(rng: np.random.Generator, length: int, alphabet: str = "ABCDEFGHJKLMNPQRSTUVWXYZ") -> str:
    return "".join(alphabet[int(i)] for i in rng.integers(len(alphabet), size=length))


def random_dag(rng: np.random.Generator, n: int, n_edges: int) -> list[tuple[int, int]]:
    """Edges (a, b) over nodes 0..n-1, acyclic, in a hidden random topological order."""
    order = [int(i) for i in rng.permutation(n)]
    pairs = [(order[i], order[j]) for i in range(n) for j in range(i + 1, n)]
    return sample(rng, pairs, min(n_edges, len(pairs)))


def text_table(columns: Sequence[str], rows: Sequence[Sequence]) -> str:
    """Fixed-width text table for code/log blocks and text files."""
    cells = [[str(c) for c in columns]] + [[str(c) for c in r] for r in rows]
    widths = [max(len(r[i]) for r in cells) for i in range(len(columns))]
    lines = ["  ".join(c.ljust(w) for c, w in zip(r, widths)).rstrip() for r in cells]
    lines.insert(1, "  ".join("-" * w for w in widths))
    return "\n".join(lines)


def hexdump_text(data: bytes, bytes_per_row: int = 16, offset: int = 0) -> str:
    """Classic dump: ``00000010  de ad be ef ...``, one row per line."""
    rows = []
    for i in range(0, len(data), bytes_per_row):
        rows.append(f"{offset + i:08x}  " + " ".join(f"{b:02x}" for b in data[i : i + bytes_per_row]))
    return "\n".join(rows) + "\n"


def parse_hexdump(text: str) -> bytes:
    out = bytearray()
    for line in text.splitlines():
        parts = line.split()
        if len(parts) > 1:
            out += bytes(int(p, 16) for p in parts[1:])
    return bytes(out)


def to_csv(columns: Sequence[str], rows: Sequence[Sequence]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(columns)
    writer.writerows(rows)
    return buf.getvalue().encode("utf-8")


def parse_csv(data: bytes) -> list[dict[str, str]]:
    return list(csv.DictReader(io.StringIO(data.decode("utf-8"))))


def sqlite_from_dump(sql: str | bytes) -> sqlite3.Connection:
    """An in-memory database loaded from a SQL dump (CREATE TABLE + INSERT statements)."""
    conn = sqlite3.connect(":memory:")
    conn.executescript(sql.decode("utf-8") if isinstance(sql, bytes) else sql)
    return conn
