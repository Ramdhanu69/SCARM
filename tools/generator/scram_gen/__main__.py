"""CLI: python -m scram_gen {dev,generate,report,selftest}. Exits non-zero on any failed check."""

from __future__ import annotations

import argparse
import csv
import sys
import tempfile
import time
from pathlib import Path

from . import vectors
from .checks import run_checks
from .model import build_valid
from .packwriter import Config, generate, report
from .seeds import resolve_master_seed, slot_stream
from .template import ROLES, VARIANT_K, VARIANTS
from .templates import ALL, CORE, EASY, META

DEV_PACK_KEY = "_dev"


def _config(args) -> Config:
    variants = tuple(v.strip() for v in args.variants.split(",") if v.strip())
    if not variants or set(variants) - set(VARIANTS):
        raise SystemExit(f"--variants must be a comma-separated subset of {','.join(VARIANTS)}")
    return Config(
        n_zones=args.zones,
        variants=variants,
        emit_answers=args.emit_answers,
        target=args.difficulty_target,
        profile=args.profile,
        easy_zones=not args.classic_zones,
    )


def _read_team_keys(path: Path) -> list[str]:
    if not path.is_file():
        raise SystemExit(f"team file {path} not found (run `npm run export-seeds` after importing teams)")
    with path.open(newline="", encoding="utf-8-sig") as fh:
        rows = list(csv.DictReader(fh))
    if not rows or "team_key" not in rows[0]:
        raise SystemExit(f"{path} needs a team_key column")
    return [r["team_key"].strip() for r in rows if r["team_key"].strip()]  # the seed column is ignored by design


def _selftest() -> int:
    failures: list[str] = []
    if vectors.stale():
        failures.append("tests/vectors.json is stale (run selftest --write-vectors)")
    fragments = [{"role": r, "text": t, "source": f"Puzzle {i}"} for i, (r, t) in enumerate(zip(ROLES, ("QXKZTM", "BRWLPD", "HNVCJS")))]
    for t in ALL.values():
        for vi, v in enumerate(VARIANTS):
            for seed in range(5):
                frags = fragments if t.is_meta else None

                def make():
                    return build_valid(t, slot_stream(seed, "selftest", t.id, vi), VARIANT_K[v], frags)[1]

                failures += [f"{t.id}/{v}/seed {seed}: {f}" for f in run_checks(t, make(), make, frags, aux_seed=seed)["failures"]]
    print(f"templates: {len(CORE)} core, {len(META)} meta, {len(EASY)} easy-zone checked over 5 seeds x 3 variants")
    with tempfile.TemporaryDirectory() as tmp:
        outs = [Path(tmp) / name for name in ("a", "b")]
        codes = [generate(77, keys, out, Config(emit_answers=True), log=lambda _m: None) for out, keys in zip(outs, (["t-1", "t-2"], ["t-2", "t-1"]))]
        same = all((outs[0] / k / "pack.json").read_bytes() == (outs[1] / k / "pack.json").read_bytes() for k in ("t-1", "t-2")) if codes == [0, 0] else False
        if codes != [0, 0]:
            failures.append("generating two teams failed (see reports)")
        elif not same:
            failures.append("the same inputs did not give byte-identical packs")
    for f in failures[:30]:
        print(f"FAIL {f}")
    print("selftest " + ("FAILED" if failures else "ok"))
    return 1 if failures else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="scram_gen", description="SCRAM puzzle pack generator")
    sub = parser.add_subparsers(dest="command", required=True)

    def common(p):
        p.add_argument("--out", type=Path, required=True, help="packs directory (one sub-directory per team)")
        p.add_argument("--emit-answers", action="store_true", help="also write answers.dev.json (dev sidecar with plaintext)")
        p.add_argument("--variants", default=",".join(VARIANTS), help="difficulty variants to draw (default easy,normal,hard)")
        p.add_argument("--zones", type=int, default=4, choices=(3, 4, 5))
        p.add_argument("--difficulty-target", type=float, default=None, help="team difficulty target (default: from the cost models)")
        p.add_argument("--master-seed-file", type=Path, default=None, help="file containing master seed")
        p.add_argument("--profile", choices=("gentle", "standard"), default="gentle", help="difficulty profile (default: gentle)")
        p.add_argument("--classic-zones", action="store_true", help="the old layout, without the easy first two zones (reproduces packs made before them)")

    dev = sub.add_parser("dev", help="dev packs for team-01..team-N plus the shared _dev pack")
    dev.add_argument("--teams", type=int, required=True)
    dev.add_argument("--master-seed", required=True, help="a dev seed, 0-9999")
    common(dev)
    gen = sub.add_parser("generate", help="packs for the teams listed in a team_seeds.csv")
    gen.add_argument("--teams", type=Path, required=True, help="CSV with a team_key column")
    gen.add_argument("--master-seed", default="ENV", help="ENV (reads SCRAM_MASTER_SEED), or a dev seed together with --dev")
    gen.add_argument("--dev", action="store_true", help="allow a dev seed (0-9999)")
    common(gen)
    rep = sub.add_parser("report", help="re-validate generated packs and print the summary")
    rep.add_argument("--packs", type=Path, required=True)
    st = sub.add_parser("selftest", help="normalizer vectors, template checks and determinism")
    st.add_argument("--write-vectors", action="store_true", help="regenerate tests/vectors.json first")

    args = parser.parse_args(argv)
    if args.command == "report":
        return report(args.packs)
    if args.command == "selftest":
        if args.write_vectors:
            vectors.write()
        return _selftest()
    if args.command == "dev":
        if args.teams < 1:
            raise SystemExit("--teams must be at least 1")
        master = resolve_master_seed(args.master_seed, dev=True, seed_file=args.master_seed_file)
        keys = [f"team-{i:02d}" for i in range(1, args.teams + 1)] + [DEV_PACK_KEY]
    else:
        master = resolve_master_seed(args.master_seed, dev=args.dev, seed_file=args.master_seed_file)
        keys = _read_team_keys(args.teams)
    start = time.perf_counter()
    code = generate(master, keys, args.out, _config(args))
    print(f"done in {time.perf_counter() - start:.1f}s")
    return code


if __name__ == "__main__":
    sys.exit(main())
