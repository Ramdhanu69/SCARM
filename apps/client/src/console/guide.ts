// Briefing copy for the console: what each role does in each puzzle type, and who holds the rest.
// `room:view` does not carry the pack's templateId, so the type is derived from the puzzle title
// (the server sends "<reactor name> (<CS name>)", fixed per template) with block ids as a fallback.
import type { Role } from '@scram/shared';

export type TemplateId =
  | 'control_rods'
  | 'coolant_network'
  | 'pump_standoff'
  | 'power_budget'
  | 'breaker_panel'
  | 'incident_db'
  | 'packet_forensics'
  | 'door_lock'
  | 'sensor_drift'
  | 'legacy_controller'
  | 'meta_taps'
  | 'meta_cipher'
  | 'meta_lookup'
  // The easy zones (the first two zones every team plays).
  | 'gauge_check'
  | 'rod_order'
  | 'power_cut'
  | 'pump_circle'
  | 'door_state'
  | 'alarm_count'
  | 'meta_key_join'
  | 'meta_key_swap';

export const ROLE_NAME: Record<Role, string> = {
  ENGINEER: 'Engineer',
  OPERATOR: 'Operator',
  SAFETY_OFFICER: 'Safety Officer',
  HACKER: 'Hacker',
};

const TITLE_START: [string, TemplateId][] = [
  ['control rods', 'control_rods'],
  ['coolant network', 'coolant_network'],
  ['pump standoff', 'pump_standoff'],
  ['power budget', 'power_budget'],
  ['breaker panel', 'breaker_panel'],
  ['incident database', 'incident_db'],
  ['packet forensics', 'packet_forensics'],
  ['door lock', 'door_lock'],
  ['sensor drift', 'sensor_drift'],
  ['legacy controller', 'legacy_controller'],
  ['zone key assembly', 'meta_taps'],
  ['zone key cipher', 'meta_cipher'],
  ['zone key ledger', 'meta_lookup'],
  ['gauge check', 'gauge_check'],
  ['rod order', 'rod_order'],
  ['power cut', 'power_cut'],
  ['pump circle', 'pump_circle'],
  ['door log', 'door_state'],
  ['alarm count', 'alarm_count'],
  ['zone key join', 'meta_key_join'],
  ['zone key swap', 'meta_key_swap'],
];

/** Block id suffixes (the part after "instanceId:") that only one template uses. */
const BLOCK_SUFFIX: Record<string, TemplateId> = {
  drawing: 'control_rods', rods: 'control_rods', interlock: 'control_rods', tiebreak: 'control_rods',
  topology: 'coolant_network', valves: 'coolant_network', sensorfile: 'coolant_network', lockout: 'coolant_network',
  ownership: 'pump_standoff', controllers: 'pump_standoff', lockmgr: 'pump_standoff', victimrule: 'pump_standoff',
  loads: 'power_budget', criticality: 'power_budget', modfile: 'power_budget', limits: 'power_budget',
  wiremap: 'breaker_panel', gates: 'breaker_panel', cnf: 'breaker_panel', lockouts: 'breaker_panel',
  zonemap: 'incident_db', trip: 'incident_db', dump: 'incident_db', inquiry: 'incident_db',
  devices: 'packet_forensics', keypanel: 'packet_forensics', capture: 'packet_forensics', crc: 'packet_forensics',
  latches: 'door_lock', keypad: 'door_lock', keytap: 'door_lock', transitions: 'door_lock',
  calibration: 'sensor_drift', reference: 'sensor_drift', trend: 'sensor_drift', driftrule: 'sensor_drift',
  memmap: 'legacy_controller', registers: 'legacy_controller', listing: 'legacy_controller', manual: 'legacy_controller',
  taps: 'meta_taps', house: 'meta_taps',
  alphabet: 'meta_cipher', keyword: 'meta_cipher',
  codes: 'meta_lookup', weights: 'meta_lookup',
  gaugelimits: 'gauge_check', rodcodes: 'rod_order', loadcodes: 'power_cut', restartcodes: 'pump_circle',
  doorcodes: 'door_state', countcodes: 'alarm_count', end: 'meta_key_join', swap: 'meta_key_swap',
};

export function templateOf(title: string | null | undefined, blockIds: string[] = []): TemplateId | null {
  const t = (title ?? '').trim().toLowerCase();
  if (t) for (const [start, id] of TITLE_START) if (t.startsWith(start)) return id;
  for (const id of blockIds) {
    const hit = BLOCK_SUFFIX[id.slice(id.lastIndexOf(':') + 1)];
    if (hit) return hit;
  }
  return null;
}

type Lines = [string, string, string];

interface RoleGuide {
  /** What this console holds, phrased to follow "<Role> has ...". */
  holds: string;
  job: Lines;
}

interface Guide {
  goal: string;
  /** Null for zone metas: there the pieces go to different consoles in every pack. */
  roles: Record<Role, RoleGuide> | null;
}

const META_JOB: Lines = [
  'This puzzle uses the three fragments your team won in this zone. Fragments are in the item lists of the consoles (right side).',
  'The recipe is split up: each console shows only some of its steps. Read yours out and say which step it is.',
  'Do the steps in order, with the fragments in the listed order, then type the result.',
];

const META_TALK = 'The fragments and the recipe steps are spread over the consoles, and one console may have nothing for this puzzle. Ask everyone to read out their items and their steps.';

const GUIDES: Record<TemplateId, Guide> = {
  control_rods: {
    goal: 'Work out the order in which to insert the rods that are still withdrawn.',
    roles: {
      ENGINEER: {
        holds: 'the precedence drawing: which channel must go in before which',
        job: [
          'You have the precedence drawing. An arrow X -> Y means the rod in channel X goes in before the rod in channel Y.',
          "Read the arrows to the team. The drawing uses channel names; the Operator's table says which rod sits in which channel.",
          'Your drawing is out of date. Ask the Hacker which interlocks were added or revoked since.',
        ],
      },
      OPERATOR: {
        holds: 'the rod table: rod id, channel, bank, worth, and which rods are still withdrawn',
        job: [
          'You have the rod table: rod id, channel, bank, worth and state.',
          'Only WITHDRAWN rods go in the answer. Tell the team which those are, with their channel, bank and worth.',
          'The answer uses the rod ids from your table, so you are the best one to enter it.',
        ],
      },
      HACKER: {
        holds: 'the live interlock log: precedences added and revoked after the drawing',
        job: [
          'You have the live interlock log.',
          'Read out every INTERLOCK ADD and INTERLOCK REVOKE in time order. Other lines are noise.',
          "Your changes overrule the Engineer's drawing, including revoking arrows that are on it.",
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the tie-break rule: which rod goes first when several are free',
        job: [
          'You have the insertion procedure and the tie-break rule.',
          'When several rods are free at once, your rule picks the next one: bank priority first, then worth.',
          "Ask the Operator for each free rod's bank and worth, and call out which rod goes next.",
        ],
      },
    },
  },
  coolant_network: {
    goal: 'Find the largest coolant flow from the source to the sink, then the pipes that form the bottleneck.',
    roles: {
      ENGINEER: {
        holds: 'the piping drawing: which pipe joins which junctions, plus the source and the sink',
        job: [
          'You have the piping drawing and the source and sink junctions.',
          'Describe the routes from the source to the sink, pipe by pipe. Arrows are one-way.',
          'Your drawing has no capacities. Get them from the Operator, corrected by the Hacker and the Safety Officer.',
        ],
      },
      OPERATOR: {
        holds: 'the valve table: the rated capacity of every pipe',
        job: [
          'You have the valve table: the rated capacity of every pipe in L/s.',
          'Read out capacities as the Engineer names pipes.',
          'Your numbers can be stale: the Hacker has measured values and the Safety Officer has closed pipes.',
        ],
      },
      HACKER: {
        holds: 'the flow sensor file: measured capacities that replace the rated ones',
        job: [
          'You have the flow sensor export (a CSV file to download).',
          "For every pipe in the file, the measured value replaces the Operator's rated capacity. Tell the team those pipes and values.",
          "Pipes that are not in your file keep the Operator's number.",
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the lockout list of closed pipes and the definition of the bottleneck',
        job: [
          'You have the active lockout list and the rule for the bottleneck.',
          'A locked-out pipe carries no flow at all. Tell the team which pipes are locked out.',
          'Explain the bottleneck (the minimum cut) for the second answer. A locked-out pipe is never part of it.',
        ],
      },
    },
  },
  pump_standoff: {
    goal: 'Find the pump controllers stuck waiting on each other in a circle, and list which to abort, in order.',
    roles: {
      ENGINEER: {
        holds: 'the lock ownership table from shift start: which controller held which valve lock',
        job: [
          'You have the lock ownership table from the start of the shift.',
          'Tell the team who held which lock at the start.',
          "It is only a snapshot. The Hacker's log changes it: update it together, entry by entry.",
        ],
      },
      OPERATOR: {
        holds: 'the controller table: the priority number of every pump controller',
        job: [
          "You have the pump controller table with each controller's priority number.",
          'When the team finds controllers waiting in a circle, read out their priorities.',
          'The answer uses the controller ids from your table.',
        ],
      },
      HACKER: {
        holds: 'the lock manager log: every GRANT, RELEASE and WAIT since shift start',
        job: [
          'You have the lock manager log since shift start.',
          'Read out the GRANT, RELEASE and WAIT entries in time order. Lines without an action are noise.',
          'After the last entry, say who holds which lock and who is waiting for which lock.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the standoff procedure and the rule for which controller to abort first',
        job: [
          'You have the standoff procedure and the victim rule.',
          'Explain what a circular wait is. A controller that waits behind the circle is not part of it.',
          'While a circle remains, your rule names the one controller to abort next. Repeat until no circle is left.',
        ],
      },
    },
  },
  power_budget: {
    goal: 'Choose which subsystems stay powered so the total criticality is as high as the bus budget allows.',
    roles: {
      ENGINEER: {
        holds: 'the load survey: how many kW each subsystem draws',
        job: [
          'You have the load survey: the draw of every subsystem in kW.',
          'Read out each subsystem id and its draw.',
          'A subsystem is fully on or fully off. The Safety Officer says how draws are rounded and what the budget is.',
        ],
      },
      OPERATOR: {
        holds: 'the criticality table: the score of every subsystem',
        job: [
          'You have the criticality table: the score for keeping each subsystem powered.',
          'Read out each criticality. The total is the plain sum over the powered subsystems.',
          'Ask the Hacker first: the diagnostics file changes some of your scores.',
        ],
      },
      HACKER: {
        holds: 'the diagnostics file: corrections to add to the criticality scores',
        job: [
          'You have the live diagnostics export (a CSV file to download).',
          "Each row has a subsystem id and a delta. Tell the Operator to add that delta to the subsystem's criticality.",
          'This has to happen before anyone compares selections.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the bus budget, the rounding step and the standing orders (must run, locked out)',
        job: [
          'You have the bus budget, the breaker step and the standing orders.',
          'MUST RUN subsystems stay on and LOCKED OUT ones stay off. Tell the team which those are.',
          'Each powered draw is rounded UP to the breaker step before adding. The rounded total must fit the budget.',
        ],
      },
    },
  },
  breaker_panel: {
    goal: 'Find the one line-up of breakers (each closed or open) that satisfies every rule.',
    roles: {
      ENGINEER: {
        holds: 'the wiring schedule: breaker, sense wire, harness, solver variable and report position',
        job: [
          'You have the wiring schedule that links each breaker to its sense wire, harness, solver variable and report position.',
          'You translate for everyone: the Operator talks in wires, the Hacker in variables, the Safety Officer in breakers.',
          'The answer is one digit per breaker in your Report position order, so check it or enter it yourself.',
        ],
      },
      OPERATOR: {
        holds: 'the gate schedule and which lamps must be lit or dark',
        job: [
          'You have the interlock gates and the lamp states they must produce.',
          'Work out which sense wire values (1 or 0) give every lamp its required state, and tell the team.',
          'You only know wires. The Engineer maps wires to breakers; the Safety Officer knows which wires are inverted.',
        ],
      },
      HACKER: {
        holds: 'the solver clause file: rules over solver variables',
        job: [
          'You have the interlock solver export (a file to download).',
          'Each line is a clause, and at least one entry in it must hold. k means variable k is TRUE, -k means FALSE.',
          'Tell the team the clauses. The Engineer maps variable numbers to sense wires.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the lockout tags and the active-low wiring rule',
        job: [
          'You have the lockout tags and the sense wiring house rule.',
          'Tags force breakers: MUST BE OPEN, MUST BE CLOSED or EXACTLY ONE CLOSED. Tell the team.',
          'Wires on the active-low harness are inverted: logic 1 means the breaker is OPEN. Say which harness that is.',
        ],
      },
    },
  },
  incident_db: {
    goal: 'Count the incidents in one zone during the review window, then list the sensors that logged one.',
    roles: {
      ENGINEER: {
        holds: 'the location schedule: which sensors are in which zone',
        job: [
          'You have the thermocouple location schedule: which sensor is in which zone.',
          'Ask the Safety Officer which zone is under review, then give the Hacker the sensor ids in that zone.',
          'The database has no zone column, so only you can say which sensors count.',
        ],
      },
      OPERATOR: {
        holds: 'the alarm setpoint and the start and end of the review window',
        job: [
          'You have the alarm setpoint and the review window.',
          'Tell the Hacker the setpoint and the start and end times of the window.',
          'Only readings strictly above the setpoint count. The Safety Officer knows whether the end minute is inside the window.',
        ],
      },
      HACKER: {
        holds: 'the historian database dump with every reading, and its schema',
        job: [
          'You have the historian database (an SQL dump to download) and its schema.',
          'You do the counting: filter the readings by sensor, time, value and status as the team tells you.',
          'You need the sensors of the zone (Engineer), the setpoint and window (Operator) and the definition of an incident (Safety Officer).',
        ],
      },
      SAFETY_OFFICER: {
        holds: "the inspector's inquiry sheet and the exact definition of an incident",
        job: [
          "You have the inspector's inquiry sheet and the house definition of an incident.",
          'Tell the team the zone under review, which statuses do not count, and whether the end minute is inside the window.',
          'Read out exactly how qualifying readings group into incidents. The count depends on it.',
        ],
      },
    },
  },
  packet_forensics: {
    goal: 'Find the packet whose checksum fails, then decode the hidden message.',
    roles: {
      ENGINEER: {
        holds: 'the device register and which device carries the message',
        job: [
          'You have the device register and the name of the device that carries the shutdown code.',
          'Tell the Hacker the device id of the message carrier. Its packet holds the message.',
          'Every other packet is routine telemetry.',
        ],
      },
      OPERATOR: {
        holds: 'the scrambler key',
        job: [
          'You have the bus scrambler key (hex bytes).',
          'Tell the Hacker the key. Payload byte k is XORed with key byte k, and the key repeats.',
          'Only the payload field is scrambled. The Safety Officer knows where the payload sits in a packet.',
        ],
      },
      HACKER: {
        holds: 'the bus capture: a hexdump of all the packets',
        job: [
          'You have the safety bus capture (a hexdump file to download).',
          "Cut it into packets with the Safety Officer's layout, then check each packet's checksum with their parameters.",
          "For the second answer, find the carrier's packet (Engineer) and XOR its payload with the key (Operator).",
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the packet layout and the checksum parameters and procedure',
        job: [
          'You have the packet layout and the checksum parameters and procedure.',
          "Tell the Hacker each field's offset and length, so the capture can be cut into packets.",
          'Read out the checksum parameters and the procedure exactly. Packets are numbered from 1.',
        ],
      },
    },
  },
  door_lock: {
    goal: 'Find the shortest key sequence that unlocks the door.',
    roles: {
      ENGINEER: {
        holds: 'the latch survey: the entry state and which states are unlocked, locked or alarm',
        job: [
          'You have the latch survey: the ENTRY state and which controller states are UNLOCKED, LOCKED or ALARM.',
          'Tell the team the entry state and the unlocked states. The code must end in an UNLOCKED state.',
          'ALARM freezes the keypad, so the code must never pass through it.',
        ],
      },
      OPERATOR: {
        holds: 'the keypad condition: the dead keys and the worn key',
        job: [
          'You have the keypad condition report.',
          'Dead keys cannot be in the code. Tell the team which they are.',
          'The worn key is pressed at least once in the code. Tell the team which it is.',
        ],
      },
      HACKER: {
        holds: 'the keypad wire tap: the first keys of the valid code',
        job: [
          'You have a wire tap of the keypad.',
          'Read out the TAP KEY lines in order: the valid code starts with exactly these keys.',
          'The tap lost power part-way, so the code continues after them. Other lines are noise.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the state table (which key leads to which state), the keypad order and the code rule',
        job: [
          'You have the lock controller state table, the keypad order and the code rule.',
          'Trace the code: the row is the current state, the column is the key pressed, the cell is the next state.',
          'The valid code is the shortest one that fits everything. Ties are broken by your keypad order, not alphabetical order.',
        ],
      },
    },
  },
  sensor_drift: {
    goal: 'Count the drifting sensors, then list them.',
    roles: {
      ENGINEER: {
        holds: 'the calibration sheet: gain, offset and loop of every sensor',
        job: [
          'You have the calibration sheet: gain, offset and coolant loop for every sensor.',
          'Calibrated reading = raw count x gain + offset. Give the Hacker the gain and offset of each sensor.',
          'Tell the team which loop each sensor is on. It is judged against that loop only.',
        ],
      },
      OPERATOR: {
        holds: 'the reference temperature of each coolant loop',
        job: [
          'You have the live reference temperature of each coolant loop.',
          'Read out the reference for each loop.',
          "A healthy sensor reads close to its loop's reference once calibrated. The Safety Officer has the tolerance.",
        ],
      },
      HACKER: {
        holds: 'the trend file: raw readings of every sensor over time',
        job: [
          'You have the historian trend export (a CSV file to download) with raw counts per sensor per tick.',
          "Raw counts mean nothing until they are calibrated with the Engineer's gain and offset.",
          'Ticks flagged MAINT are skipped. The Safety Officer says how many ticks to use, and how.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the drift rule: the window, the tolerance and the median procedure',
        job: [
          'You have the drift criterion and the assessment procedure.',
          'Tell the Hacker the window size: take the last valid ticks, skip MAINT, and use the MEDIAN, never the mean.',
          'A sensor is drifting when its median differs from the loop reference by more than your tolerance.',
        ],
      },
    },
  },
  legacy_controller: {
    goal: "Run the old controller's program by hand and report the value its output register ends with.",
    roles: {
      ENGINEER: {
        holds: 'the memory map: the constants the program reads',
        job: [
          'You have the controller memory map: constant values at fixed addresses.',
          'When the program reads a memory cell such as [0x41], read out its value.',
          'Addresses are hexadecimal, values are decimal.',
        ],
      },
      OPERATOR: {
        holds: 'the register display: the starting value of every register',
        job: [
          'You have the register display: the value in each register before the program runs.',
          'Read out the starting values of R0 to R3.',
          'The display does not update. Keep track of the registers together as the team steps through the program.',
        ],
      },
      HACKER: {
        holds: 'the program listing',
        job: [
          'You have the recovered program listing, one instruction per line.',
          'Read out the instructions in the order they run, starting at line 00.',
          "Do not guess what a mnemonic does. The Safety Officer's manual defines each one.",
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the instruction manual, the word size and the name of the output register',
        job: [
          'You have the instruction manual, the word size and the name of the output register.',
          'For each instruction the Hacker reads, say exactly what it does.',
          "Every result wraps around the word size. The answer is the output register's value when the program stops.",
        ],
      },
    },
  },
  gauge_check: {
    goal: 'Find the one gauge that is outside its allowed limits, then look up its start-up code.',
    roles: {
      ENGINEER: {
        holds: 'the start-up code table and which loop is in service',
        job: [
          'You have a table with a start-up code for every gauge, in a Loop A column and a Loop B column.',
          'Wait until the Safety Officer names the faulty gauge. Use the column of the loop that is in service.',
          'The code you find is the answer. Type it.',
        ],
      },
      OPERATOR: {
        holds: 'the readings of half of the gauges',
        job: [
          'You have the readings of half of the gauges.',
          'Read your table out loud to the Safety Officer: the name of the gauge and its reading, one gauge at a time.',
          'The Hacker reads out the other half of the gauges.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the lowest and the highest allowed value of every gauge',
        job: [
          'You have the lowest and the highest allowed value of every gauge.',
          'Listen to the readings from the Operator and the Hacker. Compare each one with its limits.',
          'Exactly one gauge is below its lowest or above its highest value. Tell the Engineer its name.',
        ],
      },
      HACKER: {
        holds: 'the readings of the other half of the gauges',
        job: [
          'You have the readings of the other half of the gauges.',
          'Read your table out loud to the Safety Officer: the name of the gauge and its reading, one gauge at a time.',
          'The Operator reads out the first half of the gauges.',
        ],
      },
    },
  },
  rod_order: {
    goal: 'Find which rod goes in at the place the start-up check asks for, then look up its code.',
    roles: {
      ENGINEER: {
        holds: 'the start-up check: which place is asked for (1st, 2nd, 3rd ...)',
        job: [
          'You have the start-up check. It asks for the rod that goes in at one place: 1st, 2nd, 3rd and so on.',
          'Tell the Safety Officer which place is asked for.',
          'When the Hacker gives you the code of the rod in that place, type it as the answer.',
        ],
      },
      OPERATOR: {
        holds: 'which rods are IN and which are OUT',
        job: [
          'You have the rod positions: every rod is IN or OUT.',
          'Tell the Safety Officer the id of every rod that is OUT.',
          'Rods that are IN need nothing from you.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the insertion rules: which rod goes in before which',
        job: [
          'You have the insertion rules. Each rule says that one rod goes in before another.',
          'A rule counts only when both of its rods are OUT. Ask the Operator which rods are OUT.',
          'The rules that count give one single order. Tell the Hacker which rod stands in the place the Engineer asked for.',
        ],
      },
      HACKER: {
        holds: 'the code of every rod',
        job: [
          'You have a code for every rod.',
          'Wait until the Safety Officer names a rod, then find it in your table.',
          'Tell the Engineer the code of that rod.',
        ],
      },
    },
  },
  power_cut: {
    goal: 'Find the first load that has to be switched off when the backup supply is too small, then look up its code.',
    roles: {
      ENGINEER: {
        holds: 'the backup budget in kW',
        job: [
          'You have the backup budget: how many kW the supply can give.',
          'Tell the Operator the budget.',
          'When the Hacker gives you the code of the first load that is cut, type it as the answer.',
        ],
      },
      OPERATOR: {
        holds: 'the draw of every load in kW',
        job: [
          'You have the draw of every load in kW.',
          'Switch the loads on in the order the Safety Officer reads them, and keep a running total.',
          'The first load that takes the total above the budget is cut. Tell the Hacker its name.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the loads with their priority numbers, and which of them are PROTECTED',
        job: [
          'You have the load list. Each load has a priority number, and some loads are marked PROTECTED.',
          'PROTECTED loads are switched on first. After them come the other loads, priority 1 first.',
          'Read the loads to the Operator one at a time, in that order.',
        ],
      },
      HACKER: {
        holds: 'the code of every load',
        job: [
          'You have a code for every load.',
          'Wait until the Operator names the first load that is cut, then find it in your table.',
          'Tell the Engineer its code.',
        ],
      },
    },
  },
  pump_circle: {
    goal: 'Find the three pumps that wait for each other, pick the one to restart, then look up its restart code.',
    roles: {
      ENGINEER: {
        holds: 'the restart code of every pump',
        job: [
          'You have a restart code for every pump.',
          'Wait until the Safety Officer names the pump to restart.',
          'Find that pump in your table and type its restart code as the answer.',
        ],
      },
      OPERATOR: {
        holds: 'who each pump waits for',
        job: [
          'You have the list of who each pump waits for.',
          'Ignore the row of the OFFLINE pump. Follow the arrows until three pumps wait for each other in a circle.',
          'Tell the Safety Officer the three pumps of that circle.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the restart rule: the LOWEST or the HIGHEST pump number of the circle',
        job: [
          'You have the restart rule: restart the pump with the LOWEST or the HIGHEST number in the circle.',
          'Wait until the Operator gives you the three pumps of the circle.',
          'Tell the Engineer the number of the pump to restart.',
        ],
      },
      HACKER: {
        holds: 'which pump is OFFLINE',
        job: [
          'You have the pump status: every pump is ONLINE or OFFLINE.',
          'Tell the Operator which pump is OFFLINE. An OFFLINE pump is not waiting for anyone.',
          'Then help the Operator follow the arrows.',
        ],
      },
    },
  },
  door_state: {
    goal: 'Follow the door through the events that count, then look up the code for the state it ends in.',
    roles: {
      ENGINEER: {
        holds: 'the code for every final state and door',
        job: [
          'You have a table of codes: one for every final state and door.',
          'Wait for the door number from the Operator and the final state from the Safety Officer.',
          'Find the row of that state and the column of that door, and type the code.',
        ],
      },
      OPERATOR: {
        holds: 'the door event log and the door number',
        job: [
          'You have the door event log and the door number.',
          'Skip every line of the OFFLINE reader. Read the events that are left to the Safety Officer, from the top to the bottom.',
          'Tell the Engineer the door number.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the door rules and the starting state',
        job: [
          'You have the door rules: a table that says which state comes next, and the starting state.',
          'Start in the starting state. For each event, find the row of the state and the column of the event.',
          'Tell the Engineer the state the door is in after the last event.',
        ],
      },
      HACKER: {
        holds: 'which card readers are ONLINE or OFFLINE',
        job: [
          'You have the card reader status: every reader is ONLINE or OFFLINE.',
          'Tell the Operator which reader is OFFLINE. Its lines in the log must be ignored.',
          'Then help the Operator check which lines are left.',
        ],
      },
    },
  },
  alarm_count: {
    goal: 'Count how many different alarms came from one area, then look up the code for that number.',
    roles: {
      ENGINEER: {
        holds: 'the area to check, and the table from a count to a code',
        job: [
          'You start the chain: your start-up check names one area.',
          'Tell the Hacker the area. Later the Safety Officer tells you how many different alarms came from it.',
          'Find that number in your table and type its code as the answer.',
        ],
      },
      OPERATOR: {
        holds: 'the alarm log: time, sensor and alarm number',
        job: [
          'You have the alarm log. An alarm number can come back later in the log.',
          'Look only at the rows of the sensors the Hacker names.',
          'Read the alarm number of each of those rows to the Safety Officer, repeats included.',
        ],
      },
      SAFETY_OFFICER: {
        holds: 'the counting rule: each different alarm number counts once',
        job: [
          'You have the counting rule.',
          'Listen to the alarm numbers the Operator reads out. Count each different number once, even when you hear it again.',
          'Tell the Engineer how many different alarm numbers you counted.',
        ],
      },
      HACKER: {
        holds: 'which area every sensor is in',
        job: [
          'You have the sensor list: which area each sensor is in.',
          'Ask the Engineer for the area, and find all the sensors in it.',
          'Tell the Operator the names of those sensors.',
        ],
      },
    },
  },
  meta_taps: { goal: "Join the zone's three fragments, rotate the result, then read out the tapped characters.", roles: null },
  meta_cipher: { goal: "Take letters from the zone's three fragments and encrypt them with the key word.", roles: null },
  meta_lookup: { goal: "Turn each of the zone's three fragments into one weighted total.", roles: null },
  meta_key_join: { goal: "Build the zone key from the zone's three fragments by following three plain steps.", roles: null },
  meta_key_swap: { goal: "Build the zone key from the zone's three fragments, then swap every letter with the swap table.", roles: null },
};

const ROLE_ORDER: Role[] = ['ENGINEER', 'OPERATOR', 'SAFETY_OFFICER', 'HACKER'];

export interface Briefing {
  goal: string;
  job: Lines;
  /** Who holds the other pieces. Empty when the pieces are not fixed per role; `talk` then says it all. */
  team: { role: Role; holds: string }[];
  talk: string;
}

/** The briefing for one console. `template` null (unknown puzzle type) gives general advice. */
export function briefingFor(template: TemplateId | null, role: Role): Briefing {
  const g = template ? GUIDES[template] : null;
  if (!g) {
    return {
      goal: 'Combine what the four consoles show to work out the answer.',
      job: [
        'This console shows only your part of the puzzle.',
        'Read out what you see and ask the other consoles what they see.',
        'Put the parts together, then type the answer in the format shown.',
      ],
      team: [],
      talk: 'Every other console holds a different part. Ask each one what it shows.',
    };
  }
  if (!g.roles) return { goal: g.goal, job: META_JOB, team: [], talk: META_TALK };
  const roles = g.roles;
  return {
    goal: g.goal,
    job: roles[role].job,
    team: ROLE_ORDER.filter((r) => r !== role).map((r) => ({ role: r, holds: roles[r].holds })),
    talk: '',
  };
}

// ---------------------------------------------------------------- "Do this now" checklists

/**
 * Three to five plain steps per puzzle type and role: read your piece, tell a teammate, wait for
 * theirs, combine, answer. `{ROLE}` tokens are replaced with the role name and who plays it.
 */
const STEPS: Record<Exclude<TemplateId, 'meta_taps' | 'meta_cipher' | 'meta_lookup' | 'meta_key_join' | 'meta_key_swap'>, Record<Role, string[]>> = {
  control_rods: {
    ENGINEER: [
      'Open the precedence drawing. An arrow X -> Y means channel X goes in before channel Y.',
      'Read the arrows to the {OPERATOR}, who turns channel names into rod ids.',
      'Ask the {HACKER} which interlocks were added or revoked, and correct your arrows.',
      "With the {SAFETY_OFFICER}'s tie-break, agree the order one rod at a time.",
      'Check the final order against your corrected arrows before it is submitted.',
    ],
    OPERATOR: [
      'Find the WITHDRAWN rods in the rod table. Only those go in the answer.',
      "Tell the team each withdrawn rod's id, channel, bank and worth.",
      "Wait for the {ENGINEER}'s arrows and the {HACKER}'s changes, then work out which rods are free.",
      'When several rods are free, give the {SAFETY_OFFICER} their bank and worth and take the pick.',
      'Type the rod ids in the agreed order.',
    ],
    HACKER: [
      'Open the live interlock log. Only INTERLOCK ADD and INTERLOCK REVOKE lines matter.',
      'Read those lines to the {ENGINEER} in time order.',
      'Wait while the {ENGINEER} corrects the drawing. A REVOKE removes an arrow even if it is on the drawing.',
      'Check the corrected arrows against your log before the order is built.',
    ],
    SAFETY_OFFICER: [
      'Read the insertion procedure and the tie-break rule.',
      'Tell the team the rule: bank priority first, then worth.',
      'Wait until the {ENGINEER} and the {OPERATOR} say which rods are free.',
      'Ask the {OPERATOR} for the bank and worth of each free rod and call out which goes next.',
      'Repeat until every withdrawn rod is placed.',
    ],
  },
  coolant_network: {
    ENGINEER: [
      'Open the piping drawing and find the source and the sink junction.',
      'Read the routes from source to sink to the team, pipe by pipe. Arrows are one-way.',
      "Ask the {OPERATOR} for each pipe's capacity, then take the {HACKER}'s measured values and the {SAFETY_OFFICER}'s closed pipes.",
      'With the final capacity on every pipe, work out the largest total flow together.',
      'For the second answer, name the pipes that form the bottleneck.',
    ],
    OPERATOR: [
      'Open the valve table: the rated capacity of every pipe in L/s.',
      "Read out a pipe's capacity when the {ENGINEER} names it.",
      'Ask the {HACKER} which pipes have a measured value, and use that instead of yours.',
      'Ask the {SAFETY_OFFICER} which pipes are locked out: those carry nothing.',
      'Help add up the flow and check the answer before it is typed.',
    ],
    HACKER: [
      'Download the flow sensor export (a CSV file) and open it.',
      'Read out every pipe in the file with its measured value.',
      'Tell the {OPERATOR}: these replace the rated capacity. Pipes not in the file keep the rated one.',
      "Check the team's capacities against your file before the flow is added up.",
    ],
    SAFETY_OFFICER: [
      'Read the lockout list and the lockout house rule.',
      'Tell the team which pipes are locked out: they carry no flow at all.',
      'Wait for the {ENGINEER} and the {OPERATOR} to work out the largest flow.',
      'Explain the bottleneck (the minimum cut) for the second answer. A locked-out pipe is never part of it.',
    ],
  },
  pump_standoff: {
    ENGINEER: [
      'Open the lock ownership table: who held which lock at shift start.',
      'Read it to the team as the starting picture.',
      "Follow the {HACKER}'s log entry by entry: GRANT gives a lock a holder, RELEASE frees it.",
      'Say who holds each lock after the last entry, so the team can find the circle.',
    ],
    OPERATOR: [
      "Open the controller table: each pump controller's priority number.",
      'Wait until the {ENGINEER} and the {HACKER} find the controllers waiting in a circle.',
      'Read the priorities of those controllers to the {SAFETY_OFFICER}.',
      "Type the controller ids to abort, in the order the {SAFETY_OFFICER}'s rule gives.",
    ],
    HACKER: [
      'Open the lock manager log. Only GRANT, RELEASE and WAIT lines matter.',
      'Read those lines to the {ENGINEER} in time order.',
      'After the last line, say who is waiting for which lock.',
      'Follow the waits together: A waits for a lock B holds, B waits for the next, until it comes back to A. That is the circle.',
    ],
    SAFETY_OFFICER: [
      'Read the standoff procedure and the victim rule.',
      'Explain a circular wait to the team. A controller waiting behind the circle is not part of it.',
      'Wait for the circle, then ask the {OPERATOR} for the priorities of the controllers in it.',
      'Name the one controller your rule aborts first. Repeat while a circle remains.',
    ],
  },
  power_budget: {
    ENGINEER: [
      'Open the load survey: the draw of every subsystem in kW.',
      'Read out each subsystem id and its draw.',
      'Ask the {SAFETY_OFFICER} for the breaker step and round every draw UP to it.',
      "With the {OPERATOR}'s scores, try selections whose rounded total fits the budget.",
    ],
    OPERATOR: [
      'Open the criticality table: the score of each subsystem.',
      "Ask the {HACKER} for the deltas first, and add each one to its subsystem's score.",
      'Read out the corrected scores.',
      "With the {ENGINEER}'s draws and the {SAFETY_OFFICER}'s budget, find the selection with the highest total score.",
      'Type the answer in the format shown.',
    ],
    HACKER: [
      'Download the diagnostics export (a CSV file) and open it.',
      'Read each row to the {OPERATOR}: subsystem id and delta.',
      'Make sure the deltas are added before anyone compares selections.',
      'Help check the totals of the selections the team tries.',
    ],
    SAFETY_OFFICER: [
      'Read the bus limits, the standing orders and the house rules.',
      'Tell the team the bus budget and the breaker step.',
      'Tell the team which subsystems MUST RUN (always on) and which are LOCKED OUT (always off).',
      'Check the chosen selection: every draw rounded up, the rounded total within the budget.',
    ],
  },
  breaker_panel: {
    ENGINEER: [
      'Open the wiring schedule: breaker, sense wire, harness, solver variable, report position.',
      'Translate when asked: the {OPERATOR} talks in wires, the {HACKER} in variables, the {SAFETY_OFFICER} in breakers.',
      'Collect from all three what each breaker must be: closed or open.',
      'Write one digit per breaker in Report position order and type it.',
    ],
    OPERATOR: [
      'Open the gate schedule and the lamp requirements.',
      'Work out which sense wire values (1 or 0) give every lamp its required state.',
      'Tell the {ENGINEER} the wire values. They map wires to breakers.',
      'Ask the {SAFETY_OFFICER} which harness is active-low: on it, 1 means OPEN.',
    ],
    HACKER: [
      'Download the solver export and read the clause file format.',
      'Read each clause to the team: at least one entry must hold. k means variable k is TRUE, -k FALSE.',
      'Ask the {ENGINEER} which sense wire each variable number is.',
      "Check the team's line-up against every clause.",
    ],
    SAFETY_OFFICER: [
      'Read the lockout tags and the sense wiring house rule.',
      'Tell the team each tag (MUST BE OPEN, MUST BE CLOSED or EXACTLY ONE CLOSED) and its breakers.',
      'Tell the team which harness is active-low: on it, logic 1 means the breaker is OPEN.',
      'Check the final line-up against every tag.',
    ],
  },
  incident_db: {
    ENGINEER: [
      'Open the location schedule: which sensor is in which zone.',
      'Ask the {SAFETY_OFFICER} which zone is under review.',
      'Give the {HACKER} the sensor ids in that zone. The database has no zone column.',
      'Check the sensor list in the second answer against your schedule.',
    ],
    OPERATOR: [
      'Open the alarm panel: the setpoint and the review window.',
      'Tell the {HACKER} the setpoint, and the start and end of the window.',
      'Remind the team: only readings strictly above the setpoint count.',
      'Ask the {SAFETY_OFFICER} whether the end minute is inside the window.',
    ],
    HACKER: [
      'Download the historian dump and read the schema.',
      "Get the zone's sensors from the {ENGINEER}, and the setpoint and window from the {OPERATOR}.",
      'Get the definition of an incident from the {SAFETY_OFFICER}: which statuses do not count, how readings group.',
      'Filter the readings and count the incidents.',
      'Type the count, then the sensors that logged one.',
    ],
    SAFETY_OFFICER: [
      "Read the inspector's inquiry sheet and the house definition of an incident.",
      'Tell the team the zone under review.',
      'Tell the {HACKER} which statuses do not count and whether the end minute is inside the window.',
      'Read out exactly how qualifying readings group into incidents.',
    ],
  },
  packet_forensics: {
    ENGINEER: [
      'Open the device register and the shutdown code routing.',
      'Find the device that carries the message and look up its device id.',
      'Tell the {HACKER} that id: its packet holds the message.',
      'Every other packet is routine telemetry. Say so if the team looks at the wrong one.',
    ],
    OPERATOR: [
      'Open the scrambler panel and read the key (hex bytes).',
      'Tell the {HACKER} the key, byte by byte.',
      'Explain: payload byte k is XORed with key byte k, and the key repeats.',
      'Ask the {SAFETY_OFFICER} where the payload sits in a packet.',
    ],
    HACKER: [
      'Download the bus capture (a hexdump file).',
      "Cut it into packets with the {SAFETY_OFFICER}'s layout.",
      "Check each packet's checksum with their parameters, and type the number of the packet that fails.",
      "Find the packet of the {ENGINEER}'s carrier device and XOR its payload with the {OPERATOR}'s key.",
      'Type the decoded message.',
    ],
    SAFETY_OFFICER: [
      'Read the packet layout and the checksum parameters and procedure.',
      "Tell the {HACKER} each field's offset and length.",
      'Read out the checksum parameters and the procedure exactly.',
      'Remind the team that packets are numbered from 1.',
    ],
  },
  door_lock: {
    ENGINEER: [
      'Open the latch survey. Find the ENTRY state and the UNLOCKED states.',
      'Tell the {SAFETY_OFFICER} the entry state: the code starts there.',
      'Tell the team the UNLOCKED states (the code must end in one) and the ALARM states (the code must never pass through one).',
      'Check the finished code against your survey.',
    ],
    OPERATOR: [
      'Open the keypad condition report.',
      'Tell the team the dead keys: no code contains one.',
      'Tell the team the worn key: the code presses it at least once.',
      'Check the finished code against both.',
    ],
    HACKER: [
      'Open the keypad wire tap. Only TAP KEY lines matter.',
      'Read those keys out in order: the code starts with exactly these.',
      'Tell the {SAFETY_OFFICER} the tap lost power, so the code continues after them.',
      'Check that the finished code starts with your keys.',
    ],
    SAFETY_OFFICER: [
      'Open the state table: the row is the current state, the column the key pressed, the cell the next state.',
      "Start at the {ENGINEER}'s entry state and follow the {HACKER}'s keys.",
      'Go on to an UNLOCKED state by the shortest path: no dead key, never ALARM, the worn key at least once.',
      'Break ties with your keypad order, not the alphabet.',
      'Type the key sequence.',
    ],
  },
  sensor_drift: {
    ENGINEER: [
      'Open the calibration sheet: gain, offset and loop of every sensor.',
      "Give the {HACKER} each sensor's gain and offset. Calibrated reading = raw count x gain + offset.",
      'Tell the team which loop each sensor is on.',
      'Check the list of drifting sensors against your sheet.',
    ],
    OPERATOR: [
      'Open the loop reference temperatures.',
      'Read out the reference for each loop.',
      "Wait for the {HACKER}'s calibrated medians.",
      "With the {SAFETY_OFFICER}'s tolerance, compare each median with its loop's reference.",
    ],
    HACKER: [
      'Download the trend export (a CSV file): raw counts per sensor per tick.',
      'Ask the {SAFETY_OFFICER} for the window: the last valid ticks, skipping MAINT.',
      "Calibrate those readings with the {ENGINEER}'s gain and offset.",
      'Take the MEDIAN per sensor and read it to the {OPERATOR}.',
      'Type the count of drifting sensors, then their ids.',
    ],
    SAFETY_OFFICER: [
      'Read the drift criterion and the assessment procedure.',
      'Tell the {HACKER} the window size: last valid ticks, skip MAINT, use the MEDIAN, never the mean.',
      'Tell the team the tolerance.',
      "A sensor drifts when its median differs from its loop's reference by more than the tolerance. Call each one.",
    ],
  },
  legacy_controller: {
    ENGINEER: [
      'Open the memory map: constants at fixed addresses.',
      'When the program reads a cell such as [0x41], read out its value.',
      'Remember: addresses are hexadecimal, values are decimal.',
      'Help keep track of the registers as the team steps through the program.',
    ],
    OPERATOR: [
      'Open the register display: the starting values of the registers.',
      'Read the starting values out to the team.',
      'Keep the running value of every register as the {SAFETY_OFFICER} explains each instruction. The display does not update.',
      'When the program stops, read out the output register and type it.',
    ],
    HACKER: [
      'Open the program listing, one instruction per line.',
      'Read out the instruction at line 00.',
      'Wait for the {SAFETY_OFFICER} to say what it does and the {OPERATOR} to update the registers.',
      'Read the next instruction that runs, following jumps. Repeat until the program stops.',
    ],
    SAFETY_OFFICER: [
      'Open the instruction manual and the word format.',
      'Tell the team the word size and the name of the output register.',
      'For each instruction the {HACKER} reads, say exactly what it does.',
      'Remind the team: every result wraps around the word size.',
    ],
  },
  gauge_check: {
    ENGINEER: [
      'Read the start-up check and find which loop is in service.',
      'Wait until the {SAFETY_OFFICER} names the faulty gauge.',
      'Find that gauge in your code table and take the code in the column of the loop in service.',
      'Type that code as the answer.',
    ],
    OPERATOR: [
      'Open your gauge readings.',
      'Read them to the {SAFETY_OFFICER}, one gauge at a time: the name first, then the reading.',
      'Check with the {HACKER} that every gauge was read out by one of you.',
      'Wait until the {SAFETY_OFFICER} names the faulty gauge.',
    ],
    SAFETY_OFFICER: [
      'Open the allowed limits: a lowest and a highest value for every gauge.',
      'Listen to the readings from the {OPERATOR} and the {HACKER}, and compare each one with its limits.',
      'Find the one gauge that is below its lowest or above its highest value.',
      'Tell the {ENGINEER} the name of that gauge.',
    ],
    HACKER: [
      'Open your gauge readings. They are the gauges the Operator does not have.',
      'Read them to the {SAFETY_OFFICER}, one gauge at a time: the name first, then the reading.',
      'Check with the {OPERATOR} that every gauge was read out by one of you.',
      'Wait until the {SAFETY_OFFICER} names the faulty gauge.',
    ],
  },
  rod_order: {
    ENGINEER: [
      'Read which place the start-up check asks for: 1st, 2nd, 3rd and so on.',
      'Tell the {SAFETY_OFFICER} the place.',
      'Wait until the {HACKER} gives you the code of the rod in that place.',
      'Type that code as the answer.',
    ],
    OPERATOR: [
      'Open the rod positions and find the rods that are OUT.',
      'Read the id of every OUT rod to the {SAFETY_OFFICER}.',
      'Say that the rods that are IN do not count.',
      'Wait until the {SAFETY_OFFICER} has found the order.',
    ],
    SAFETY_OFFICER: [
      'Open the insertion rules.',
      'Ask the {OPERATOR} which rods are OUT, and the {ENGINEER} which place is wanted.',
      'Cross out every rule that mentions a rod that is IN.',
      'Put the OUT rods in order with the rules that are left.',
      'Tell the {HACKER} the rod that stands in the wanted place.',
    ],
    HACKER: [
      'Open the rod codes.',
      'Wait until the {SAFETY_OFFICER} names a rod.',
      'Find that rod in your table and read its code.',
      'Tell the {ENGINEER} the code.',
    ],
  },
  power_cut: {
    ENGINEER: [
      'Read the backup budget in kW.',
      'Tell the {OPERATOR} the budget.',
      'Wait until the {HACKER} gives you the code of the first load that is cut.',
      'Type that code as the answer.',
    ],
    OPERATOR: [
      'Ask the {ENGINEER} for the budget.',
      'Write down the loads in the order the {SAFETY_OFFICER} reads them.',
      "Add each load's draw to a running total.",
      'Stop at the first load that takes the total above the budget.',
      'Tell the {HACKER} the name of that load.',
    ],
    SAFETY_OFFICER: [
      'Open the load list with the priority numbers.',
      'Put the PROTECTED loads first, then the other loads by priority number, 1 first.',
      'Read the loads to the {OPERATOR} one at a time, in that order.',
      'Wait until each name is written down before you read the next one.',
    ],
    HACKER: [
      'Open the load codes.',
      'Wait until the {OPERATOR} names the first load that is cut.',
      'Find that load in your table and read its code.',
      'Tell the {ENGINEER} the code.',
    ],
  },
  pump_circle: {
    ENGINEER: [
      'Open the restart codes. There is one for every pump.',
      'Wait until the {SAFETY_OFFICER} names the pump to restart.',
      'Find that pump in your table.',
      'Type its restart code as the answer.',
    ],
    OPERATOR: [
      'Open the list of who each pump waits for.',
      'Ask the {HACKER} which pump is OFFLINE, and ignore its row.',
      'Follow the arrows until three pumps wait for each other in a circle.',
      'Tell the {SAFETY_OFFICER} the three pumps of that circle.',
    ],
    SAFETY_OFFICER: [
      'Read the restart rule: the LOWEST or the HIGHEST pump number.',
      'Wait until the {OPERATOR} gives you the three pumps of the circle.',
      'Pick the pump the rule asks for.',
      'Tell the {ENGINEER} the number of that pump.',
    ],
    HACKER: [
      'Open the pump status and find the pump that is OFFLINE.',
      'Tell the {OPERATOR} its number. An OFFLINE pump is not waiting for anyone.',
      'Help the {OPERATOR} follow the arrows from pump to pump.',
      'Check the circle the team finds: it must not contain the OFFLINE pump.',
    ],
  },
  door_state: {
    ENGINEER: [
      'Open the table of codes: one for every final state and door.',
      'Wait for the door number from the {OPERATOR}.',
      'Wait for the final state from the {SAFETY_OFFICER}.',
      'Find the row of that state and the column of that door, and type the code.',
    ],
    OPERATOR: [
      'Open the door event log and the door number.',
      'Ask the {HACKER} which reader is OFFLINE, and skip its lines.',
      'Read the events that are left to the {SAFETY_OFFICER}, from the top to the bottom.',
      'Tell the {ENGINEER} the door number.',
    ],
    SAFETY_OFFICER: [
      'Open the door rules and the starting state.',
      'Listen to the events the {OPERATOR} reads out, one at a time.',
      'For each event, find the row of the current state and the column of the event. The cell is the new state.',
      'Tell the {ENGINEER} the state after the last event.',
    ],
    HACKER: [
      'Open the card reader status and find the reader that is OFFLINE.',
      'Tell the {OPERATOR} its letter. Its lines in the log must be ignored.',
      'Help the {OPERATOR} check that the right lines are skipped.',
      'Check the events the team uses against the log.',
    ],
  },
  alarm_count: {
    ENGINEER: [
      'Read the area named in the start-up check.',
      'Tell the {HACKER} the area.',
      'Wait until the {SAFETY_OFFICER} tells you how many different alarms came from it.',
      'Find that number in your table and type its code.',
    ],
    OPERATOR: [
      'Open the alarm log.',
      'Wait until the {HACKER} names the sensors of the area.',
      'Read the alarm number of every row of those sensors to the {SAFETY_OFFICER}, repeats included.',
      'Skip the rows of all other sensors.',
    ],
    SAFETY_OFFICER: [
      'Read the counting rule: each different alarm number counts once.',
      'Listen to the alarm numbers the {OPERATOR} reads out, and write them in a list.',
      'Cross out a number that you already have: it is the same alarm.',
      'Tell the {ENGINEER} how many different numbers are left.',
    ],
    HACKER: [
      'Open the sensor list: which area each sensor is in.',
      'Ask the {ENGINEER} which area is wanted.',
      'Find every sensor in that area.',
      'Tell the {OPERATOR} the names of those sensors.',
    ],
  },
};

const META_STEPS = [
  "Collect the zone's three fragments: ask every console to read its item list (right side).",
  'Read out the steps and tables this console shows, and say which step each one is.',
  "Wait for the other consoles' steps. One console may have nothing for this puzzle.",
  'Do the steps in order, with the fragments in the listed order.',
  'Type the result.',
];

const GENERAL_STEPS = [
  'Read everything this console shows for the puzzle.',
  'Tell your team what you found, and ask what their consoles show.',
  'Put the parts together.',
  'Type the answer in the format shown.',
];

/** The checklist for one console. Unknown puzzle types get general steps. */
export function stepsFor(template: TemplateId | null, role: Role): string[] {
  if (!template) return GENERAL_STEPS;
  return template in STEPS ? STEPS[template as keyof typeof STEPS][role] : META_STEPS;
}

/** Replaces `{ROLE}` tokens in a step with `name(role)`. Unknown tokens are left alone. */
export function nameRoles(text: string, name: (role: Role) => string): string {
  return text.replace(/\{([A-Z_]+)\}/g, (all, r: string) => (r in ROLE_NAME ? name(r as Role) : all));
}
