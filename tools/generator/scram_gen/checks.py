"""The mandatory per-instance checks. The pytest harness and the generator CLI both run exactly these."""

from __future__ import annotations

import copy
import hashlib
import json
from typing import Callable

import numpy as np

from .blocks import FILE_NAME_RE, validate_block
from .model import canonical_dump
from .normalize import normalize_answer
from .template import ROLES, BuiltInstance, Files, Fragment, Template, Unsolvable, Views

AUX_HIDE_FRACTION = 0.4
_SUBSTRING_KINDS = ("string", "ordered_list", "bitstring")


def serialize(built: BuiltInstance, instance_id: str = "inst00000000") -> tuple[Views, Files]:
    """What a solver is allowed to see: JSON round-tripped views (prefixed ids) and file bytes."""
    views = {r: [{**b, "id": f"{instance_id}:{b['id']}"} for b in built.views.get(r, [])] for r in ROLES}
    return json.loads(json.dumps(views)), {f.name: f.data for f in built.files}


def normalized(built: BuiltInstance, answers: list[str]) -> list[str]:
    if len(answers) != len(built.steps):
        return ["<wrong step count>"]
    return [normalize_answer(s.normalizer, str(a)) for s, a in zip(built.steps, answers)]


def string_leaves(value, out: list[str]) -> list[str]:
    if isinstance(value, str):
        out.append(value)
    elif isinstance(value, list):
        for x in value:
            string_leaves(x, out)
    elif isinstance(value, dict):
        for x in value.values():
            string_leaves(x, out)
    return out


def shift_fragment(text: str) -> str:
    """A different token of the same shape: every letter and digit moves one place."""
    out = []
    for ch in text:
        if ch.isalpha() and ch.isascii():
            base = ord("A") if ch.isupper() else ord("a")
            out.append(chr(base + (ord(ch) - base + 1) % 26))
        elif ch.isdigit():
            out.append(str((int(ch) + 1) % 10))
        else:
            out.append(ch)
    return "".join(out)


def _lint(template: Template, built: BuiltInstance) -> list[str]:
    errs: list[str] = []
    if set(built.views) - set(ROLES):
        errs.append("views has unknown roles")
    seen: set[str] = set()
    files = {f.name: f for f in built.files}
    if len(files) != len(built.files):
        errs.append("duplicate file name")
    linked: set[str] = set()
    for role in ROLES:
        for b in built.views.get(role, []):
            errs += [f"{role}/{b.get('id')}: {e}" for e in validate_block(b)]
            if b.get("id") in seen:
                errs.append(f"duplicate block id {b.get('id')}")
            seen.add(b.get("id"))
            if b.get("kind") == "file_link":
                f = files.get(b["data"]["name"])
                if f is None or role not in f.roles:
                    errs.append(f"{role}: file_link {b['data']['name']} is not a file of this role")
                elif b["data"]["sha256"] != hashlib.sha256(f.data).hexdigest() or b["data"]["size"] != len(f.data):
                    errs.append(f"{role}: file_link {f.name} does not match the file bytes")
                linked.add(b["data"]["name"])
    for f in built.files:
        if not FILE_NAME_RE.match(f.name):
            errs.append(f"bad file name {f.name!r}")
        if not f.roles or set(f.roles) - set(ROLES):
            errs.append(f"file {f.name}: bad roles")
        if f.name not in linked:
            errs.append(f"file {f.name} has no file_link block")
    required = built.required_roles
    need = 2 if template.is_meta else 3
    if len(required) < need:
        errs.append(f"needs essential data in >= {need} roles, has {len(required)}")
    if set(template.roles_used) - set(required):
        errs.append("roles_used lists a role without essential blocks")
    if not built.steps or len({s.step_id for s in built.steps}) != len(built.steps):
        errs.append("steps must be non-empty with unique ids")
    for s in built.steps:
        if not s.prompt.strip():
            errs.append(f"step {s.step_id}: empty prompt")
        if normalize_answer(s.normalizer, s.answer) in ("invalid", ""):
            errs.append(f"step {s.step_id}: canonical answer does not normalize")
    hints = [*built.hints, built.misleading_hint]
    if len(built.hints) != 3 or any(not h.strip() for h in hints) or len(set(hints)) != 4:
        errs.append("needs 3 distinct non-empty hints and a different misleading hint")
    if not template.concept or not template.titles.get("reactor") or not template.titles.get("cs"):
        errs.append("template needs concept and reactor/cs titles")
    return errs


def _plaintext(template: Template, built: BuiltInstance) -> list[str]:
    """No answer in any view, hint or prompt; and no view string that the server also sends to every role."""
    errs: list[str] = []
    view_leaves = string_leaves(built.views, [])
    shown = view_leaves + list(built.hints) + [built.misleading_hint] + [s.prompt for s in built.steps]
    for s in built.steps:
        raw = s.answer.strip().lower()
        norm = normalize_answer(s.normalizer, s.answer)
        for leaf in shown:
            if len(raw) >= 4 and (leaf.strip().lower() == raw or normalize_answer(s.normalizer, leaf) == norm):
                errs.append(f"step {s.step_id}: answer appears verbatim in a shown string")
                break
            if len(norm) >= 6 and s.normalizer["kind"] in _SUBSTRING_KINDS and norm in normalize_answer(s.normalizer, leaf):
                errs.append(f"step {s.step_id}: answer is contained in a shown string")
                break
    t = template.titles
    public = {t.get("reactor"), t.get("cs"), f"{t.get('reactor')} ({t.get('cs')})", template.concept, *built.hints, built.misleading_hint}
    public |= {s.prompt for s in built.steps}
    clash = public & set(view_leaves)
    if clash:
        errs.append(f"view strings equal team-wide strings (titles/concept/prompts/hints): {sorted(clash)[:3]}")
    return errs


def run_checks(
    template: Template,
    built: BuiltInstance,
    rebuild: Callable[[], BuiltInstance] | None = None,
    fragments: list[Fragment] | None = None,
    aux_seed: int = 0,
) -> dict:
    """Returns {"failures": [...], "sensitivity": [{param, role, changed}], "quirk_differs": bool}."""
    failures: list[str] = []
    views, files = serialize(built)
    canonical = normalized(built, built.answers)

    def solve(v: Views, f: Files, frags: list[Fragment] | None) -> list[str]:
        return normalized(built, template.solve_from_views(v, f, frags))

    # 1. the independent solver reproduces the planted answer
    try:
        if solve(views, files, fragments) != canonical:
            failures.append("solve: reference solver disagrees with the planted answer")
    except Unsolvable as e:
        failures.append(f"solve: {e}")

    # 2. uniqueness (the template's structural proof)
    failures += [f"unique: {v}" for v in template.guard_instance(built)]

    # 3. sensitivity
    sensitivity: list[dict] = []
    for p in template.perturbations(built):
        v, f = copy.deepcopy(views), dict(files)
        p.mutate(v, f)
        for role in ROLES:
            if role != p.role and v[role] != views[role]:
                failures.append(f"sensitivity: perturbation {p.param} edits {role}, not only {p.role}")
        owners = {x.name: x.roles for x in built.files}
        for name in files:
            if f.get(name) != files[name] and p.role not in owners[name]:
                failures.append(f"sensitivity: perturbation {p.param} edits a file {p.role} does not hold")
        if v == views and f == files:
            failures.append(f"sensitivity: perturbation {p.param} changes nothing")
        try:
            changed = solve(v, f, fragments) != canonical
        except Unsolvable:
            changed = True
        sensitivity.append({"param": p.param, "role": p.role, "changed": changed})
    if fragments is not None:
        for i, frag in enumerate(fragments):
            mutated = [dict(x) for x in fragments]
            mutated[i]["text"] = shift_fragment(frag["text"])
            try:
                changed = solve(views, files, mutated) != canonical
            except Unsolvable:
                changed = True
            sensitivity.append({"param": f"fragment:{frag['role']}", "role": frag["role"], "changed": changed})
    failures += [f"sensitivity: {s['param']} ({s['role']}) does not change the answer" for s in sensitivity if not s["changed"]]
    missing = set(template.roles_used) - {s["role"] for s in sensitivity}
    if missing:
        failures.append(f"sensitivity: no perturbation for {sorted(missing)}")

    # 4. essential-only and Aux Console views
    essential = {r: [b for b in bs if b["tier"] == "essential"] for r, bs in views.items()}
    rng = np.random.default_rng(aux_seed)
    aux = {}
    for r, bs in views.items():
        sup = [b["id"] for b in bs if b["tier"] == "supplemental"]
        hidden = {sup[int(i)] for i in rng.permutation(len(sup))[: round(len(sup) * AUX_HIDE_FRACTION)]}
        aux[r] = [b for b in bs if b["id"] not in hidden]
    for name, v in (("essential-only", essential), ("aux", aux)):
        try:
            if solve(v, files, fragments) != canonical:
                failures.append(f"{name}: answer changes without supplemental blocks")
        except Unsolvable as e:
            failures.append(f"{name}: {e}")

    # 5. the quirk bites
    try:
        quirk_differs = normalized(built, template.textbook_answer(views, files, fragments)) != canonical
    except Unsolvable:
        quirk_differs = True

    # 6. lint, 7. plaintext
    failures += [f"lint: {e}" for e in _lint(template, built)]
    failures += [f"plaintext: {e}" for e in _plaintext(template, built)]

    # 8. determinism
    if rebuild is not None and canonical_dump(rebuild()) != canonical_dump(built):
        failures.append("determinism: the same seed built different bytes")

    return {"failures": failures, "sensitivity": sensitivity, "quirk_differs": quirk_differs}
