"""The template interface. FROZEN: templates and the harness both depend on these exact shapes.

A template turns sampled parameters into one puzzle instance: data split across the four role
consoles, a canonical answer, and the tools the harness uses to prove the instance is fair.

Views are ``{role: [block, ...]}`` with blocks built by ``scram_gen.blocks`` using LOCAL ids
(``"graph"``, ``"rule"``); the pipeline prefixes them with the instance id (``"<iid>:graph"``).
Solvers must look blocks up with ``find_block`` so they work with either form, and must read
ESSENTIAL blocks only: supplemental blocks may be missing (Aux Console hides 40% of them).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable

import numpy as np

from .registry import ParamSpec

ROLES = ("ENGINEER", "OPERATOR", "SAFETY_OFFICER", "HACKER")
VARIANTS = ("easy", "normal", "hard")
VARIANT_K = {"easy": 0.3, "normal": 0.65, "hard": 1.0}
PROFILES = ("gentle", "standard")
DEFAULT_PROFILE = "gentle"

Views = dict[str, list[dict]]
Files = dict[str, bytes]
Params = dict[str, Any]
# A zone fragment as a meta template sees it: {"role": holder role, "text": token, "source": reactor title of its puzzle}.
Fragment = dict[str, str]


class Unsolvable(Exception):
    """Raised by a solver when the views do not describe a solvable instance (counts as "answer changed")."""


@dataclass
class FileSpec:
    """A downloadable data file. ``roles`` lists the consoles that may download it."""

    name: str
    data: bytes
    mime: str
    roles: list[str]


@dataclass
class Step:
    """One answer step. ``prompt`` states the expected format; ``answer`` is the canonical plaintext."""

    step_id: str
    prompt: str
    normalizer: dict
    answer: str


@dataclass
class Perturbation:
    """A change to ONE role's essential data that must change the canonical answer.

    ``mutate(views, files)`` edits deep copies in place and must leave a well-formed instance.
    """

    param: str
    role: str
    mutate: Callable[[Views, Files], None]


@dataclass
class BuiltInstance:
    views: Views
    steps: list[Step]
    hints: tuple[str, str, str]
    misleading_hint: str
    files: list[FileSpec] = field(default_factory=list)
    # Internal planted structure for guard_instance/perturbations. Never serialized.
    planted: dict = field(default_factory=dict)

    @property
    def required_roles(self) -> list[str]:
        return [r for r in ROLES if any(b["tier"] == "essential" for b in self.views.get(r, []))]

    @property
    def answers(self) -> list[str]:
        return [s.answer for s in self.steps]


def find_block(views: Views, role: str, local_id: str) -> dict:
    """The block of ``role`` whose id is ``local_id`` or ends in ``":" + local_id``."""
    for b in views.get(role, []):
        if b["id"] == local_id or b["id"].endswith(":" + local_id):
            return b
    raise Unsolvable(f"{role} has no block {local_id!r}")


class Template:
    """Subclass, set the class attributes, implement the methods, and expose ``TEMPLATE = YourTemplate()``."""

    id: str = ""  # snake_case, stable; also the module name
    concept: str = ""  # shown after solving as "You just used: <concept>"
    titles: dict[str, str] = {}  # {"reactor": "Control Rods", "cs": "Topological Sort"}
    roles_used: tuple[str, ...] = ROLES  # roles that hold essential data (>= 3 for core templates)
    is_meta: bool = False

    def param_specs(self, profile: str = DEFAULT_PROFILE) -> tuple[ParamSpec, ...]:
        """Size/shape parameters. Give size parameters nominal == low so larger k means larger instances."""
        raise NotImplementedError

    def guard(self, params: Params) -> list[str]:
        """Violations of a parameter draw (empty = valid). The sampler redraws on violations."""
        return []

    def cost(self, params: Params, profile: str = DEFAULT_PROFILE) -> float:
        """Difficulty units; about 4.5 gentle / 10 standard for a normal-variant core puzzle. Grows with size."""
        raise NotImplementedError

    def build(
        self,
        params: Params,
        rng: np.random.Generator,
        variant_k: float,
        fragments: list[Fragment] | None = None,
        profile: str = DEFAULT_PROFILE,
    ) -> BuiltInstance:
        """Plant one instance. All randomness comes from ``rng``. Meta templates receive the zone fragments."""
        raise NotImplementedError

    def guard_instance(self, built: BuiltInstance) -> list[str]:
        """Structural violations of a built instance (empty = valid): must prove the canonical answer is unique."""
        return []

    def solve_from_views(self, views: Views, files: Files, fragments: list[Fragment] | None = None) -> list[str]:
        """Independent reference solver: one answer string per step, from JSON round-tripped views and file bytes only."""
        raise NotImplementedError

    def textbook_answer(self, views: Views, files: Files, fragments: list[Fragment] | None = None) -> list[str]:
        """What the textbook algorithm answers when the house-rule quirk is ignored."""
        raise NotImplementedError

    def perturbations(self, built: BuiltInstance) -> list[Perturbation]:
        """One or more answer-changing perturbations per cross-role parameter, covering every role in roles_used."""
        raise NotImplementedError
