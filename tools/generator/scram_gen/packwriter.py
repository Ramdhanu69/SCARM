"""Builds, validates and writes team packs, and the reports that prove they are fair and distinct."""

from __future__ import annotations

import functools
import hashlib
import json
import re
import shutil
import statistics
from dataclasses import dataclass, field
from pathlib import Path

import jsonschema
import numpy as np

from .assign import assign
from .checks import run_checks, string_leaves
from .hashing import key_hash
from .helpers import token
from .model import build_valid, content_hash, finalize
from .sampler import ParamSampler
from .seeds import hash32, instance_id, pack_salt, slot_stream, stream
from .template import ROLES, VARIANT_K, VARIANTS
from .templates import ALL, CORE, META

SCHEMA_FILE = Path(__file__).with_name("pack.schema.json")
TEAM_KEY_RE = re.compile(r"^[a-z0-9_][a-z0-9_-]{0,63}$")
PAR_SECONDS_PER_COST = 90
PAR_CLAMP = (180, 1800)
SLOT_RETRIES = 40
QUIRK_MIN_RATE = 0.95
QUIRK_MIN_SAMPLE = 20
_KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


class Redraw(Exception):
    """This attempt cannot become a valid pack; the caller retries with the next attempt index."""


@dataclass
class Config:
    n_zones: int = 4
    variants: tuple[str, ...] = VARIANTS
    emit_answers: bool = False
    target: float | None = None
    tolerance: float = 0.10
    max_attempts: int = 12
    profile: str = "gentle"


@dataclass
class TeamBuild:
    pack: dict
    files: dict[str, bytes]
    answers: dict
    content: dict[str, str]  # instanceId -> content hash (ids stripped)
    checks: list[dict]  # one row per instance: template, variant, slot, failures, quirk
    attempt: int = 0
    redraws: list[str] = field(default_factory=list)


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"))


@functools.lru_cache(maxsize=None)
def expected_cost(template_id: str, profile: str = "gentle") -> float:
    """Mean normal-variant cost of a template, from its own cost model (independent of any team)."""
    t = ALL[template_id]
    sampler = ParamSampler(t.param_specs(profile), np.random.default_rng(hash32(f"cost:{template_id}:{profile}")), t.guard)
    return statistics.fmean(t.cost(sampler.sample_valid(VARIANT_K["normal"])[0], profile=profile) for _ in range(200))


def default_target(n_zones: int, profile: str = "gentle") -> float:
    core = statistics.fmean(expected_cost(t, profile) for t in CORE)
    meta = statistics.fmean(expected_cost(t, profile) for t in META)
    return round(n_zones * (3 * core + meta), 2)


def par_seconds(cost: float) -> int:
    return int(min(max(round(cost * PAR_SECONDS_PER_COST), PAR_CLAMP[0]), PAR_CLAMP[1]))


def _variant_k(variants: tuple[str, ...]) -> dict[str, float]:
    """A variant that is not listed is drawn at the scale of the nearest listed one."""
    listed = [VARIANTS.index(v) for v in variants]
    return {v: VARIANT_K[VARIANTS[min(listed, key=lambda j: (abs(j - i), j))]] for i, v in enumerate(VARIANTS)}


def build_team(master: int, team_key: str, attempt: int, cfg: Config, target: float) -> TeamBuild:
    ext = (attempt,) if attempt else ()
    salt = pack_salt(master, team_key)
    plan = assign(stream(master, team_key, "assign", *ext), list(CORE), list(META), cfg.n_zones, profile=cfg.profile)
    key_rng = stream(master, team_key, "keys", *ext)
    k_for = _variant_k(cfg.variants)
    tb = TeamBuild(pack={}, files={}, answers={"teamKey": team_key, "answers": {}, "keys": {}}, content={}, checks=[], attempt=attempt)
    normal_hashes: dict[str, str] = {}

    def build_slot(template, slot_id: str, fragment: dict, fragments: list[dict] | None) -> dict:
        for retry in range(SLOT_RETRIES):
            makers = {
                v: (lambda vi=vi, v=v, retry=retry: build_valid(
                    template, slot_stream(master, team_key, slot_id, vi, attempt * 64 + retry), k_for[v], fragments, profile=cfg.profile))
                for vi, v in enumerate(VARIANTS)
            }
            builds = {v: makers[v]() for v in VARIANTS}
            costs = [template.cost(builds[v][0], profile=cfg.profile) for v in VARIANTS]
            if costs[0] <= costs[1] <= costs[2] or len(cfg.variants) < len(VARIANTS):
                break
        else:
            raise Redraw(f"{slot_id}: variant costs never came out in easy <= normal <= hard order")
        variants = {}
        for v in VARIANTS:
            params, built = builds[v]
            result = run_checks(template, built, lambda v=v: makers[v]()[1], fragments, aux_seed=hash32(f"{team_key}:{slot_id}:{v}"))
            iid = instance_id(salt, slot_id, v)
            variants[v] = finalize(built, iid, salt, fragment, result["sensitivity"])
            tb.files.update({hashlib.sha256(f.data).hexdigest(): f.data for f in built.files})
            tb.answers["answers"][iid] = {s.step_id: s.answer for s in built.steps}
            tb.content[iid] = content_hash(built)
            tb.checks.append({"template": template.id, "variant": v, "slot": slot_id, "failures": result["failures"], "quirk": result["quirk_differs"]})
            if v == "normal":
                normal_hashes[slot_id] = tb.content[iid]
        cost = template.cost(builds["normal"][0], profile=cfg.profile)
        return {
            "slotId": slot_id, "templateId": template.id, "titles": dict(template.titles), "concept": template.concept,
            "parSeconds": par_seconds(cost), "difficulty": round(cost, 3), "variants": variants,
        }

    zones = []
    for zone in plan["zones"]:
        n = zone["id"][1:].lower()
        puzzles, fragments = [], []
        for j, tid in enumerate(zone["templates"]):
            slot_id = f"z{n}p{j + 1}"
            frag = {"role": zone["fragmentRoles"][j], "text": token(stream(master, team_key, "frag:" + slot_id, *ext), 6), "source": CORE[tid].titles["reactor"]}
            puzzles.append(build_slot(CORE[tid], slot_id, frag, None))
            fragments.append(frag)
        owner = zone["keyOwnerRole"]
        key = f"KEY-{token(key_rng, 4, _KEY_ALPHABET)}-{token(key_rng, 4, _KEY_ALPHABET)}"
        meta = build_slot(META[zone["meta"]], f"z{n}m", {"role": owner, "text": key}, fragments)
        zones.append({"id": zone["id"], "name": zone["name"], "puzzles": puzzles, "meta": meta, "keyOwnerRole": owner, "keyHash": key_hash(salt, owner, key), "_key": key})

    by_id = {z["id"]: z for z in zones}
    play = [by_id[i] for i in plan["zoneOrder"]]
    final: dict[str, str] = {}
    for z in play:  # with more zones than roles, the last zone a role owns supplies its SCRAM key
        final[z["keyOwnerRole"]] = z["keyHash"]
        tb.answers["keys"][z["keyOwnerRole"]] = z.pop("_key")
    slots = [s for z in play for s in [*z["puzzles"], z["meta"]]]
    total = round(sum(s["difficulty"] for s in slots), 3)
    if abs(total - target) > cfg.tolerance * target:
        raise Redraw(f"difficulty {total} outside {cfg.tolerance:.0%} of target {target}")
    tb.pack = {
        "schemaVersion": 1,
        "teamKey": team_key,
        "zoneOrder": plan["zoneOrder"],
        "zones": zones,
        "final": {"keyHashesByRole": final},
        "difficulty": {"target": target, "total": total},
        "uniquenessHash": hashlib.sha256(canonical({
            "zoneOrder": plan["zoneOrder"],
            "templates": [[s["templateId"] for s in [*z["puzzles"], z["meta"]]] for z in play],
            "content": [normal_hashes[s["slotId"]] for s in slots],
        }).encode()).hexdigest(),
        "salt": salt,
    }
    clashes = cross_plaintext(tb.pack, tb.answers)
    if clashes:
        raise Redraw(clashes[0])
    return tb


def iter_slots(pack: dict):
    for zone in pack["zones"]:
        for slot in [*zone["puzzles"], zone["meta"]]:
            yield zone, slot


def cross_plaintext(pack: dict, answers: dict) -> list[str]:
    """Pack-wide: no console string equals any answer of the pack, and no fragment or key shows up in any console."""
    shown: list[str] = []
    secrets: set[str] = set()
    for _zone, slot in iter_slots(pack):
        for inst in slot["variants"].values():
            string_leaves(inst["views"], shown)
            shown += inst["hints"] + [inst["misleadingHint"]] + [s["prompt"] for s in inst["answer"]["steps"]]
            secrets.add(inst["fragment"]["text"])
    exact = {s.strip().lower() for s in shown}
    blob = "\n".join(shown).lower()
    errs = []
    plain = {a.strip().lower() for steps in answers["answers"].values() for a in steps.values() if len(a.strip()) >= 4}
    if plain & exact:
        errs.append("a console string equals an answer of another puzzle")
    if plain & {s.lower() for s in secrets}:
        errs.append("a fragment or key equals an answer")
    if any(s.lower() in blob for s in secrets):
        errs.append("a fragment or key appears in a console string")
    return errs


def lint_pack(pack: dict, files_dir: Path | None) -> list[str]:
    """The structural rules of apps/server/src/packs.ts lintPack, plus the fragment/key contracts."""
    errs: list[str] = []
    zone_ids = [z["id"] for z in pack["zones"]]
    if sorted(pack["zoneOrder"]) != sorted(zone_ids) or len(set(zone_ids)) != len(zone_ids):
        errs.append("zoneOrder must be a permutation of the zone ids")
    slot_ids, block_ids, instance_ids, fragments = set(), set(), set(), []
    for zone, slot in iter_slots(pack):
        if slot["slotId"] in slot_ids:
            errs.append(f"duplicate slotId {slot['slotId']}")
        slot_ids.add(slot["slotId"])
        frags = {canonical(slot["variants"][v]["fragment"]) for v in VARIANTS}
        if len(frags) != 1:
            errs.append(f"{slot['slotId']}: fragment differs between variants")
        frag = slot["variants"]["normal"]["fragment"]
        if slot is zone["meta"]:
            if frag["role"] != zone["keyOwnerRole"] or key_hash(pack["salt"], frag["role"], frag["text"]) != zone["keyHash"]:
                errs.append(f"{slot['slotId']}: meta fragment is not the zone key of the key owner")
        else:
            fragments.append(frag["text"])
        for v in VARIANTS:
            inst, at = slot["variants"][v], f"{slot['slotId']}.{v}"
            if inst["instanceId"] in instance_ids:
                errs.append(f"{at}: duplicate instanceId")
            instance_ids.add(inst["instanceId"])
            if len(set(inst["requiredRoles"])) < 2:
                errs.append(f"{at}: needs at least 2 requiredRoles")
            if len({f["name"] for f in inst["files"]}) != len(inst["files"]):
                errs.append(f"{at}: duplicate file name")
            for role in ROLES:
                for b in inst["views"][role]["blocks"]:
                    if b["id"] in block_ids:
                        errs.append(f"{at}: duplicate block id {b['id']}")
                    block_ids.add(b["id"])
                    if not b["id"].startswith(inst["instanceId"] + ":"):
                        errs.append(f"{at}: block id {b['id']} lacks the instance prefix")
                    if b["kind"] == "file_link" and not any(f["name"] == b["data"]["name"] and role in f["roles"] for f in inst["files"]):
                        errs.append(f"{at}: file_link {b['data']['name']} is not a file of {role}")
            if files_dir is not None:
                for f in inst["files"]:
                    path = files_dir / f["sha256"]
                    if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != f["sha256"]:
                        errs.append(f"{at}: missing or corrupt file {f['name']}")
    if len(set(fragments)) != len(fragments):
        errs.append("fragments are not unique within the pack")
    play = [next(z for z in pack["zones"] if z["id"] == i) for i in pack["zoneOrder"] if i in zone_ids]
    expect = {z["keyOwnerRole"]: z["keyHash"] for z in play}
    if pack["final"]["keyHashesByRole"] != expect:
        errs.append("final.keyHashesByRole does not match the zone keys")
    if len(pack["zones"]) == len(ROLES) and len(expect) != len(ROLES):
        errs.append("with 4 zones the key owners must be a permutation of the roles")
    return errs


@functools.lru_cache(maxsize=1)
def _validator():
    schema = json.loads(SCHEMA_FILE.read_text(encoding="utf-8"))
    return jsonschema.validators.validator_for(schema)(schema)


def schema_errors(pack: dict) -> list[str]:
    return [f"schema: {'/'.join(str(p) for p in e.absolute_path)}: {e.message[:160]}" for e in list(_validator().iter_errors(pack))[:5]]


def pack_bytes(pack: dict) -> bytes:
    return canonical(pack).encode("ascii")


def write_team(out_dir: Path, tb: TeamBuild, emit_answers: bool) -> None:
    team_dir = out_dir / tb.pack["teamKey"]
    if team_dir.exists():
        shutil.rmtree(team_dir)  # never leave a stale answers.dev.json or stale files next to a new pack
    (team_dir / "files").mkdir(parents=True)
    for sha, data in sorted(tb.files.items()):
        (team_dir / "files" / sha).write_bytes(data)
    (team_dir / "pack.json").write_bytes(pack_bytes(tb.pack))
    if emit_answers:
        (team_dir / "answers.dev.json").write_bytes(canonical(tb.answers).encode("ascii"))


def generate(master: int, team_keys: list[str], out_dir: Path, cfg: Config, log=print) -> int:
    """Generates every team (in team-key order, so CSV order never matters). Returns the process exit code."""
    bad = [k for k in team_keys if not TEAM_KEY_RE.match(k)]
    if bad or len(set(team_keys)) != len(team_keys) or not team_keys:
        log(f"invalid, duplicate or missing team keys: {bad[:5]}")
        return 1
    target = cfg.target if cfg.target is not None else default_target(cfg.n_zones, profile=cfg.profile)
    out_dir.mkdir(parents=True, exist_ok=True)
    seen_content: dict[str, str] = {}
    seen_unique: dict[str, str] = {}
    built: list[TeamBuild] = []
    failures: list[str] = []
    for team_key in sorted(team_keys):
        redraws: list[str] = []
        tb = None
        for attempt in range(cfg.max_attempts):
            try:
                candidate = build_team(master, team_key, attempt, cfg, target)
            except Redraw as e:
                redraws.append(str(e))
                continue
            if candidate.pack["uniquenessHash"] in seen_unique:
                redraws.append(f"uniquenessHash collides with {seen_unique[candidate.pack['uniquenessHash']]}")
                continue
            shared = [seen_content[h] for h in candidate.content.values() if h in seen_content]
            if shared or len(set(candidate.content.values())) != len(candidate.content):
                redraws.append(f"shares an instance with {shared[:1] or 'itself'}")
                continue
            tb = candidate
            break
        if tb is None:
            failures.append(f"{team_key}: no valid pack after {cfg.max_attempts} attempts ({redraws[-1]})")
            continue
        tb.redraws = redraws
        seen_unique[tb.pack["uniquenessHash"]] = team_key
        seen_content.update({h: team_key for h in tb.content.values()})
        write_team(out_dir, tb, cfg.emit_answers)
        errs = schema_errors(tb.pack) + lint_pack(tb.pack, out_dir / team_key / "files")
        errs += [f"{c['slot']}.{c['variant']} ({c['template']}): {f}" for c in tb.checks for f in c["failures"]]
        failures += [f"{team_key}: {e}" for e in errs]
        built.append(tb)
        log(f"  {team_key}: difficulty {tb.pack['difficulty']['total']:.1f}/{target:.1f}, attempt {tb.attempt}" + (f", {len(errs)} PROBLEMS" if errs else ""))
    failures += write_reports(out_dir, built, target, cfg, failures, master=master)
    for f in failures[:30]:
        log(f"FAIL {f}")
    log(f"{len(built)}/{len(team_keys)} packs written to {out_dir}; {len(failures)} failure(s); reports in {out_dir / 'reports'}")
    return 1 if failures else 0


def write_reports(out_dir: Path, built: list[TeamBuild], target: float, cfg: Config, failures: list[str], master: int = 0) -> list[str]:
    """Writes the four reports; returns report-level failures (quirk rate)."""
    reports = out_dir / "reports"
    reports.mkdir(parents=True, exist_ok=True)
    n = len(built)
    mode = "dev" if (cfg.emit_answers or any(tb.pack["teamKey"] == "_dev" for tb in built)) else "event"
    master_fingerprint = hashlib.sha256(str(master).encode("utf-8")).hexdigest()[:8]
    orders: dict[str, int] = {}
    for tb in built:
        seq = canonical([[s["templateId"] for s in [*z["puzzles"], z["meta"]]] for z in tb.pack["zones"]] + [tb.pack["zoneOrder"]])
        orders[seq] = orders.get(seq, 0) + 1
    all_content = [h for tb in built for h in tb.content.values()]
    uniqueness = {
        "mode": mode,
        "masterSeedFingerprint": master_fingerprint,
        "teams": n,
        "distinctUniquenessHashes": len({tb.pack["uniquenessHash"] for tb in built}),
        "pairsCompared": n * (n - 1) // 2,
        "teamsSharingASlotOrder": sum(c for c in orders.values() if c > 1),
        "instances": len(all_content),
        "sharedInstanceCount": len(all_content) - len(set(all_content)),
        "redraws": {tb.pack["teamKey"]: tb.redraws for tb in built if tb.redraws},
    }
    by_tv: dict[str, dict] = {}
    quirk: dict[str, dict] = {}
    for tb in built:
        for c in tb.checks:
            row = by_tv.setdefault(f"{c['template']}/{c['variant']}", {"instances": 0, "failed": 0, "failures": []})
            row["instances"] += 1
            row["failed"] += bool(c["failures"])
            row["failures"] += [f"{tb.pack['teamKey']}/{c['slot']}: {f}" for f in c["failures"]][: max(0, 10 - len(row["failures"]))]
            q = quirk.setdefault(c["template"], {"instances": 0, "textbookDiffers": 0})
            q["instances"] += 1
            q["textbookDiffers"] += bool(c["quirk"])
    for q in quirk.values():
        q["rate"] = round(q["textbookDiffers"] / q["instances"], 4)
    totals = {tb.pack["teamKey"]: tb.pack["difficulty"]["total"] for tb in built}
    values = list(totals.values()) or [0.0]
    difficulty = {
        "mode": mode,
        "masterSeedFingerprint": master_fingerprint,
        "target": target, "tolerance": cfg.tolerance, "min": min(values), "max": max(values),
        "spread": round(max(values) - min(values), 3),
        "withinTolerance": sum(abs(v - target) <= cfg.tolerance * target for v in totals.values()),
        "teams": totals,
    }
    solvability = {
        "checks": ["solve", "unique", "sensitivity", "essential-only", "aux", "lint", "plaintext", "determinism"],
        "instances": sum(r["instances"] for r in by_tv.values()),
        "failedInstances": sum(r["failed"] for r in by_tv.values()),
        "byTemplateVariant": dict(sorted(by_tv.items())),
        "runFailures": failures[:200],
    }
    for name, data in (("uniqueness", uniqueness), ("solvability", solvability), ("difficulty", difficulty), ("quirk", dict(sorted(quirk.items())))):
        (reports / f"{name}_report.json").write_text(json.dumps(data, indent=1, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
    return [
        f"quirk: textbook answer differs in only {q['rate']:.0%} of {t} instances"
        for t, q in sorted(quirk.items())
        if q["instances"] >= QUIRK_MIN_SAMPLE and q["rate"] < QUIRK_MIN_RATE
    ]


def report(packs_dir: Path, log=print) -> int:
    """Re-validates generated packs from disk and prints the summary. Returns the exit code."""
    problems: list[str] = []
    packs = []
    for path in sorted(packs_dir.glob("*/pack.json")):
        pack = json.loads(path.read_text(encoding="utf-8"))
        packs.append(pack)
        problems += [f"{path.parent.name}: {e}" for e in schema_errors(pack) + lint_pack(pack, path.parent / "files")]
        if pack["teamKey"] != path.parent.name:
            problems.append(f"{path.parent.name}: pack belongs to {pack['teamKey']}")
    if not packs:
        log(f"no packs under {packs_dir}")
        return 1
    content = []
    for pack in packs:
        for _zone, slot in iter_slots(pack):
            for inst in slot["variants"].values():
                views = json.dumps(inst["views"], sort_keys=True).replace(inst["instanceId"] + ":", "")
                content.append(hashlib.sha256((views + canonical(sorted(f["sha256"] for f in inst["files"]))).encode()).hexdigest())
    shared = len(content) - len(set(content))
    distinct = len({p["uniquenessHash"] for p in packs})
    off = [p["teamKey"] for p in packs if abs(p["difficulty"]["total"] - p["difficulty"]["target"]) > 0.10 * p["difficulty"]["target"]]
    if distinct != len(packs):
        problems.append("uniquenessHash collision")
    if shared:
        problems.append(f"{shared} shared instance(s)")
    problems += [f"{k}: difficulty outside 10% of target" for k in off]
    totals = [p["difficulty"]["total"] for p in packs]
    log(f"packs: {len(packs)}  distinct: {distinct}/{len(packs)}  instances: {len(content)}  shared instances: {shared}")
    log(f"difficulty: target {packs[0]['difficulty']['target']}, min {min(totals)}, max {max(totals)}, outside 10%: {len(off)}")
    for name in ("uniqueness", "solvability", "difficulty", "quirk"):
        f = packs_dir / "reports" / f"{name}_report.json"
        if f.is_file():
            data = json.loads(f.read_text(encoding="utf-8"))
            if name == "solvability":
                log(f"solvability: {data['instances']} instances checked, {data['failedInstances']} failed")
            if name == "quirk":
                log("quirk bites: " + ", ".join(f"{t} {q['rate']:.0%}" for t, q in data.items()))
    for p in problems[:30]:
        log(f"FAIL {p}")
    return 1 if problems else 0
