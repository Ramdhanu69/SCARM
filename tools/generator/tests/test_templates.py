"""Shared template harness: every registered template x variant x N seeds through the mandatory checks."""

import statistics
import time

import pytest

from scram_gen.checks import run_checks
from scram_gen.helpers import shuffled, token
from scram_gen.model import build_valid
from scram_gen.seeds import slot_stream, stream
from scram_gen.template import ROLES, VARIANT_K, VARIANTS
from scram_gen.templates import ALL

QUIRK_RATE = 0.95
MAX_SECONDS = 1.0


def harness_fragments(seed: int) -> list[dict]:
    rng = stream(seed, "harness", "fragments")
    roles = shuffled(rng, ROLES)[:3]
    return [{"role": r, "text": token(rng, 6), "source": f"Puzzle {i + 1}"} for i, r in enumerate(roles)]


def build(template, seed: int, variant: str, profile: str = "gentle"):
    fragments = harness_fragments(seed) if template.is_meta else None
    rng = slot_stream(seed, "harness", template.id, VARIANTS.index(variant))
    params, built = build_valid(template, rng, VARIANT_K[variant], fragments, profile=profile)
    return params, built, fragments


def sweep(template, variant: str, seeds) -> None:
    failures, differs, seconds = [], 0, []
    for seed in seeds:
        start = time.perf_counter()
        _, built, fragments = build(template, seed, variant)
        result = run_checks(template, built, lambda: build(template, seed, variant)[1], fragments, aux_seed=seed)
        seconds.append(time.perf_counter() - start)
        failures += [f"seed {seed}: {f}" for f in result["failures"]]
        differs += result["quirk_differs"]
    assert not failures, "\n".join(failures[:20])
    assert differs / len(seeds) >= QUIRK_RATE, f"quirk bites in only {differs}/{len(seeds)} seeds"
    assert statistics.median(seconds) < MAX_SECONDS, f"median build+checks {statistics.median(seconds):.2f}s"


CASES = [(t, v) for t in ALL.values() for v in VARIANTS]
IDS = [f"{t.id}-{v}" for t, v in CASES]


@pytest.mark.parametrize("template,variant", CASES, ids=IDS)
def test_template(template, variant):
    sweep(template, variant, range(25))


@pytest.mark.slow
@pytest.mark.parametrize("template,variant", CASES, ids=IDS)
def test_template_slow(template, variant):
    sweep(template, variant, range(25, 225))


@pytest.mark.parametrize("template", list(ALL.values()), ids=list(ALL))
def test_cost_grows_with_k(template):
    """Mean cost over seeds must rise from easy to normal to hard."""
    means = [statistics.mean(template.cost(build(template, s, v)[0]) for s in range(25)) for v in VARIANTS]
    assert means[0] < means[1] < means[2], means


@pytest.mark.parametrize("template", list(ALL.values()), ids=list(ALL))
def test_cost_scale(template):
    """Normal-variant cost stays near the documented scale (about 4.5 gentle core, 2.2 gentle meta). Each easy-zone
    template has its own band (docs/EASY_ZONES.md); the old templates keep their old one."""
    mean = statistics.mean(template.cost(build(template, s, "normal")[0], profile="gentle") for s in range(25))
    if getattr(template, "easy_zone", 0):
        lo, hi = template.cost_band
    else:
        lo, hi = (1.8, 3.5) if template.is_meta else (3.5, 6.0)
    assert lo <= mean <= hi, mean
