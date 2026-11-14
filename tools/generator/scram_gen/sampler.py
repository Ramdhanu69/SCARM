"""Draws one parameter set per call from a template's registry, with guard-driven redraws."""

from __future__ import annotations

from typing import Any, Callable

import numpy as np

from .registry import ParamSpec

Params = dict[str, Any]
Guard = Callable[[Params], list[str]]


class ParamSampler:
    """Draws parameters from ``rng`` in registry order."""

    def __init__(self, registry: tuple[ParamSpec, ...], rng: np.random.Generator, guard: Guard | None = None) -> None:
        names = [spec.name for spec in registry]
        if len(names) != len(set(names)):
            raise ValueError(f"duplicate parameter names in registry: {sorted(names)}")
        self.registry = registry
        self.rng = rng
        self.guard = guard or (lambda _params: [])

    def sample(self, k: float = 1.0) -> Params:
        return {spec.name: spec.sample(self.rng, k) for spec in self.registry}

    def sample_valid(self, k: float = 1.0, max_redraws: int = 20) -> tuple[Params, int]:
        """Draw until the guard reports no violations; return the parameters and the number of rejected draws."""
        violations: list[str] = []
        for rejections in range(max_redraws + 1):
            params = self.sample(k)
            violations = self.guard(params)
            if not violations:
                return params, rejections
        raise RuntimeError(f"no valid parameters after {max_redraws} redraws; last: {'; '.join(violations)}")

    def nominal(self) -> Params:
        return {spec.name: (int(spec.nominal) if spec.kind == "int" else spec.nominal) for spec in self.registry}
