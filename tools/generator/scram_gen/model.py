"""From a template to schema-shaped instance dicts: guarded builds, content hashes, finalization."""

from __future__ import annotations

import hashlib
import json

import numpy as np

from .hashing import step_hashes
from .sampler import ParamSampler
from .template import ROLES, BuiltInstance, Fragment, Params, Template


def build_valid(
    template: Template,
    rng: np.random.Generator,
    k: float,
    fragments: list[Fragment] | None = None,
    max_redraws: int = 20,
    profile: str = "gentle",
) -> tuple[Params, BuiltInstance]:
    """Sample parameters and build until both the parameter guard and the instance guard pass."""
    sampler = ParamSampler(template.param_specs(profile), rng, template.guard)
    violations: list[str] = []
    for _ in range(max_redraws + 1):
        params, _rejections = sampler.sample_valid(k)
        built = template.build(params, rng, k, fragments, profile=profile)
        violations = template.guard_instance(built)
        if not violations:
            return params, built
    raise RuntimeError(f"{template.id}: no valid instance after {max_redraws} redraws; last: {'; '.join(violations)}")


def canonical_dump(built: BuiltInstance) -> str:
    """Everything a team could see or must answer, with local ids. Used for determinism and content hashes."""
    return json.dumps(
        {
            "views": {r: built.views.get(r, []) for r in ROLES},
            "files": {f.name: [hashlib.sha256(f.data).hexdigest(), f.mime, f.roles] for f in built.files},
            "steps": [[s.step_id, s.prompt, s.normalizer, s.answer] for s in built.steps],
            "hints": list(built.hints),
            "misleading": built.misleading_hint,
        },
        sort_keys=True,
        separators=(",", ":"),
    )


def content_hash(built: BuiltInstance) -> str:
    return hashlib.sha256(canonical_dump(built).encode("utf-8")).hexdigest()


def finalize(built: BuiltInstance, instance_id: str, salt: str, fragment: dict, sensitivity: list[dict], decoy: str | None = None) -> dict:
    """The pack's Instance object. Plaintext answers stop here: only salted hashes go in, next to the honeypot decoy."""
    return {
        "instanceId": instance_id,
        "requiredRoles": built.required_roles,
        "views": {r: {"blocks": [{**b, "id": f"{instance_id}:{b['id']}"} for b in built.views.get(r, [])]} for r in ROLES},
        "files": [
            {"name": f.name, "sha256": hashlib.sha256(f.data).hexdigest(), "size": len(f.data), "mime": f.mime, "roles": list(f.roles)}
            for f in built.files
        ],
        "answer": {
            "type": "multistep" if len(built.steps) > 1 else "single",
            "steps": [
                {
                    "stepId": s.step_id,
                    "prompt": s.prompt,
                    "normalizer": s.normalizer,
                    "hashes": step_hashes(salt, instance_id, s.step_id, s.normalizer, s.answer),
                }
                for s in built.steps
            ],
            **({"decoy": decoy} if decoy is not None else {}),
        },
        "fragment": {"role": fragment["role"], "text": fragment["text"]},
        "hints": list(built.hints),
        "misleadingHint": built.misleading_hint,
        "sensitivityReport": sensitivity,
    }
