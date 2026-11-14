"""Shared structural guards. Each returns a list of violations; an empty list means valid."""

from __future__ import annotations

from typing import Hashable, Iterable, Sequence


def connected(nodes: Sequence[Hashable], edges: Iterable[tuple[Hashable, Hashable]]) -> list[str]:
    """The graph is connected when edge direction is ignored."""
    if not nodes:
        return ["graph has no nodes"]
    adj: dict[Hashable, set] = {n: set() for n in nodes}
    for a, b in edges:
        adj[a].add(b)
        adj[b].add(a)
    seen, stack = {nodes[0]}, [nodes[0]]
    while stack:
        for nxt in adj[stack.pop()]:
            if nxt not in seen:
                seen.add(nxt)
                stack.append(nxt)
    return [] if len(seen) == len(nodes) else [f"graph is not connected ({len(seen)}/{len(nodes)} reachable)"]


def acyclic(nodes: Sequence[Hashable], edges: Iterable[tuple[Hashable, Hashable]]) -> list[str]:
    """The directed graph has no cycle."""
    indeg = {n: 0 for n in nodes}
    out: dict[Hashable, list] = {n: [] for n in nodes}
    for a, b in edges:
        out[a].append(b)
        indeg[b] += 1
    ready = [n for n in nodes if indeg[n] == 0]
    done = 0
    while ready:
        n = ready.pop()
        done += 1
        for m in out[n]:
            indeg[m] -= 1
            if indeg[m] == 0:
                ready.append(m)
    return [] if done == len(nodes) else ["graph has a cycle"]


def distinct(values: Iterable[Hashable], what: str) -> list[str]:
    """All values differ (for example tie-break keys, so an ordering is unique)."""
    values = list(values)
    return [] if len(set(values)) == len(values) else [f"{what} are not all distinct"]


def unique_answer(candidates: Sequence, what: str = "answer") -> list[str]:
    """Exactly one candidate satisfies the puzzle (callers pass every solution an exhaustive search found)."""
    return [] if len(candidates) == 1 else [f"{what} is not unique ({len(candidates)} candidates)"]
