"""Packet Forensics (Checksums and Bit Operations).

HACKER holds a bus capture as a hexdump file: N fixed-layout packets back to back. SAFETY_OFFICER
holds the header layout and the house checksum (the quirk): a CRC-8 whose polynomial, start value,
final XOR and bit order are drawn per instance. ENGINEER maps device id bytes to devices and names
the device whose packet carries the message, OPERATOR shows the XOR key. Exactly one packet fails
the house CRC (step 1); the carrier's payload XORed with the key is the message (step 2). The
textbook answer checks the packets with the standard CRC-8 (polynomial 0x07, start 0, no final XOR,
MSB first), which does not single out one packet.
"""

from __future__ import annotations

import copy
import hashlib
import json

from .. import blocks as B
from ..helpers import hexdump_text, parse_hexdump, pick, sample, shuffled, token
from ..registry import ParamSpec
from ..template import BuiltInstance, FileSpec, Perturbation, Step, Template, Unsolvable, find_block

_FILE = "bus_capture.txt"
_HEADER = 4  # SYNC, DEVICE, SEQ, LEN in a per-instance order (SYNC always first)
_POLYS = (0x1D, 0x31, 0x9B, 0xD5, 0x2F, 0xA7, 0x39, 0x49, 0x4D, 0x8D, 0xCF, 0x1B)
_STANDARD = {"poly": 0x07, "init": 0x00, "xorout": 0x00, "reflect": False}
_MSB, _LSB = "MSB FIRST", "LSB FIRST"
_REV = tuple(int(f"{b:08b}"[::-1], 2) for b in range(256))
_DEVICES = (
    "Pressurizer level transmitter", "Coolant pump 1 vibration monitor", "Coolant pump 2 vibration monitor", "Boron analyzer",
    "Containment radiation monitor", "Steam line flow computer", "Feedwater valve positioner", "Rod position encoder",
    "Turbine speed governor", "Diesel generator controller", "Stack effluent sampler", "Spent fuel pool level gauge",
    "Seismic trip unit", "Condenser vacuum gauge", "Hydrogen recombiner controller", "Core exit thermocouple scanner",
)


def _crc8(data: bytes, poly: int, init: int, xorout: int, reflect: bool) -> int:
    """Bit-by-bit CRC-8, exactly as the Safety Officer's procedure words it."""
    reg = init
    for byte in data:
        reg ^= _REV[byte] if reflect else byte
        for _ in range(8):
            reg = ((reg << 1) ^ poly) & 0xFF if reg & 0x80 else (reg << 1) & 0xFF
    return (_REV[reg] if reflect else reg) ^ xorout


def _set_file(views, files, data: bytes) -> None:
    link = find_block(views, "HACKER", "capture")["data"]
    files[link["name"]] = data
    link["size"], link["sha256"] = len(data), hashlib.sha256(data).hexdigest()


def _parse(views, files) -> dict:
    """Everything the puzzle needs, from essential blocks and the capture text only."""
    try:
        crc = {e["key"]: e["value"] for e in find_block(views, "SAFETY_OFFICER", "crc")["data"]["entries"]}
        carrier = {e["key"]: e["value"] for e in find_block(views, "ENGINEER", "carrier")["data"]["entries"]}["Message carrier"]
        key = next(c["value"] for c in find_block(views, "OPERATOR", "keypanel")["data"]["controls"] if c["id"] == "key")
        return {
            "layout": {r[0]: (r[1], r[2]) for r in find_block(views, "SAFETY_OFFICER", "layout")["data"]["rows"]},
            "house": {
                "poly": int(crc["Polynomial"], 16),
                "init": int(crc["Start value"], 16),
                "xorout": int(crc["Final XOR"], 16),
                "reflect": {_MSB: False, _LSB: True}[crc["Bit order"]],
            },
            "device_id": {r[1]: int(r[0], 16) for r in find_block(views, "ENGINEER", "devices")["data"]["rows"]}[carrier],
            "key": bytes.fromhex(key),
            "data": parse_hexdump(files[find_block(views, "HACKER", "capture")["data"]["name"]].decode("ascii")),
        }
    except (KeyError, IndexError, ValueError, StopIteration) as e:
        raise Unsolvable(f"unreadable instance: {e!r}") from None


def _packets(p: dict) -> list[bytes]:
    try:
        size = p["layout"]["CRC"][0] + 1
    except KeyError:
        raise Unsolvable("the layout has no CRC field") from None
    if not p["data"] or len(p["data"]) % size:
        raise Unsolvable("the capture is not a whole number of packets")
    return [p["data"][i : i + size] for i in range(0, len(p["data"]), size)]


def _bad(p: dict, crc: dict) -> list[int]:
    """0-based numbers of the packets whose stored CRC byte disagrees with the CRC of the bytes before it."""
    return [i for i, pkt in enumerate(_packets(p)) if _crc8(pkt[:-1], **crc) != pkt[-1]]


def _solve(p: dict, crc: dict) -> list[str]:
    bad = _bad(p, crc)
    if len(bad) != 1:
        raise Unsolvable(f"{len(bad)} packets fail the checksum")
    try:
        device_at, len_at = p["layout"]["DEVICE"][0], p["layout"]["LEN"][0]
        start, width = p["layout"]["PAYLOAD"]
    except KeyError:
        raise Unsolvable("the layout misses a field") from None
    carriers = [pkt for i, pkt in enumerate(_packets(p)) if i != bad[0] and pkt[device_at] == p["device_id"]]
    if len(carriers) != 1 or not p["key"]:
        raise Unsolvable("no single intact packet from the message carrier")
    pkt = carriers[0]
    if not 0 < pkt[len_at] <= width:
        raise Unsolvable("LEN does not fit the payload field")
    text = bytes(pkt[start + k] ^ p["key"][k % len(p["key"])] for k in range(pkt[len_at]))
    if not all(0x21 <= c < 0x7F for c in text):
        raise Unsolvable("the decoded message is not printable")
    return [str(bad[0] + 1), text.decode("ascii")]


class PacketForensics(Template):
    id = "packet_forensics"
    concept = "CRC checksums with non-standard parameters, fixed-layout binary parsing and XOR decoding"
    titles = {"reactor": "Packet Forensics", "cs": "Checksums and Bit Operations"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_packets", "packets", 4, 4, 7, 4, 8),
                ParamSpec("payload_bytes", "payload field bytes", 10, 10, 14, 10, 16),
            )
        return (
            ParamSpec("n_packets", "packets", 5, 5, 10, 4, 12),
            ParamSpec("payload_bytes", "payload field bytes", 10, 10, 16, 10, 20),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 1.2 + 0.45 * params["n_packets"] + 0.15 * params["payload_bytes"]
        return 2.2 + 0.6 * params["n_packets"] + 0.3 * params["payload_bytes"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n, width = params["n_packets"], params["payload_bytes"]
        device_at, seq_at, len_at = shuffled(rng, (1, 2, 3))
        size = _HEADER + width + 1
        crc = {"poly": pick(rng, _POLYS), "init": int(rng.integers(1, 256)), "xorout": int(rng.integers(256)), "reflect": bool(rng.integers(2))}
        key = bytes(int(x) for x in rng.integers(0x80, 0x100, size=2 + int(rng.integers(3))))
        names = sample(rng, _DEVICES, n + 2)
        dev_ids = sample(rng, range(0x10, 0xF0), n + 2)
        messages: list[str] = []
        while len(messages) < n:
            word = token(rng, 6 + int(rng.integers(5)))
            if word not in messages:
                messages.append(word)
        carrier, corrupted = sample(rng, range(n), 2)
        sync = pick(rng, (0x7E, 0xAA, 0x55, 0xC3))
        seq = int(rng.integers(0, 200))

        packets = []
        for i in range(n):
            pkt = bytearray(int(x) for x in rng.integers(256, size=size))  # random padding after the message
            pkt[0], pkt[device_at], pkt[seq_at], pkt[len_at] = sync, dev_ids[i], seq + i, len(messages[i])
            for k, ch in enumerate(messages[i].encode("ascii")):
                pkt[_HEADER + k] = ch ^ key[k % len(key)]
            pkt[-1] = _crc8(bytes(pkt[:-1]), **crc)
            packets.append(pkt)
        # One flipped bit somewhere in the payload field or the CRC byte of one packet that is not the carrier's.
        packets[corrupted][_HEADER + int(rng.integers(width + 1))] ^= 1 << int(rng.integers(8))
        capture = FileSpec(_FILE, hexdump_text(b"".join(packets)).encode("ascii"), "text/plain", ["HACKER"])

        listed = sorted(range(n + 2), key=lambda i: dev_ids[i])
        views = {
            "SAFETY_OFFICER": [
                B.table(
                    "layout", "Safety bus packet layout",
                    ["Field", "Offset (bytes)", "Length (bytes)"],
                    [["SYNC", 0, 1]]
                    + sorted([["DEVICE", device_at, 1], ["SEQ", seq_at, 1], ["LEN", len_at, 1]], key=lambda r: r[1])
                    + [["PAYLOAD", _HEADER, width], ["CRC", _HEADER + width, 1]],
                ),
                B.keyvalue(
                    "crc", "Safety bus checksum parameters",
                    [
                        ("Width (bits)", 8),
                        ("Polynomial", f"0x{crc['poly']:02X}"),
                        ("Start value", f"0x{crc['init']:02X}"),
                        ("Final XOR", f"0x{crc['xorout']:02X}"),
                        ("Bit order", _LSB if crc["reflect"] else _MSB),
                    ],
                ),
                B.text(
                    "crcrule", "Checksum procedure",
                    "Every packet has the same length and the capture numbers them from 1 in arrival order. The CRC byte protects every "
                    "byte of its packet before it, SYNC included. Compute it with an 8-bit register that starts at the Start value. For "
                    "each protected byte in order: if the bit order is LSB FIRST, reverse the 8 bits of the byte; XOR the byte into the "
                    "register; then 8 times: shift the register left by one bit, keep the low 8 bits, and if the bit shifted out was 1, "
                    "XOR the register with the Polynomial (its x^8 term is implied). After the last byte, if the bit order is LSB FIRST "
                    "reverse the 8 bits of the register; finally XOR it with the Final XOR. A packet is intact when the result equals its "
                    "CRC byte. LEN is the number of message bytes at the start of PAYLOAD; the rest of the field is padding.",
                ),
            ] + ([] if profile == "gentle" else [
                B.keyvalue(
                    "legacy", "Retired serial link (removed at the bus upgrade)",
                    [("Checksum", "CRC-8"), ("Polynomial", "0x07"), ("Start value", "0x00"), ("Final XOR", "0x00")],
                    tier="supplemental",
                ),
                B.text("general", "Bus maintenance precautions", "Never hot-plug a bus tap. Report any device that stops answering polls.", tier="supplemental"),
            ]),
            "ENGINEER": [
                B.table(
                    "devices", "Safety bus device register",
                    ["Device id", "Device", "Cabinet"],
                    [[f"0x{dev_ids[i]:02X}", names[i], f"C{int(rng.integers(1, 30)):02d}"] for i in listed],
                ),
                B.keyvalue("carrier", "Shutdown code routing", [("Message carrier", names[carrier])]),
                B.text(
                    "devnote", "Device register notes",
                    "The DEVICE byte of a packet is the id of the device that sent it. Each device sends one packet per poll cycle. "
                    "Only the message carrier's packet holds the shutdown code; every other payload is routine telemetry.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "firmware", "Device firmware audit",
                    ["Device", "Firmware", "Days since update"],
                    [[names[i], f"v{int(rng.integers(1, 6))}.{int(rng.integers(0, 10))}", int(rng.integers(5, 900))] for i in listed],
                    tier="supplemental",
                ),
            ]),
            "OPERATOR": [
                B.panel(
                    "keypanel", "Bus scrambler panel",
                    [
                        {"id": "key", "label": "Scrambler key (hex bytes)", "type": "readout", "value": key.hex(" ").upper()},
                        {"id": "scrambler", "label": "Scrambler enabled", "type": "switch", "value": True},
                    ],
                ),
                B.text(
                    "keynote", "Scrambler notes",
                    "Only the PAYLOAD field is scrambled. Payload byte k, counting from 0 at the first payload byte, is XORed with key "
                    "byte k modulo the key length; the key repeats. XOR again with the same key to read the bytes as ASCII text.",
                ),
                B.keyvalue(
                    "linkstats", "Bus link statistics",
                    [("Poll cycle (ms)", int(rng.integers(50, 500))), ("Bus load (%)", int(rng.integers(5, 60))), ("Termination", "OK")],
                    tier="supplemental",
                ),
            ],
            "HACKER": [
                B.file_link("capture", "Safety bus capture (hexdump)", capture),
                B.text(
                    "capnote", "Capture notes",
                    "One poll cycle, packets back to back with no gaps, in arrival order. Each dump line is an 8-digit hex offset "
                    "followed by up to 16 bytes in hex. Packets do not line up with the dump rows.",
                ),
            ] + ([] if profile == "gentle" else [
                B.log(
                    "tap", "Bus tap session log",
                    [f"{int(t):04d} {pick(rng, ('TAP ARMED', 'TRIGGER', 'BUFFER FLUSH', 'CLOCK SYNC'))}" for t in sorted(sample(rng, range(100, 2400), 4))],
                    tier="supplemental",
                ),
                B.keyvalue("tapinfo", "Bus tap status", [("Bit rate (kbit/s)", pick(rng, (125, 250, 500))), ("Dropped frames", 0)], tier="supplemental"),
            ]),
        }
        steps = [
            Step("s1", "Number of the packet whose checksum fails, counting the first packet of the capture as 1 (format: 4).", {"kind": "int"}, str(corrupted + 1)),
            Step("s2", "The message in the carrier device's packet after XOR decoding: LEN uppercase letters, no spaces (format: QWERTZ).", {"kind": "string"}, messages[carrier]),
        ]
        hints = (
            "The capture is only bytes until someone says where a packet starts and ends. Cut it into packets with the Safety Officer's "
            "layout before checking anything.",
            "Recompute the checksum of every packet with the exact parameters on the Safety Officer's sheet and compare it with the "
            "stored CRC byte: exactly one packet disagrees. Then find the packet whose DEVICE byte is the id of the Engineer's carrier.",
            "This is a CRC-8 with a non-standard polynomial, start value, final XOR and bit order, computed bit by bit; the message is "
            "the first LEN payload bytes of the carrier's packet XORed with the Operator's repeating key.",
        )
        misleading = "The bus uses the standard CRC-8: polynomial 0x07, start value 0x00, no final XOR. Any packet that fails it is the corrupted one."
        return BuiltInstance(views, steps, hints, misleading, files=[capture], planted={"corrupted": corrupted, "carrier": carrier})

    def solve_from_views(self, views, files, fragments=None):
        p = _parse(views, files)
        return _solve(p, p["house"])

    def textbook_answer(self, views, files, fragments=None):
        return _solve(_parse(views, files), _STANDARD)

    def _candidates(self, built, files):
        """(param, mutate) candidates per role; ``perturbations`` keeps the first that changes the answer."""
        p = _parse(built.views, files)
        packets = _packets(p)
        bad = _bad(p, p["house"])
        names = [r[1] for r in find_block(built.views, "ENGINEER", "devices")["data"]["rows"]]
        carrier = find_block(built.views, "ENGINEER", "carrier")["data"]["entries"][0]["value"]

        def swap_packets(i, j):
            order = list(packets)
            order[i], order[j] = order[j], order[i]
            data = hexdump_text(b"".join(order)).encode("ascii")
            return lambda v, f: _set_file(v, f, data)

        def set_crc(key, value):
            def mutate(v, f):
                next(e for e in find_block(v, "SAFETY_OFFICER", "crc")["data"]["entries"] if e["key"] == key)["value"] = value
            return mutate

        def set_carrier(name):
            def mutate(v, f):
                find_block(v, "ENGINEER", "carrier")["data"]["entries"][0]["value"] = name
            return mutate

        def set_key(value):
            def mutate(v, f):
                next(c for c in find_block(v, "OPERATOR", "keypanel")["data"]["controls"] if c["id"] == "key")["value"] = value
            return mutate

        yield "HACKER", [("capture.packet_order", swap_packets(i, j)) for i in bad[:1] for j in range(len(packets)) if j != i]
        yield "SAFETY_OFFICER", [
            ("crc.start_value", set_crc("Start value", f"0x{p['house']['init'] ^ 0x01:02X}")),
            ("crc.polynomial", set_crc("Polynomial", f"0x{p['house']['poly'] ^ 0x06:02X}")),
        ]
        yield "ENGINEER", [("carrier.device", set_carrier(x)) for x in names if x != carrier]
        yield "OPERATOR", [("keypanel.key", set_key(bytes([p["key"][0] ^ 0x01, *p["key"][1:]]).hex(" ").upper()))]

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
        # Unique by construction: exactly one packet fails the house CRC and exactly one intact packet is the carrier's.
        if _bad(p, p["house"]) != [built.planted["corrupted"]]:
            errs.append("not exactly the planted packet fails the house CRC")
        try:
            if self.solve_from_views(built.views, files) != built.answers:
                errs.append("the solver disagrees with the planted answer")
        except Unsolvable as e:
            errs.append(str(e))
        try:
            if self.textbook_answer(built.views, files) == built.answers:
                errs.append("the standard CRC-8 gives the same answer")
        except Unsolvable:
            pass
        shown = json.dumps([built.views, built.hints, built.misleading_hint, [s.prompt for s in built.steps]]).lower()
        if built.answers[1].lower() in shown:
            errs.append("the message appears in a shown string")
        if len(self.perturbations(built)) < 4:
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = PacketForensics()
