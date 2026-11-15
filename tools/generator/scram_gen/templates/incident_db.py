"""Incident Database (SQL).

HACKER holds the historian dump (a .sql file: schema + INSERTs), OPERATOR the alarm setpoint and the
review window, ENGINEER the sensor-to-zone map that the database does not store, SAFETY_OFFICER the
inspector's question with the house definition of an incident (the quirk): some status codes do not
count, the window end minute may be outside the window, and consecutive qualifying readings of one
sensor are a single incident. The canonical answer comes from reference SQL run on sqlite3; the
solver recomputes it in plain Python from the dump text. The textbook answer is the naive
COUNT(*) ... BETWEEN query.
"""

from __future__ import annotations

import copy
import hashlib
import re

from .. import blocks as B
from ..helpers import pick, sample, shuffled, sqlite_from_dump
from ..registry import ParamSpec
from ..template import BuiltInstance, FileSpec, Perturbation, Step, Template, Unsolvable, find_block

_FILE = "historian_dump.sql"
_ROW = re.compile(r"^INSERT INTO readings VALUES \((\d+), '(\w+)', '(\d\d:\d\d)', (-?\d+), '(\w+)'\);$")
_PREFIX = b"INSERT INTO readings"
_CODES = ("TEST", "CAL", "LATE")
_ZONES = ("Annulus", "Pump hall", "Valve gallery", "Steam tunnel", "Sump level", "Crane deck")
_END_INSIDE, _END_OUTSIDE = "INSIDE the window", "OUTSIDE the window"
_SCHEMA = (
    "CREATE TABLE sensors (sensor TEXT PRIMARY KEY, rack TEXT NOT NULL, serial INTEGER NOT NULL);\n"
    "CREATE TABLE readings (id INTEGER PRIMARY KEY, sensor TEXT NOT NULL REFERENCES sensors(sensor), "
    "ts TEXT NOT NULL, value INTEGER NOT NULL, status TEXT NOT NULL);"
)
# The house definition as SQL: flag qualifying readings, then count only those whose previous reading on the sensor does not qualify.
_REFERENCE_SQL = """
WITH flagged AS (
  SELECT sensor, ts, (value > ? AND ts >= ? AND ts {end_op} ? AND status NOT IN ({codes})) AS hit
  FROM readings WHERE sensor IN ({sensors})
), walked AS (
  SELECT sensor, hit, LAG(hit, 1, 0) OVER (PARTITION BY sensor ORDER BY ts) AS before FROM flagged
)
SELECT sensor, COUNT(*) FROM walked WHERE hit = 1 AND before = 0 GROUP BY sensor ORDER BY sensor
"""


def _clock(minute: int) -> str:
    return f"{minute // 60:02d}:{minute % 60:02d}"


def _set_file(views, files, data: bytes) -> None:
    link = find_block(views, "HACKER", "dump")["data"]
    files[link["name"]] = data
    link["size"], link["sha256"] = len(data), hashlib.sha256(data).hexdigest()


def _parse(views, files) -> dict:
    """Everything the puzzle needs, from essential blocks and the dump text only."""
    try:
        inquiry = {e["key"]: e["value"] for e in find_block(views, "SAFETY_OFFICER", "inquiry")["data"]["entries"]}
        trip = {c["id"]: c["value"] for c in find_block(views, "OPERATOR", "trip")["data"]["controls"]}
        zone = inquiry["Zone under review"]
        dump = files[find_block(views, "HACKER", "dump")["data"]["name"]].decode("utf-8")
        readings = []
        for line in dump.splitlines():
            m = _ROW.match(line)
            if m:
                readings.append((m.group(2), m.group(3), int(m.group(4)), m.group(5)))
        return {
            "sensors": sorted(r[0] for r in find_block(views, "ENGINEER", "zonemap")["data"]["rows"] if r[1] == zone),
            "excluded": [c for c in inquiry["Statuses that are not incidents"].split(", ") if c],
            "end_inside": {_END_INSIDE: True, _END_OUTSIDE: False}[inquiry["Window end minute"]],
            "threshold": trip["setpoint"],
            "start": trip["from"],
            "end": trip["to"],
            "readings": readings,
        }
    except (KeyError, IndexError, ValueError) as e:
        raise Unsolvable(f"unreadable instance: {e!r}") from None


def _qualifies(p: dict, ts: str, value: int, status: str) -> bool:
    in_window = p["start"] <= ts and (ts <= p["end"] if p["end_inside"] else ts < p["end"])
    return value > p["threshold"] and in_window and status not in p["excluded"]


def _incidents(p: dict, house: bool) -> list[str]:
    """[count, sensors with at least one]. Without ``house``: every row above the setpoint BETWEEN start AND end."""
    per: dict[str, int] = {}
    for sensor in p["sensors"]:
        count, before = 0, False
        for ts, value, status in sorted(r[1:] for r in p["readings"] if r[0] == sensor):
            if house:
                hit = _qualifies(p, ts, value, status)
                count += hit and not before
                before = hit
            else:
                count += value > p["threshold"] and p["start"] <= ts <= p["end"]
        if count:
            per[sensor] = count
    return [str(sum(per.values())), ",".join(sorted(per))]


class IncidentDb(Template):
    id = "incident_db"
    concept = "SQL filtering and gaps-and-islands grouping against an exact definition"
    titles = {"reactor": "Incident Database", "cs": "SQL"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_sensors", "sensors", 5, 5, 8, 5, 10),
                ParamSpec("n_slots", "readings per sensor", 8, 8, 11, 8, 13),
            )
        return (
            ParamSpec("n_sensors", "sensors", 6, 6, 11, 6, 14),
            ParamSpec("n_slots", "readings per sensor", 8, 8, 14, 8, 16),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 0.8 + 0.3 * params["n_sensors"] + 0.2 * params["n_slots"]
        return 2.0 + 0.5 * params["n_sensors"] + 0.4 * params["n_slots"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n, n_slots = params["n_sensors"], params["n_slots"]
        sensors = sorted(f"TC{x:02d}" for x in sample(rng, range(10, 100), n))
        zones = sample(rng, _ZONES, 3)
        zone = zones[0]
        n_target = 3 + int(rng.integers(0, min(3, n - 4)))
        members = shuffled(rng, range(n))
        target = members[:n_target]
        zone_of = {i: zone for i in target}
        for k, i in enumerate(members[n_target:]):
            zone_of[i] = zones[1 + k % 2]

        step = pick(rng, (5, 10, 15))
        first = 5 * int(rng.integers(2, 60))
        slots = [_clock(first + step * k) for k in range(n_slots)]
        a = 1 + int(rng.integers(2))
        e = n_slots - 2 - int(rng.integers(2))
        threshold = 10 * int(rng.integers(30, 70))
        excluded = sorted(sample(rng, _CODES, 1 + int(rng.integers(2))), key=_CODES.index)
        end_inside = bool(rng.integers(2))

        def low():
            return (threshold - int(rng.integers(5, 150)), "OK")

        def spike(status="OK"):
            return (threshold + int(rng.integers(1, 120)), status)

        cells = {}
        for i in range(n):
            for k in range(n_slots):
                value, _ = spike() if rng.random() < 0.2 else low()
                cells[i, k] = (value, "OK" if rng.random() < 0.8 else pick(rng, _CODES))
        # Planted so every part of the house definition changes the count:
        # sensor A has a run of two qualifying readings, B an isolated one followed by an excluded-status spike,
        # C an isolated spike exactly on the window end minute.
        s_a, s_b, s_c = target[:3]
        j = a + int(rng.integers(0, e - a - 1))
        planted = {(s_a, j - 1): low(), (s_a, j): spike(), (s_a, j + 1): spike(), (s_a, j + 2): low()}
        j = a + int(rng.integers(0, e - a - 1))
        planted.update({(s_b, j - 1): low(), (s_b, j): spike(), (s_b, j + 1): spike(excluded[0])})
        planted.update({(s_c, e - 1): low(), (s_c, e): spike()})
        cells.update(planted)
        for key in sorted(cells):
            if key not in planted and rng.random() < 0.08:
                del cells[key]

        first_id = int(rng.integers(1000, 90000))
        lines = ["-- plant historian export: coolant thermocouples, one shift", *_SCHEMA.split("\n")]
        lines += [f"INSERT INTO sensors VALUES ('{s}', 'RK{int(rng.integers(1, 7))}', {int(rng.integers(100000, 999999))});" for s in sensors]
        for row, (k, i) in enumerate(sorted((k, i) for i, k in cells)):
            value, status = cells[i, k]
            lines.append(f"INSERT INTO readings VALUES ({first_id + row}, '{sensors[i]}', '{slots[k]}', {value}, '{status}');")
        dump = FileSpec(_FILE, ("\n".join(lines) + "\n").encode("utf-8"), "application/sql", ["HACKER"])

        # Canonical answer: the reference SQL on sqlite3.
        zone_sensors = sorted(sensors[i] for i in target)
        query = _REFERENCE_SQL.format(
            end_op="<=" if end_inside else "<", codes=",".join("?" * len(excluded)), sensors=",".join("?" * len(zone_sensors))
        )
        conn = sqlite_from_dump(dump.data)
        try:
            found = conn.execute(query, [threshold, slots[a], slots[e], *excluded, *zone_sensors]).fetchall()
        finally:
            conn.close()
        answers = [str(sum(c for _, c in found)), ",".join(s for s, _ in found)]

        views = {
            "ENGINEER": [
                B.table(
                    "zonemap", "Thermocouple location schedule",
                    ["Sensor", "Zone", "Elevation (m)"],
                    [[sensors[i], zone_of[i], int(rng.integers(2, 40))] for i in range(n)],
                ),
                B.text(
                    "zonenote", "Location schedule notes",
                    "Zones are the fire compartments of the reactor building. The historian knows a thermocouple only by its sensor id "
                    "and has no zone column, so this schedule is the only place that says which sensors belong to a zone.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "caldue", "Calibration due list",
                    ["Sensor", "Days to next calibration"],
                    [[s, int(rng.integers(3, 300))] for s in sensors],
                    tier="supplemental",
                ),
                B.text("engnote", "Shift note", "Rack numbers in the historian are instrument racks, not zones.", tier="supplemental"),
            ]),
            "OPERATOR": [
                B.panel(
                    "trip", "High-temperature alarm panel",
                    [
                        {"id": "setpoint", "label": "Alarm setpoint", "type": "dial", "value": threshold, "unit": "degC"},
                        {"id": "from", "label": "Review window start", "type": "readout", "value": slots[a]},
                        {"id": "to", "label": "Review window end", "type": "readout", "value": slots[e]},
                    ],
                ),
                B.text(
                    "tripnote", "Alarm panel notes",
                    "The setpoint is the same for every coolant thermocouple. The review window is in plant time, the same clock the historian stamps readings with.",
                ),
                B.keyvalue(
                    "shift", "Shift log header",
                    [("Crew", pick(rng, ("A", "B", "C", "D"))), ("Unit load (%)", int(rng.integers(60, 100))), ("Annunciator test", "PASSED")],
                    tier="supplemental",
                ),
            ],
            "HACKER": [
                B.file_link("dump", "Historian export (SQL dump)", dump),
                B.code("schema", "Historian schema", "sql", _SCHEMA),
                B.text(
                    "dumpnote", "Export notes",
                    "The dump loads into SQLite as is. ts is plant time HH:MM, all on one day; value is in degC. status is OK, "
                    "TEST (maintenance test signal), CAL (calibration run) or LATE (reading delivered late).",
                ),
            ] + ([] if profile == "gentle" else [
                B.log(
                    "backups", "Historian backup log",
                    [f"{_clock(int(t))} BACKUP {pick(rng, ('OK', 'OK', 'SKIPPED', 'VERIFIED'))}" for t in sorted(sample(rng, range(0, 1440), 4))],
                    tier="supplemental",
                ),
                B.keyvalue("dbinfo", "Historian status", [("Engine", "SQLite"), ("Retention (days)", int(rng.integers(30, 400)))], tier="supplemental"),
            ]),
            "SAFETY_OFFICER": [
                B.keyvalue(
                    "inquiry", "Inspector's inquiry sheet",
                    [
                        ("Zone under review", zone),
                        ("Statuses that are not incidents", ", ".join(excluded)),
                        ("Window end minute", _END_INSIDE if end_inside else _END_OUTSIDE),
                    ],
                ),
                B.text(
                    "definition", "House definition of an incident",
                    "The inspector asks: how many incidents did the zone under review log during the review window, and which sensors "
                    "logged at least one? A reading QUALIFIES when its sensor belongs to the zone, its value is strictly above the alarm "
                    "setpoint, its timestamp lies in the review window (the start minute is always inside; the end minute as stated on "
                    "the inquiry sheet) and its status is not on the not-an-incident list. Consecutive qualifying readings of one sensor "
                    "are ONE incident: walk each sensor's readings in time order, every reading in the log whatever its status or time, "
                    "and count a qualifying reading only when the reading just before it on that sensor does not qualify or does not exist.",
                ),
            ] + ([] if profile == "gentle" else [
                B.text("general", "Reporting precautions", "Report counts exactly as defined. Do not round, and do not merge sensors.", tier="supplemental"),
            ]),
        }
        steps = [
            Step("s1", "Number of incidents in the zone under review during the review window, by the house definition (format: 7).", {"kind": "int"}, answers[0]),
            Step(
                "s2",
                "Sensor ids of the zone that logged at least one incident, separated by commas, any order (format: TC07,TC31).",
                {"kind": "unordered_set"},
                answers[1],
            ),
        ]
        hints = (
            "The database alone cannot answer the inspector: it has no zones, no setpoint and no window. Collect those from the other "
            "consoles before writing any query.",
            "Keep only the readings of the Engineer's sensors for the zone, then apply the Operator's setpoint and window and the Safety "
            "Officer's definition literally, including the status list and the rule for the window end minute.",
            "Counting rows is not counting incidents: order each sensor's readings by time and count a qualifying reading only when the "
            "previous reading of that sensor does not qualify (a gaps-and-islands query, for example with LAG).",
        )
        misleading = "Every reading above the setpoint between the window start and end, both inclusive, is one incident: SELECT COUNT(*) with BETWEEN is enough."
        return BuiltInstance(views, steps, hints, misleading, files=[dump], planted={"threshold": threshold})

    def solve_from_views(self, views, files, fragments=None):
        return _incidents(_parse(views, files), house=True)

    def textbook_answer(self, views, files, fragments=None):
        return _incidents(_parse(views, files), house=False)

    def _candidates(self, built, files):
        """(param, mutate) candidates per role; ``perturbations`` keeps the first that changes the answer."""
        p = _parse(built.views, files)
        rows = find_block(built.views, "ENGINEER", "zonemap")["data"]["rows"]
        zone = next(e["value"] for e in find_block(built.views, "SAFETY_OFFICER", "inquiry")["data"]["entries"] if e["key"] == "Zone under review")
        other_zones = sorted({r[1] for r in rows} - {zone})

        def set_zone(i, value):
            def mutate(v, f):
                find_block(v, "ENGINEER", "zonemap")["data"]["rows"][i][1] = value
            return mutate

        def set_setpoint(value):
            def mutate(v, f):
                find_block(v, "OPERATOR", "trip")["data"]["controls"][0]["value"] = value
            return mutate

        def drop_reading(k):
            def mutate(v, f):
                lines = f[_FILE].split(b"\n")
                del lines[[i for i, line in enumerate(lines) if line.startswith(_PREFIX)][k]]
                _set_file(v, f, b"\n".join(lines))
            return mutate

        def set_inquiry(i, value):
            def mutate(v, f):
                find_block(v, "SAFETY_OFFICER", "inquiry")["data"]["entries"][i]["value"] = value
            return mutate

        yield "ENGINEER", [("zonemap.zone", set_zone(i, other_zones[0] if r[1] == zone else zone)) for i, r in enumerate(rows)]
        yield "OPERATOR", [("trip.setpoint", set_setpoint(p["threshold"] + d)) for d in (10, 30, 1000)]
        # Qualifying readings first: dropping one of them is the likeliest way to change the count.
        order = sorted(range(len(p["readings"])), key=lambda k: not (p["readings"][k][0] in p["sensors"] and _qualifies(p, *p["readings"][k][1:])))
        yield "HACKER", [("dump.reading", drop_reading(k)) for k in order]
        yield "SAFETY_OFFICER", (
            [("inquiry.window_end", set_inquiry(2, _END_OUTSIDE if p["end_inside"] else _END_INSIDE))]
            + [("inquiry.statuses", set_inquiry(1, ", ".join(c for c in p["excluded"] if c != drop))) for drop in p["excluded"]]
            + [("inquiry.zone", set_inquiry(0, z)) for z in other_zones]
        )

    def perturbations(self, built):
        canonical = built.answers
        base = {f.name: f.data for f in built.files}
        out = []
        for role, candidates in self._candidates(built, base):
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
        p = _parse(built.views, files)
        errs = []
        # The definition is deterministic once each sensor's readings have distinct timestamps and no value sits on the setpoint.
        stamps = [r[:2] for r in p["readings"]]
        if len(set(stamps)) != len(stamps):
            errs.append("a sensor has two readings with the same timestamp")
        if any(r[2] == p["threshold"] for r in p["readings"]):
            errs.append("a reading sits exactly on the setpoint")
        if self.solve_from_views(built.views, files) != built.answers:
            errs.append("the Python recount disagrees with the reference SQL")
        if built.answers[1].count(",") < 1:
            errs.append("fewer than two sensors logged an incident")
        if self.textbook_answer(built.views, files) == built.answers:
            errs.append("the house definition never matters")
        if len(self.perturbations(built)) < 4:
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = IncidentDb()
