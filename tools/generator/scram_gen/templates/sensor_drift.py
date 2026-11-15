"""Sensor Drift (Data Analysis).

HACKER holds the raw trend export (CSV file: sensor, tick, raw count, flag), ENGINEER the calibration
sheet (loop, gain and offset per sensor), OPERATOR the live reference of each coolant loop,
SAFETY_OFFICER the drift rule (the quirk): median of the calibrated readings over the last W valid
ticks, maintenance ticks skipped, against a tolerance. Step 1 is the number of drifting sensors,
step 2 their ids. The textbook answer averages each sensor's calibrated readings over the whole file.

Planting: every instance has a sensor that drifts only in its last ticks (the house rule flags it, the
whole-file mean does not) and a healthy sensor with huge maintenance readings (the mean flags it, the
house rule does not), so the quirk always bites. All deviations keep a clear margin from the tolerance.
"""

from __future__ import annotations

import copy
import hashlib

from .. import blocks as B
from ..helpers import parse_csv, pick, sample, shuffled, to_csv
from ..registry import ParamSpec
from ..template import BuiltInstance, FileSpec, Perturbation, Step, Template, Unsolvable, find_block

_COLUMNS = ("sensor", "tick", "raw", "flag")
_LOOPS = ("CL1", "CL2", "CL3")
_EXTRA_KINDS = ("healthy", "healthy", "late", "steady", "outlier", "spike", "recovered")
_TAIL_DEVIATION = {"late": (1.5, 1.8), "outlier": (5, 7), "recovered": (3, 4)}  # in tolerances


def _parse(views, files):
    """Everything the puzzle needs, from essential blocks and the file bytes only."""
    name = find_block(views, "HACKER", "trend")["data"]["name"]
    if name not in files:
        raise Unsolvable(f"file {name} is missing")
    series: dict[str, list[tuple[int, int, str]]] = {}
    try:
        for r in parse_csv(files[name]):
            series.setdefault(r["sensor"], []).append((int(r["tick"]), int(r["raw"]), r["flag"]))
        cal = {str(r[0]): (str(r[1]), int(r[2]), int(r[3])) for r in find_block(views, "ENGINEER", "calibration")["data"]["rows"]}
        refs = {str(r[0]): int(r[1]) for r in find_block(views, "OPERATOR", "reference")["data"]["rows"]}
        rule = {e["key"]: int(e["value"]) for e in find_block(views, "SAFETY_OFFICER", "driftrule")["data"]["entries"]}
        window, tolerance = rule["Window (valid ticks)"], rule["Tolerance (0.1 degC)"]
    except (KeyError, ValueError, TypeError) as e:
        raise Unsolvable(f"malformed data: {e}") from None
    if sorted(series) != sorted(cal) or any(loop not in refs for loop, _, _ in cal.values()):
        raise Unsolvable("the trend file, the calibration sheet and the loop references do not describe the same sensors")
    for rows in series.values():
        rows.sort()
    return series, cal, refs, window, tolerance


def _deviations(views, files) -> tuple[dict[str, int], int]:
    """House rule: |median of the last W valid calibrated readings - loop reference| per sensor, and the tolerance."""
    series, cal, refs, window, tolerance = _parse(views, files)
    if window < 1 or window % 2 == 0:
        raise Unsolvable("the window must be a positive odd number of ticks")
    out = {}
    for sensor in sorted(series):
        loop, gain, offset = cal[sensor]
        valid = [raw * gain + offset for _, raw, flag in series[sensor] if flag != "MAINT"]
        if len(valid) < window:
            raise Unsolvable(f"{sensor} has fewer valid ticks than the window")
        out[sensor] = abs(sorted(valid[-window:])[window // 2] - refs[loop])
    return out, tolerance


def _answers(drifting: list[str]) -> list[str]:
    return [str(len(drifting)), ",".join(sorted(drifting))]


class SensorDrift(Template):
    id = "sensor_drift"
    concept = "Robust statistics on a time series (calibration, then a windowed median instead of a mean)"
    titles = {"reactor": "Sensor Drift", "cs": "Data Analysis"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_sensors", "sensors", 4, 4, 7, 4, 8),
                ParamSpec("n_ticks", "ticks per sensor", 8, 8, 12, 6, 14),
            )
        return (
            ParamSpec("n_sensors", "sensors", 6, 6, 12, 6, 14),
            ParamSpec("n_ticks", "ticks per sensor", 12, 12, 20, 12, 24),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.0 + 0.45 * params["n_sensors"] + 0.15 * params["n_ticks"]
        return 0.8 * params["n_sensors"] + 0.25 * params["n_ticks"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n, n_ticks = params["n_sensors"], params["n_ticks"]
        tol = 5 * int(rng.integers(6, 13))  # 30..60, in 0.1 degC
        window = pick(rng, (5, 7))
        q = tol // 5  # noise amplitude
        loops = list(_LOOPS[: 2 if n < 9 else 3])
        refs = dict(zip(loops, (10 * int(v) for v in sample(rng, range(250, 560), len(loops)))))
        ids = [f"TE{v:02d}" for v in sample(rng, range(10, 100), n)]
        if n < 6:
            non_drift = ["spike", "outlier", "healthy", "recovered"]
            kinds = shuffled(rng, ["late", "steady"] + sample(rng, non_drift, n - 2))
        else:
            kinds = shuffled(rng, ["late", "steady", "spike", "outlier", "healthy", "recovered"] + [pick(rng, _EXTRA_KINDS) for _ in range(n - 6)])
        base = 100 * int(rng.integers(3, 60))
        sensors, rows = [], []
        for i, (sid, kind) in enumerate(zip(ids, kinds)):
            loop = loops[i % len(loops)]
            ref, gain, offset = refs[loop], int(rng.integers(2, 6)), int(rng.integers(-300, 301))
            sign = 1 if rng.random() < 0.5 else -1

            def near(dev_lo=0.0, dev_hi=0.0):
                dev = int(rng.integers(int(dev_lo * tol), int(dev_hi * tol) + 1))
                return ref + sign * dev + int(rng.integers(-q, q + 1))

            if kind == "spike":
                maint = set(sample(rng, range(n_ticks - 5, n_ticks), 3))
            else:
                maint = set(sample(rng, range(n_ticks), int(rng.integers(0, 3))))
            valid = [t for t in range(n_ticks) if t not in maint]
            tail = {
                "late": valid[-((window + 1) // 2 + int(rng.integers(2))) :],  # a majority of the window drifts
                "outlier": sample(rng, valid[-window:], 2),  # two spikes inside the window: the median ignores them
                "recovered": valid[: len(valid) - window - 1],  # an old excursion, over before the window starts
            }.get(kind, [])
            for t in range(n_ticks):
                if kind == "spike" and t in maint:
                    value = near(10, 14)
                elif kind == "steady":
                    value = near(2, 4)
                elif t in tail:
                    value = near(*_TAIL_DEVIATION[kind])
                else:
                    value = near()
                rows.append((base + t, sid, (value - offset + gain // 2) // gain, "MAINT" if t in maint else "OK"))
            sensors.append({"id": sid, "loop": loop, "gain": gain, "offset": offset, "kind": kind})
        rows.sort()
        data = to_csv(_COLUMNS, [[sid, tick, raw, flag] for tick, sid, raw, flag in rows])
        trend = FileSpec(f"trend_{int(rng.integers(1000, 10000))}.csv", data, "text/csv", ["HACKER"])
        drifting = [s["id"] for s in sensors if s["kind"] in ("late", "steady")]

        by_id = sorted(sensors, key=lambda s: s["id"])
        views = {
            "HACKER": [
                B.file_link("trend", "Historian trend export (raw counts)", trend),
                B.text(
                    "trendkey", "Trend export format",
                    "One row per sensor per tick. Columns: sensor id, tick number (higher is later), raw reading in ADC counts, "
                    "and a flag that is OK or MAINT. MAINT marks a tick logged while a technician was working on that sensor. "
                    "Raw counts are uncalibrated and cannot be compared between sensors.",
                ),
            ] + ([] if profile == "gentle" else [
                B.keyvalue("historian", "Historian status", [("Export job", int(rng.integers(1000, 9000))), ("Sample period s", 30), ("Compression", "off")], tier="supplemental"),
                B.log(
                    "exportlog", "Historian export log",
                    [f"{400 + 11 * i:04d} EXPORT CHUNK {i + 1} OK" for i in range(3)] + ["0440 EXPORT COMPLETE"],
                    tier="supplemental",
                ),
            ]),
            "ENGINEER": [
                B.table(
                    "calibration", "Sensor calibration sheet",
                    ["Sensor", "Loop", "Gain", "Offset"],
                    [[s["id"], s["loop"], s["gain"], s["offset"]] for s in by_id],
                ),
                B.text(
                    "calnote", "Calibration sheet note",
                    "Calibrated reading = raw count x gain + offset, in units of 0.1 degC. "
                    "Every sensor measures the coolant loop named on its row and is judged against that loop only.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "calhistory", "Calibration history",
                    ["Sensor", "Last calibrated (days ago)", "Technician"],
                    [[s["id"], int(rng.integers(10, 700)), pick(rng, ("shift A", "shift B", "contractor"))] for s in by_id],
                    tier="supplemental",
                ),
            ]),
            "OPERATOR": [
                B.table("reference", "Loop reference temperatures (live)", ["Loop", "Reference (0.1 degC)"], [[loop, refs[loop]] for loop in loops]),
                B.text(
                    "refnote", "Reference temperature note",
                    "The reference is the temperature the loop is actually holding right now, from the plant computer, in units of 0.1 degC. "
                    "A healthy sensor on that loop reads close to it once calibrated.",
                ),
                B.panel(
                    "loops", "Coolant loop panel",
                    [
                        {"id": "pump", "label": "Circulation pumps", "type": "indicator", "value": "RUNNING"},
                        {"id": "flow", "label": "Total flow", "type": "readout", "value": int(rng.integers(600, 900)), "unit": "kg/s"},
                        {"id": "trim", "label": "Auto trim", "type": "switch", "value": True},
                    ],
                    tier="supplemental",
                ),
            ],
            "SAFETY_OFFICER": [
                B.keyvalue("driftrule", "Drift criterion", [("Window (valid ticks)", window), ("Tolerance (0.1 degC)", tol)]),
                B.text(
                    "driftproc", "Drift assessment procedure",
                    "Judge each sensor on its calibrated readings only. A tick flagged MAINT is not valid: skip it. "
                    "Take the sensor's last valid ticks until the window is full (reach further back past skipped ticks), "
                    "and take the MEDIAN of those calibrated readings: the middle value once they are sorted. "
                    "The sensor is DRIFTING when that median differs from its loop reference by more than the tolerance. "
                    "Never use the mean, and never use readings older than the window.",
                ),
            ] + ([] if profile == "gentle" else [
                B.text("driftgeneral", "Instrument precautions", "Tag a drifting sensor out of the protection logic before recalibrating it.", tier="supplemental"),
            ]),
        }
        steps = [
            Step("s1", "How many sensors are drifting? A whole number (format: 4).", {"kind": "int"}, _answers(drifting)[0]),
            Step(
                "s2",
                "Ids of the drifting sensors, separated by commas, in any order (format: TE12,TE40).",
                {"kind": "unordered_set"},
                _answers(drifting)[1],
            ),
        ]
        hints = (
            "The raw file means nothing alone: readings must be calibrated per sensor and compared with the reference of that sensor's loop.",
            "For each sensor drop the maintenance ticks, keep its last few remaining ticks (the window size is on the Safety Officer console) "
            "and convert them with the Engineer's gain and offset.",
            "Sort the calibrated window and take its middle value, not the average, then compare its distance from the loop reference with "
            "the tolerance. Spikes, maintenance readings and old excursions outside the window do not count.",
        )
        misleading = "Average each sensor's calibrated readings over the whole file. A sensor is drifting when that average is outside the tolerance."
        return BuiltInstance(views, steps, hints, misleading, files=[trend], planted={"kinds": [s["kind"] for s in sensors]})

    def solve_from_views(self, views, files, fragments=None):
        dev, tol = _deviations(views, files)
        return _answers([s for s in dev if dev[s] > tol])

    def textbook_answer(self, views, files, fragments=None):
        series, cal, refs, _, tol = _parse(views, files)
        drifting = []
        for sensor, rows in series.items():
            loop, gain, offset = cal[sensor]
            total = sum(raw * gain + offset for _, raw, _ in rows)
            if abs(total - len(rows) * refs[loop]) > tol * len(rows):  # |mean - reference| > tolerance, in integers
                drifting.append(sensor)
        return _answers(drifting)

    def _candidates(self, built):
        """(role, [(param, mutate)]) groups; ``perturbations`` keeps the first candidate of a group that changes the answer."""
        n = len(find_block(built.views, "ENGINEER", "calibration")["data"]["rows"])
        n_loops = len(find_block(built.views, "OPERATOR", "reference")["data"]["rows"])
        entries = find_block(built.views, "SAFETY_OFFICER", "driftrule")["data"]["entries"]
        window, tol = entries[0]["value"], entries[1]["value"]
        sensors = [r[0] for r in find_block(built.views, "ENGINEER", "calibration")["data"]["rows"]]

        def double_raw(sensor):
            def mutate(v, f):
                link = find_block(v, "HACKER", "trend")["data"]
                rows = parse_csv(f[link["name"]])
                data = to_csv(_COLUMNS, [[r["sensor"], r["tick"], int(r["raw"]) * (2 if r["sensor"] == sensor else 1), r["flag"]] for r in rows])
                f[link["name"]] = data
                link["size"], link["sha256"] = len(data), hashlib.sha256(data).hexdigest()
            return mutate

        def add_cal(i, col, amount):
            def mutate(v, f):
                find_block(v, "ENGINEER", "calibration")["data"]["rows"][i][col] += amount
            return mutate

        def add_ref(i):
            def mutate(v, f):
                find_block(v, "OPERATOR", "reference")["data"]["rows"][i][1] += 5 * tol
            return mutate

        def set_rule(i, value):
            def mutate(v, f):
                find_block(v, "SAFETY_OFFICER", "driftrule")["data"]["entries"][i]["value"] = value
            return mutate

        yield "HACKER", [("trend.raw", double_raw(s)) for s in sensors]
        yield "ENGINEER", [("calibration.offset", add_cal(i, 3, 5 * tol)) for i in range(n)]
        yield "ENGINEER", [("calibration.gain", add_cal(i, 2, 1)) for i in range(n)]
        yield "OPERATOR", [("reference.value", add_ref(i)) for i in range(n_loops)]
        yield "SAFETY_OFFICER", [("driftrule.tolerance", set_rule(1, 20 * tol))]
        yield "SAFETY_OFFICER", [("driftrule.window", set_rule(0, window + d)) for d in (4, 6, 2)]

    def perturbations(self, built):
        canonical = built.answers
        base = {f.name: f.data for f in built.files}
        out = []
        for role, candidates in self._candidates(built):
            for param, mutate in candidates:
                views, files = copy.deepcopy(built.views), dict(base)
                mutate(views, files)
                try:
                    changed = self.solve_from_views(views, files) != canonical
                except Unsolvable:
                    changed = True
                if changed:
                    out.append(Perturbation(param, role, mutate))
                    break
        return out

    def guard_instance(self, built):
        files = {f.name: f.data for f in built.files}
        try:
            dev, tol = _deviations(built.views, files)
            textbook = self.textbook_answer(built.views, files)
        except Unsolvable as e:
            return [str(e)]
        errs = []
        # Unique: every sensor is clearly inside (<= tol/2) or clearly outside (>= 1.2 tol) the tolerance band.
        if any(tol < 2 * d and 5 * d < 6 * tol for d in dev.values()):
            errs.append("a sensor is borderline against the tolerance")
        drifting = [s for s in dev if dev[s] > tol]
        if _answers(drifting) != built.answers:
            errs.append("the planted drifting sensors are not the ones the rule finds")
        if not 2 <= len(drifting) <= len(dev) - 2:
            errs.append("needs at least 2 drifting and 2 healthy sensors")
        if textbook == built.answers:
            errs.append("the windowed median never matters")
        if {p.role for p in self.perturbations(built)} != set(self.roles_used):
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = SensorDrift()
