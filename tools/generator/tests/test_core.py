"""Generator core: registry, sampler, seeds, normalizers, hashing, blocks, assignment."""

import hashlib

import numpy as np
import pytest

from scram_gen import blocks as B
from scram_gen import vectors
from scram_gen.assign import assign
from scram_gen.guard import acyclic, connected, distinct, unique_answer
from scram_gen.hashing import answer_hash, key_hash, sha256_hex, step_hashes
from scram_gen.normalize import normalize_answer
from scram_gen.registry import ParamSpec
from scram_gen.sampler import ParamSampler
from scram_gen.seeds import ENV_VAR, hash32, instance_id, pack_salt, resolve_master_seed, slot_stream, team_seed
from scram_gen.template import ROLES


def test_paramspec_validation():
    ParamSpec("n", "x", 5, 5, 9, 4, 10)
    for bad in (
        dict(nominal=3),  # below low
        dict(hard_max=8),  # high above hard_max
        dict(dist="loguniform", kind="float", hard_min=0),
        dict(dist="loguniform"),  # int must be uniform
        dict(nominal=5.5, kind="int"),
        dict(dist="normal"),
        dict(kind="str"),
    ):
        with pytest.raises(ValueError):
            ParamSpec(**{**dict(name="n", unit="x", nominal=5, low=5, high=9, hard_min=4, hard_max=10), **bad})


def test_range_at():
    spec = ParamSpec("n", "x", 6, 4, 12, 2, 14)
    assert spec.range_at(0) == (6, 6)
    assert spec.range_at(1) == (4, 12)
    assert spec.range_at(0.5) == (5, 9)
    assert spec.range_at(0.3) == (5, 8)  # 5.4 and 7.8 round outward
    assert spec.range_at(3) == (2, 14)  # clipped to the hard limits
    log = ParamSpec("m", "kg", 1.0, 0.5, 2.0, 0.2, 5.0, "loguniform", "float")
    lo, hi = log.range_at(0.5)
    assert lo == pytest.approx(2**-0.5) and hi == pytest.approx(2**0.5)
    with pytest.raises(ValueError):
        spec.range_at(-1)


def test_sample_stays_in_range_and_consumes_a_fixed_amount():
    specs = (ParamSpec("a", "", 6, 4, 12, 2, 14), ParamSpec("b", "", 1.0, 0.5, 2.0, 0.2, 5.0, "loguniform", "float"))
    for k in (0.0, 0.3, 1.0, 2.0):
        r1, r2 = np.random.default_rng(5), np.random.default_rng(5)
        for spec in specs:
            lo, hi = spec.range_at(k)
            assert lo <= spec.sample(r1, k) <= hi
            spec.sample(r2, 1.0)
        assert r1.integers(1 << 30) == r2.integers(1 << 30)  # the stream position does not depend on k


def test_sample_valid_redraws_then_gives_up():
    specs = (ParamSpec("a", "", 6, 4, 12, 2, 14),)
    params, rejections = ParamSampler(specs, np.random.default_rng(1), lambda p: ["odd"] if p["a"] % 2 else []).sample_valid()
    assert params["a"] % 2 == 0 and rejections >= 0
    with pytest.raises(RuntimeError):
        ParamSampler(specs, np.random.default_rng(1), lambda p: ["never"]).sample_valid(max_redraws=3)
    with pytest.raises(ValueError):
        ParamSampler(specs + specs, np.random.default_rng(1))


def test_guards():
    assert connected(["a", "b", "c"], [("a", "b"), ("c", "b")]) == []
    assert connected(["a", "b", "c"], [("a", "b")])
    assert acyclic(["a", "b", "c"], [("a", "b"), ("b", "c")]) == []
    assert acyclic(["a", "b"], [("a", "b"), ("b", "a")])
    assert distinct([1, 2, 3], "x") == [] and distinct([1, 1], "x")
    assert unique_answer(["only"]) == [] and unique_answer([]) and unique_answer([1, 2])


def test_seeds_are_keyed_by_team_not_by_order():
    assert hash32("team-01") == int.from_bytes(hashlib.sha256(b"team-01").digest()[:4], "big")
    assert team_seed(7, "a").spawn_key == (hash32("a"),)
    a = slot_stream(7, "team-a", "z1p1", 1).integers(1 << 62)
    assert a == slot_stream(7, "team-a", "z1p1", 1).integers(1 << 62)
    others = [slot_stream(7, "team-b", "z1p1", 1), slot_stream(7, "team-a", "z1p2", 1), slot_stream(7, "team-a", "z1p1", 2),
              slot_stream(8, "team-a", "z1p1", 1), slot_stream(7, "team-a", "z1p1", 1, attempt=1)]
    assert a not in [r.integers(1 << 62) for r in others]
    assert pack_salt(7, "team-a") == pack_salt(7, "team-a") != pack_salt(7, "team-b")
    assert len(pack_salt(7, "team-a")) == 32
    iid = instance_id(pack_salt(7, "team-a"), "z1p1", "easy")
    assert len(iid) == 12 and iid != instance_id(pack_salt(7, "team-a"), "z1p1", "hard")


def test_master_seed_rules(monkeypatch):
    assert resolve_master_seed("1234", dev=True) == 1234
    for arg, dev in (("1234", False), ("10000", True), ("-1", True), ("abc", True)):
        with pytest.raises(SystemExit):
            resolve_master_seed(arg, dev)
    monkeypatch.delenv(ENV_VAR, raising=False)
    with pytest.raises(SystemExit):
        resolve_master_seed("ENV", dev=False)
    monkeypatch.setenv(ENV_VAR, "42")
    with pytest.raises(SystemExit) as e:
        resolve_master_seed("ENV", dev=False)
    assert "42" not in str(e.value)  # the seed is never echoed
    assert resolve_master_seed("ENV", dev=True) == 42
    monkeypatch.setenv(ENV_VAR, "918273645546372819")
    assert resolve_master_seed("ENV", dev=False) == 918273645546372819


def test_vectors_file_is_current():
    assert not vectors.stale(), "run: python -m scram_gen selftest --write-vectors"


def test_normalizer_spot_checks():
    n = normalize_answer
    assert n({"kind": "int"}, " -007 ") == "-7" and n({"kind": "int"}, "-0") == "0" and n({"kind": "int"}, "4.2") == "invalid"
    assert n({"kind": "float", "decimals": 2}, "3.14159") == "314" and n({"kind": "float", "decimals": 2}, "x") == "invalid"
    assert n({"kind": "string"}, "  Hello \t World ") == "hello world"
    assert n({"kind": "ordered_list"}, "R1 -> r2; R3") == "r1,r2,r3"
    assert n({"kind": "unordered_set"}, "b, a, B") == "a,b"
    assert n({"kind": "bitstring"}, "10 1_0") == "1010" and n({"kind": "bitstring"}, "12") == "invalid"


def test_hashes():
    assert answer_hash("salt", "inst01", "s1", "42") == sha256_hex("salt:inst01:s1:42")
    assert key_hash("salt", "HACKER", "  KEY-Ab  12 ") == sha256_hex("salt:key:HACKER:key-ab 12")
    floats = step_hashes("salt", "inst01", "s1", {"kind": "float", "decimals": 1}, "2.5")
    assert floats == [answer_hash("salt", "inst01", "s1", str(b)) for b in (24, 25, 26)]
    assert step_hashes("salt", "inst01", "s1", {"kind": "int"}, "07") == [answer_hash("salt", "inst01", "s1", "7")]
    with pytest.raises(ValueError):
        step_hashes("salt", "inst01", "s1", {"kind": "int"}, "seven")


def test_block_builders_validate():
    assert B.table("t", "T", ["a"], [[1], ["x"]])["data"]["rows"] == [[1], ["x"]]
    assert B.keyvalue("k", "K", {"a": 1})["data"]["entries"] == [{"key": "a", "value": 1}]
    assert B.hexdump("h", "H", b"\x01\xff")["data"] == {"offset": 0, "bytesPerRow": 16, "hex": "01ff"}
    for bad in (lambda: B.table("t", "T", ["a"], [[None]]), lambda: B.text("t", "T", 5), lambda: B.text("t", "T", "x", tier="vital"),
                lambda: B.panel("p", "P", [{"id": "a", "label": "A", "type": "lever", "value": 1}]), lambda: B.grid("g", "G", [[1]])):
        with pytest.raises(ValueError):
            bad()
    assert B.validate_block({"id": "x", "kind": "text", "title": "t", "tier": "essential", "data": {"text": "y"}, "extra": 1})


@pytest.mark.parametrize("n_zones", [3, 4, 5])
def test_assignment_rules(n_zones):
    core = [f"c{i}" for i in range(10)]
    metas = ["m1", "m2", "m3"]
    for seed in range(40):
        plan = assign(np.random.default_rng(seed), core, metas, n_zones)
        zones = plan["zones"]
        assert sorted(plan["zoneOrder"]) == sorted(z["id"] for z in zones) and len(zones) == n_zones
        used = [t for z in zones for t in z["templates"]]
        assert all(len(set(z["templates"])) == 3 for z in zones)
        assert max(used.count(t) for t in used) <= 2 and max([z["meta"] for z in zones].count(m) for m in metas) <= 2
        assert all(len(set(z["fragmentRoles"])) == 3 for z in zones)
        if n_zones == 4:
            assert sorted(z["keyOwnerRole"] for z in zones) == sorted(ROLES)
    with pytest.raises(ValueError):
        assign(np.random.default_rng(0), core[:5], metas, 4)
