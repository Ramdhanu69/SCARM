"""Parameter registry: what a template may randomize, and within which bounds."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

import numpy as np


@dataclass(frozen=True)
class ParamSpec:
    """One randomized parameter.

    ``[low, high]`` is the full range (scale k = 1), ``[hard_min, hard_max]`` the limits no
    sampling range may leave. ``range_at(k)`` scales the range around ``nominal``.
    """

    name: str
    unit: str
    nominal: float
    low: float
    high: float
    hard_min: float
    hard_max: float
    dist: Literal["uniform", "loguniform"] = "uniform"
    kind: Literal["float", "int"] = "int"

    def __post_init__(self) -> None:
        if not self.hard_min <= self.low <= self.nominal <= self.high <= self.hard_max:
            raise ValueError(f"{self.name}: need hard_min <= low <= nominal <= high <= hard_max")
        if self.dist not in ("uniform", "loguniform"):
            raise ValueError(f"{self.name}: dist must be 'uniform' or 'loguniform'")
        if self.kind not in ("float", "int"):
            raise ValueError(f"{self.name}: kind must be 'float' or 'int'")
        if self.dist == "loguniform" and self.hard_min <= 0.0:
            raise ValueError(f"{self.name}: a loguniform parameter needs hard_min > 0")
        if self.kind == "int":
            if self.dist != "uniform":
                raise ValueError(f"{self.name}: an int parameter must be uniform")
            if any(v != int(v) for v in (self.nominal, self.low, self.high, self.hard_min, self.hard_max)):
                raise ValueError(f"{self.name}: an int parameter needs whole-number bounds")

    def range_at(self, k: float) -> tuple[float, float]:
        """Sampling range at scale ``k``: 0 is nominal only, 1 is ``[low, high]``; int ranges round outward."""
        if k < 0.0:
            raise ValueError("k must be non-negative")
        if k == 0.0:
            return self.nominal, self.nominal
        if k == 1.0:
            return self.low, self.high
        if self.dist == "loguniform":
            n = math.log(self.nominal)
            lo = math.exp(n + k * (math.log(self.low) - n))
            hi = math.exp(n + k * (math.log(self.high) - n))
        else:
            lo = self.nominal + k * (self.low - self.nominal)
            hi = self.nominal + k * (self.high - self.nominal)
        lo, hi = max(lo, self.hard_min), min(hi, self.hard_max)
        if self.kind == "int":
            # The tolerance stops float error from rounding a whole number outward.
            lo = max(math.floor(lo + 1e-9), self.hard_min)
            hi = min(math.ceil(hi - 1e-9), self.hard_max)
        return lo, hi

    def sample(self, rng: np.random.Generator, k: float = 1.0) -> float | int:
        """Draw one value from ``range_at(k)``. Always consumes the same amount of the stream."""
        lo, hi = self.range_at(k)
        if self.kind == "int":
            # One double per draw whatever the range (rng.integers draws nothing for a one-value range).
            return min(int(lo) + int(rng.random() * (int(hi) - int(lo) + 1)), int(hi))
        if self.dist == "loguniform":
            value = float(np.exp(rng.uniform(math.log(lo), math.log(hi))))
        else:
            value = float(rng.uniform(lo, hi))
        return min(max(value, lo), hi)  # exp() can round just outside the range
