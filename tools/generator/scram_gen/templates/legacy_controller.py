"""Legacy Controller (Virtual Machine).

HACKER holds the program listing (mnemonics drawn per team from pools of familiar-looking names),
OPERATOR the register values at power-on, ENGINEER the memory constants the program reads,
SAFETY_OFFICER the instruction manual (the quirk): what each mnemonic does on THIS controller, the
word size, and two of three non-standard semantics (subtract computes b - a, the shift rotates,
jump-if-zero jumps when NOT zero). The answer is the final value of one register. The textbook answer
runs the same program with the conventional meaning of those instructions.

The program is a counted loop: the loop instruction only ever decrements its own counter register and
the conditional jump only jumps forward, so it halts under either semantics.
"""

from __future__ import annotations

import copy
import re

from .. import blocks as B
from ..helpers import pick, sample, shuffled
from ..registry import ParamSpec
from ..template import BuiltInstance, Perturbation, Step, Template, Unsolvable, find_block

_MNEMONICS = {
    "ldm": ("LDM", "FETCH", "RDM", "LOAD"),
    "add": ("ADD", "SUM", "ACC", "PLUS"),
    "sub": ("SUB", "DIF", "SBT", "MINUS"),
    "xor": ("XOR", "EOR", "XRA", "TOG"),
    "shl": ("SHL", "LSL", "SLA", "SHFT"),
    "jz": ("JZ", "BZ", "JEZ", "BEQZ"),
    "djnz": ("DJNZ", "LOOP", "DBNZ", "DECJ"),
    "hlt": ("HLT", "HALT", "STOP", "END"),
}
_OPERANDS = {"ldm": "a, [m]", "add": "a, b", "sub": "a, b", "xor": "a, b", "shl": "a, #n", "jz": "a, @t", "djnz": "a, @t", "hlt": "(none)"}
# Effect text of the manual -> what the machine does. The solver reads semantics from these strings only.
_EFFECTS = {
    "ldm": "a = contents of memory cell m",
    "add": "a = a + b",
    "sub": "a = a - b",
    "sub_rev": "a = b - a",
    "xor": "a = a XOR b (bit by bit)",
    "shl": "shift a left by n bits; bits pushed out of the word are lost",
    "rol": "rotate a left by n bits; bits pushed out at the top re-enter at the bottom",
    "jz": "go to line t if a is zero, otherwise continue",
    "jnz": "go to line t if a is NOT zero, otherwise continue",
    "djnz": "a = a - 1, then go to line t if a is not zero",
    "hlt": "stop; the registers keep their values",
}
_BY_EFFECT = {text: op for op, text in _EFFECTS.items()}
_QUIRKS = {"sub": "sub_rev", "shl": "rol", "jz": "jnz"}  # standard -> house variant
_CONVENTIONAL = {house: std for std, house in _QUIRKS.items()}
_TOGGLE = {**_QUIRKS, **_CONVENTIONAL}
_LINE = re.compile(r"^(\d+)\s+(\S+)\s*(.*)$")
_MAX_STEPS = 5000


def _parse(views):
    """Program, semantics, registers and memory, from essential blocks only."""
    try:
        manual = {str(r[0]): _BY_EFFECT[r[2]] for r in find_block(views, "SAFETY_OFFICER", "manual")["data"]["rows"]}
        machine = {e["key"]: e["value"] for e in find_block(views, "SAFETY_OFFICER", "machine")["data"]["entries"]}
        bits, output = int(machine["Word size (bits)"]), str(machine["Output register"])
        regs = {c["label"]: int(c["value"]) for c in find_block(views, "OPERATOR", "registers")["data"]["controls"]}
        memory = {str(r[0]): int(r[2]) for r in find_block(views, "ENGINEER", "memmap")["data"]["rows"]}
    except (KeyError, ValueError, TypeError) as e:
        raise Unsolvable(f"malformed data: {e}") from None
    program = []
    for i, line in enumerate(find_block(views, "HACKER", "listing")["data"]["source"].splitlines()):
        m = _LINE.match(line.strip())
        if not m or int(m.group(1)) != i:
            raise Unsolvable(f"listing line {i} is malformed")
        program.append((m.group(2), [p.strip() for p in m.group(3).split(",") if p.strip()]))
    if not 1 <= bits <= 16:
        raise Unsolvable("unsupported word size")
    return program, manual, bits, regs, memory, output


def _run(program, manual, bits, regs, memory) -> tuple[dict[str, int], int]:
    """Fetch, decode, execute. Returns the final registers and the number of executed instructions."""
    mask = (1 << bits) - 1
    regs = {r: v & mask for r, v in regs.items()}
    pc = steps = 0
    try:
        while True:
            if steps >= _MAX_STEPS or not 0 <= pc < len(program):
                raise Unsolvable("the program does not halt")
            steps += 1
            mnemonic, args = program[pc]
            op = manual[mnemonic]
            pc += 1
            if op == "hlt":
                return regs, steps
            a = args[0]
            if op == "ldm":
                regs[a] = memory[args[1].strip("[]")] & mask
            elif op == "add":
                regs[a] = (regs[a] + regs[args[1]]) & mask
            elif op == "sub":
                regs[a] = (regs[a] - regs[args[1]]) & mask
            elif op == "sub_rev":
                regs[a] = (regs[args[1]] - regs[a]) & mask
            elif op == "xor":
                regs[a] = regs[a] ^ regs[args[1]]
            elif op in ("shl", "rol"):
                n = int(args[1].lstrip("#"))
                if op == "rol":
                    n %= bits
                    regs[a] = ((regs[a] << n) | (regs[a] >> (bits - n))) & mask
                else:
                    regs[a] = (regs[a] << n) & mask
            elif op in ("jz", "jnz"):
                if (regs[a] == 0) == (op == "jz"):
                    pc = int(args[1].lstrip("@"))
            elif op == "djnz":
                regs[a] = (regs[a] - 1) & mask
                if regs[a] != 0:
                    pc = int(args[1].lstrip("@"))
    except (KeyError, IndexError, ValueError) as e:
        raise Unsolvable(f"cannot execute line {pc - 1}: {e}") from None


class LegacyController(Template):
    id = "legacy_controller"
    concept = "Fetch-decode-execute simulation of a register machine with custom instruction semantics"
    titles = {"reactor": "Legacy Controller", "cs": "Virtual Machine"}

    def param_specs(self, profile="gentle"):
        if profile == "gentle":
            return (
                ParamSpec("n_body", "loop body instructions", 4, 4, 7, 4, 8),
                ParamSpec("n_iter", "loop iterations", 2, 2, 5, 2, 6),
            )
        return (
            ParamSpec("n_body", "loop body instructions", 6, 6, 12, 6, 14),
            ParamSpec("n_iter", "loop iterations", 3, 3, 8, 2, 9),
        )

    def cost(self, params, profile="gentle"):
        if profile == "gentle":
            return 0.8 + 0.45 * params["n_body"] + 0.45 * params["n_iter"]
        return 0.8 * params["n_body"] + 0.7 * params["n_iter"]

    def build(self, params, rng, variant_k, fragments=None, profile="gentle"):
        n_body, n_iter = params["n_body"], params["n_iter"]
        bits = pick(rng, (8, 10, 12))
        top = 1 << bits
        names = {op: pick(rng, pool) for op, pool in _MNEMONICS.items()}
        house = set(sample(rng, sorted(_QUIRKS), 2))  # the two instructions with non-standard semantics
        effect = {op: _EFFECTS[_QUIRKS[op] if op in house else op] for op in _MNEMONICS}
        ra, rb, rc, rd = (f"R{i}" for i in shuffled(rng, range(4)))  # accumulator, scratch, loop counter, second accumulator
        addrs = [f"0x{v:02X}" for v in sorted(sample(rng, range(0x40, 0xA0), 6))]
        m1, m2 = sample(rng, addrs, 2)

        def two(op, dst=None):
            dst = dst or pick(rng, (ra, rb, rd))
            return (op, f"{dst}, {pick(rng, [r for r in (ra, rb, rd) if r != dst])}")

        body_ops = shuffled(rng, ["sub", "shl", "jz"] + [pick(rng, ("add", "sub", "xor", "shl", "add", "xor")) for _ in range(n_body - 3)])
        if body_ops[-1] == "jz":  # a jump from the last body line would be a no-op
            body_ops[0], body_ops[-1] = body_ops[-1], body_ops[0]
        first = 2  # line of the first body instruction
        lines = [("ldm", f"{rb}, [{m1}]"), two(pick(rng, ("add", "xor")), rd)]
        for i, op in enumerate(body_ops):
            if op == "jz":
                target = first + min(i + 2 + int(rng.integers(2)), n_body)
                lines.append((op, f"{pick(rng, (ra, rb, rd))}, @{target:02d}"))
            elif op == "shl":
                lines.append((op, f"{pick(rng, (ra, rb, rd))}, #{int(rng.integers(1, 4))}"))
            else:
                lines.append(two(op))
        lines.append(("djnz", f"{rc}, @{first:02d}"))
        lines += [("ldm", f"{rb}, [{m2}]"), (pick(rng, ("add", "xor", "sub")), f"{ra}, {rb}"), (pick(rng, ("add", "xor")), f"{ra}, {rd}"), ("hlt", "")]
        source = "\n".join(f"{i:02d}  {names[op]:<5} {args}".rstrip() for i, (op, args) in enumerate(lines))

        regs = {ra: int(rng.integers(1, top)), rb: int(rng.integers(1, top)), rc: n_iter, rd: int(rng.integers(1, top))}
        memory = {a: int(rng.integers(1, top)) for a in addrs}
        program = [(names[op], [p.strip() for p in args.split(",") if p.strip()]) for op, args in lines]
        manual = {names[op]: _BY_EFFECT[effect[op]] for op in _MNEMONICS}
        final, n_steps = _run(program, manual, bits, regs, memory)

        labels = shuffled(rng, ("CAL_K1", "CAL_K2", "TRIP_LO", "TRIP_HI", "SEED_A", "SEED_B", "GAIN_P", "BIAS_T"))
        other = shuffled(rng, sorted(_MNEMONICS))[:4]
        views = {
            "HACKER": [
                B.code("listing", "Controller ROM listing (recovered)", "asm", source),
                B.text(
                    "listnote", "ROM listing notes",
                    "One instruction per line; the number at the start of a line is its line number. Execution starts at line 00 and "
                    "moves to the next line unless an instruction sends it elsewhere. R0 to R3 are the four registers. "
                    "The mnemonics are this plant's own dialect: do not guess what they do.",
                ),
            ] + ([] if profile == "gentle" else [
                B.code(
                    "oldrom", "ROM fragment from a scrapped spare board", "asm",
                    "\n".join(f"{i:02d}  {names[op]:<5} {'R0, R1' if _OPERANDS[op] == 'a, b' else ''}".rstrip() for i, op in enumerate(other)),
                    tier="supplemental",
                ),
                B.keyvalue("romdump", "ROM reader status", [("Checksum", f"{int(rng.integers(0x1000, 0xFFFF)):04X}h"), ("Read errors", 0)], tier="supplemental"),
            ]),
            "OPERATOR": [
                B.panel("registers", "Controller register display", [{"id": r.lower(), "label": r, "type": "readout", "value": regs[r]} for r in sorted(regs)]),
                B.text(
                    "regnote", "Register display note",
                    "The display shows the value latched in each register at power-on, before line 00 runs, in decimal. "
                    "It does not update while the controller is running.",
                ),
                B.panel(
                    "ctrlpanel", "Controller cabinet panel",
                    [
                        {"id": "power", "label": "Cabinet power", "type": "indicator", "value": "ON"},
                        {"id": "clock", "label": "Clock", "type": "readout", "value": int(rng.integers(40, 200)), "unit": "kHz"},
                        {"id": "runstop", "label": "Run", "type": "switch", "value": False},
                    ],
                    tier="supplemental",
                ),
            ],
            "ENGINEER": [
                B.table("memmap", "Controller memory map (constants)", ["Address", "Label", "Value"], [[a, labels[i], memory[a]] for i, a in enumerate(addrs)]),
                B.text(
                    "memnote", "Memory map note",
                    "These cells are read-only constants burned in at commissioning. Addresses are hexadecimal and written exactly as "
                    "the program refers to them, in square brackets; values are decimal.",
                ),
            ] + ([] if profile == "gentle" else [
                B.table(
                    "boards", "Controller board inventory",
                    ["Slot", "Board", "Revision"],
                    [[i + 1, b, pick(rng, ("A", "B", "C"))] for i, b in enumerate(("CPU", "ROM", "Analog in", "Relay out"))],
                    tier="supplemental",
                ),
            ]),
            "SAFETY_OFFICER": [
                B.table(
                    "manual", "Controller instruction manual",
                    ["Mnemonic", "Operands", "Effect"],
                    [[names[op], _OPERANDS[op], effect[op]] for op in sorted(_MNEMONICS, key=lambda op: names[op])],
                ),
                B.keyvalue("machine", "Controller word format", [("Word size (bits)", bits), ("Output register", ra)]),
                B.text(
                    "manualnote", "Instruction manual notes",
                    "In the operand column a and b are registers, [m] is a memory cell, #n is a literal number and @t is a line number. "
                    "Registers hold unsigned words of the stated size, and every result wraps around it: it is reduced modulo 2 to the "
                    "power of the word size, so counting below zero wraps to the top of the range. "
                    "When the controller stops, the output register drives the trip relay: its value is the one that matters. "
                    "This controller predates the usual conventions: an instruction does exactly what its Effect says, whatever its name suggests.",
                ),
            ] + ([] if profile == "gentle" else [
                B.text("ctrlsafety", "Controller precautions", "Never hot-swap the ROM board. Log every restart of the controller in the shift book.", tier="supplemental"),
            ]),
        }
        steps = [
            Step(
                "s1",
                f"Value of register {ra} when the controller stops, as a whole number in decimal (format: 417).",
                {"kind": "int"},
                str(final[ra]),
            )
        ]
        hints = (
            "The listing is useless without three other things: the register values at power-on, the memory constants it reads, "
            "and what each mnemonic really does on this controller.",
            "Write a tiny interpreter: registers from the Operator, memory cells from the Engineer, one handler per mnemonic taken "
            "from the Safety Officer's manual, and wrap every result to the word size.",
            "Do not trust the mnemonic names. Some instructions here do not behave as on common processors: implement each effect "
            "exactly as the manual words it, then run the loop until the stop instruction.",
        )
        misleading = (
            "The mnemonics are standard: subtract is destination minus source, a shift drops the bits that fall off, "
            "and jump-if-zero jumps on zero. Simulate with those."
        )
        return BuiltInstance(views, steps, hints, misleading, planted={"steps": n_steps, "lines": len(lines)})

    def _final(self, views, conventional: bool) -> str:
        program, manual, bits, regs, memory, output = _parse(views)
        if conventional:
            manual = {m: _CONVENTIONAL.get(op, op) for m, op in manual.items()}
        final, _ = _run(program, manual, bits, regs, memory)
        if output not in final:
            raise Unsolvable(f"unknown output register {output}")
        return str(final[output])

    def solve_from_views(self, views, files, fragments=None):
        return [self._final(views, False)]

    def textbook_answer(self, views, files, fragments=None):
        return [self._final(views, True)]

    def _candidates(self, built):
        """(role, [(param, mutate)]) groups; ``perturbations`` keeps the first candidate of a group that changes the answer."""
        program, manual, _, regs, memory, _ = _parse(built.views)
        rows = find_block(built.views, "SAFETY_OFFICER", "manual")["data"]["rows"]

        def edit_line(i, operands):
            def mutate(v, f):
                d = find_block(v, "HACKER", "listing")["data"]
                src = d["source"].splitlines()
                src[i] = f"{i:02d}  {program[i][0]:<5} {operands}"
                d["source"] = "\n".join(src)
            return mutate

        def bump_register(i):
            def mutate(v, f):
                find_block(v, "OPERATOR", "registers")["data"]["controls"][i]["value"] += 1
            return mutate

        def bump_memory(i):
            def mutate(v, f):
                find_block(v, "ENGINEER", "memmap")["data"]["rows"][i][2] += 1
            return mutate

        def toggle_effect(i):
            def mutate(v, f):
                r = find_block(v, "SAFETY_OFFICER", "manual")["data"]["rows"][i]
                r[2] = _EFFECTS[_TOGGLE[_BY_EFFECT[r[2]]]]
            return mutate

        def bump_bits(v, f):
            find_block(v, "SAFETY_OFFICER", "machine")["data"]["entries"][0]["value"] += 1

        edits = []
        for i, (mnemonic, args) in enumerate(program):
            op = manual[mnemonic]
            if op in ("add", "sub", "sub_rev", "xor"):
                edits.append(("listing.operands", edit_line(i, f"{args[1]}, {args[0]}")))
            elif op in ("shl", "rol"):
                edits.append(("listing.shift", edit_line(i, f"{args[0]}, #{int(args[1].lstrip('#')) % 3 + 1}")))
        yield "HACKER", edits
        yield "OPERATOR", [("registers.value", bump_register(i)) for i in range(len(regs))]
        yield "ENGINEER", [("memmap.value", bump_memory(i)) for i in range(len(memory))]
        yield "SAFETY_OFFICER", [("manual.effect", toggle_effect(i)) for i, r in enumerate(rows) if _BY_EFFECT[r[2]] in _TOGGLE]
        yield "SAFETY_OFFICER", [("machine.word_size", bump_bits)]

    def perturbations(self, built):
        canonical = built.answers
        out = []
        for role, candidates in self._candidates(built):
            for param, mutate in candidates:
                views = copy.deepcopy(built.views)
                mutate(views, {})
                try:
                    changed = self.solve_from_views(views, {}) != canonical
                except Unsolvable:
                    changed = True
                if changed:
                    out.append(Perturbation(param, role, mutate))
                    break
        return out

    def guard_instance(self, built):
        # A deterministic machine that halts has exactly one final state, so the answer is unique.
        errs = []
        try:
            if self.solve_from_views(built.views, {}) != built.answers:
                errs.append("the views do not reproduce the planted run")
        except Unsolvable as e:
            return [str(e)]
        if not 12 <= built.planted["lines"] <= 30 or built.planted["steps"] > 400:
            errs.append("the program is too long to trace")
        try:
            if self.textbook_answer(built.views, {}) == built.answers:
                errs.append("the house semantics never matter")
        except Unsolvable:
            pass
        if {p.role for p in self.perturbations(built)} != set(self.roles_used):
            errs.append("some role's data cannot change the answer")
        return errs


TEMPLATE = LegacyController()
