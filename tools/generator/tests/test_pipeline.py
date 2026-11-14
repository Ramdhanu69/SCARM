"""End-to-end generation: determinism, order independence, pack contracts, reports, CLI seed rules."""

import json

import pytest

from scram_gen.__main__ import main
from scram_gen.hashing import answer_hash, key_hash
from scram_gen.normalize import normalize_answer
from scram_gen.packwriter import Config, cross_plaintext, generate, iter_slots, lint_pack, report, schema_errors
from scram_gen.seeds import ENV_VAR
from scram_gen.template import ROLES, VARIANTS

TEAMS = ["alpha", "bravo", "charlie"]


def quiet(_msg):
    return None


@pytest.fixture(scope="module")
def packs(tmp_path_factory):
    out = tmp_path_factory.mktemp("packs")
    assert generate(4321, TEAMS, out, Config(emit_answers=True), log=quiet) == 0
    return out


def load(out, team):
    return json.loads((out / team / "pack.json").read_text()), json.loads((out / team / "answers.dev.json").read_text())


def test_same_inputs_give_identical_bytes_in_any_team_order(packs, tmp_path):
    assert generate(4321, list(reversed(TEAMS)), tmp_path, Config(emit_answers=True), log=quiet) == 0
    for team in TEAMS:
        assert (packs / team / "pack.json").read_bytes() == (tmp_path / team / "pack.json").read_bytes()
        assert (packs / team / "answers.dev.json").read_bytes() == (tmp_path / team / "answers.dev.json").read_bytes()
        assert sorted(p.name for p in (packs / team / "files").iterdir()) == sorted(p.name for p in (tmp_path / team / "files").iterdir())


def test_a_team_does_not_depend_on_which_other_teams_exist(packs, tmp_path):
    assert generate(4321, ["bravo"], tmp_path, Config(), log=quiet) == 0
    assert (packs / "bravo" / "pack.json").read_bytes() == (tmp_path / "bravo" / "pack.json").read_bytes()


def test_other_seed_or_team_gives_other_packs(packs, tmp_path):
    assert generate(4322, ["alpha"], tmp_path, Config(), log=quiet) == 0
    other = json.loads((tmp_path / "alpha" / "pack.json").read_text())
    mine, _ = load(packs, "alpha")
    assert other["salt"] != mine["salt"] and other["uniquenessHash"] != mine["uniquenessHash"]
    assert len({load(packs, t)[0]["uniquenessHash"] for t in TEAMS}) == len(TEAMS)


def test_pack_contracts(packs):
    for team in TEAMS:
        pack, dev = load(packs, team)
        assert schema_errors(pack) == [] and lint_pack(pack, packs / team / "files") == [] and cross_plaintext(pack, dev) == []
        assert pack["teamKey"] == team == dev["teamKey"]
        assert sorted(z["keyOwnerRole"] for z in pack["zones"]) == sorted(ROLES)
        assert abs(pack["difficulty"]["total"] - pack["difficulty"]["target"]) <= 0.1 * pack["difficulty"]["target"]
        used = [s["templateId"] for z in pack["zones"] for s in z["puzzles"]]
        assert len(used) == 12 and max(used.count(t) for t in used) <= 2
        for zone, slot in iter_slots(pack):
            assert len({json.dumps(slot["variants"][v]["fragment"], sort_keys=True) for v in VARIANTS}) == 1
            assert 300 <= slot["parSeconds"] <= 1800 and slot["difficulty"] > 0
            for v in VARIANTS:
                inst = slot["variants"][v]
                assert len(inst["requiredRoles"]) >= 2 and inst["sensitivityReport"] and all(s["changed"] for s in inst["sensitivityReport"])
                for step in inst["answer"]["steps"]:
                    plain = dev["answers"][inst["instanceId"]][step["stepId"]]
                    assert answer_hash(pack["salt"], inst["instanceId"], step["stepId"], normalize_answer(step["normalizer"], plain)) in step["hashes"]
            if slot is zone["meta"]:
                assert slot["variants"]["normal"]["files"] == []
        for role in ROLES:
            assert key_hash(pack["salt"], role, dev["keys"][role]) == pack["final"]["keyHashesByRole"][role]


def test_no_plaintext_in_the_pack(packs):
    for team in TEAMS:
        raw = (packs / team / "pack.json").read_text().lower()
        pack, dev = load(packs, team)
        for key in dev["keys"].values():
            assert raw.count(key.lower()) == 3  # only as the meta fragment of its three variants
        long_answers = [a for steps in dev["answers"].values() for a in steps.values() if len(a) >= 8]
        assert long_answers and not [a for a in long_answers if a.lower() in raw]
        assert "answers" not in pack and "keys" not in pack


def test_reports_and_report_command(packs):
    reports = {n: json.loads((packs / "reports" / f"{n}_report.json").read_text()) for n in ("uniqueness", "solvability", "difficulty", "quirk")}
    assert reports["uniqueness"]["mode"] == "dev"
    assert len(reports["uniqueness"]["masterSeedFingerprint"]) == 8
    assert reports["difficulty"]["mode"] == "dev"
    assert len(reports["difficulty"]["masterSeedFingerprint"]) == 8
    assert reports["uniqueness"]["distinctUniquenessHashes"] == len(TEAMS) and reports["uniqueness"]["sharedInstanceCount"] == 0
    assert reports["solvability"]["failedInstances"] == 0 and reports["solvability"]["instances"] == len(TEAMS) * 48
    assert reports["difficulty"]["withinTolerance"] == len(TEAMS)
    assert all(q["rate"] >= 0.95 for q in reports["quirk"].values())
    assert report(packs, log=quiet) == 0


def test_report_catches_a_tampered_pack(packs, tmp_path):
    pack, _ = load(packs, "alpha")
    pack["zones"][0]["puzzles"][0]["variants"]["easy"]["fragment"]["text"] = "TAMPER"
    (tmp_path / "alpha").mkdir()
    (tmp_path / "alpha" / "pack.json").write_text(json.dumps(pack))
    assert report(tmp_path, log=quiet) == 1


def test_event_run_writes_no_answers_and_clears_stale_ones(tmp_path, monkeypatch):
    assert generate(4321, ["alpha"], tmp_path, Config(emit_answers=True), log=quiet) == 0
    assert (tmp_path / "alpha" / "answers.dev.json").exists()
    monkeypatch.setenv(ENV_VAR, "730118264559")
    csv = tmp_path / "seeds.csv"
    csv.write_text("team_key,seed\nalpha,1\nbravo,2\n")
    assert main(["generate", "--teams", str(csv), "--master-seed", "ENV", "--out", str(tmp_path)]) == 0
    assert not (tmp_path / "alpha" / "answers.dev.json").exists() and (tmp_path / "bravo" / "pack.json").exists()


def test_cli_refuses_bad_seeds(tmp_path, monkeypatch, capsys):
    csv = tmp_path / "seeds.csv"
    csv.write_text("team_key,seed\nalpha,1\n")
    monkeypatch.delenv(ENV_VAR, raising=False)
    for argv in (
        ["generate", "--teams", str(csv), "--master-seed", "ENV", "--out", str(tmp_path)],  # unset
        ["generate", "--teams", str(csv), "--master-seed", "1234", "--out", str(tmp_path)],  # literal without --dev
        ["dev", "--teams", "1", "--master-seed", "123456", "--out", str(tmp_path)],  # not a dev seed
    ):
        with pytest.raises(SystemExit) as e:
            main(argv)
        assert e.value.code not in (0, None)
    monkeypatch.setenv(ENV_VAR, "77")
    with pytest.raises(SystemExit) as e:
        main(["generate", "--teams", str(csv), "--master-seed", "ENV", "--out", str(tmp_path)])
    assert "77" not in str(e.value) and "77" not in capsys.readouterr().out
    assert not (tmp_path / "alpha").exists()


def test_variants_subset_and_zone_count(tmp_path):
    assert generate(5, ["alpha"], tmp_path, Config(n_zones=3, variants=("normal",)), log=quiet) == 0
    pack = json.loads((tmp_path / "alpha" / "pack.json").read_text())
    assert len(pack["zones"]) == 3 and schema_errors(pack) == [] and lint_pack(pack, tmp_path / "alpha" / "files") == []
    assert len(pack["final"]["keyHashesByRole"]) == 3


def test_invalid_team_keys_are_rejected(tmp_path):
    assert generate(5, ["ok", "../evil"], tmp_path, Config(), log=quiet) == 1
    assert generate(5, ["dup", "dup"], tmp_path, Config(), log=quiet) == 1
    assert not any(tmp_path.iterdir())
