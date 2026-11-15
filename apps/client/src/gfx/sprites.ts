// Every sprite in the game, defined as tiny arrays of palette keys and baked to canvases at runtime.
import type { AbilityId, AvatarState } from '@scram/shared';
import { bake, ctx2d, flipped, makeCanvas, outlined, type Sprite } from '../engine/canvas';
import type { Anim, Facing } from '../net/sync';
import { PAL } from './palette';

// ---------------------------------------------------------------- characters (10x16, feet on the bottom row)

const HEAD_FRONT = ['..hhhhhh..', '.hhhhhhhh.', '.hhssssss.', '.hsssesse.', '.ssssssss.', '..ssssss..'];
const HEAD_BACK = ['..hhhhhh..', '.hhhhhhhh.', '.hhhhhhhh.', '.hhhhhhhh.', '.shhhhhhs.', '..ssssss..'];

const TORSO = {
  idle: ['.bbbbbbbb.', 'bbbbabbbbb', 'sbbbabbbbs', '.bbbabbbb.', '.dddddddd.'],
  reach: ['.bbbbbbbb.', '.bbbabbbbb', '.bbbabbbss', '.bbbabbbb.', '.dddddddd.'],
  up: ['sbbbbbbbbs', 'bbbbabbbbb', '.bbbabbbb.', '.bbbabbbb.', '.dddddddd.'],
  climbA: ['sbbbbbbbb.', 'bbbbbbbbbb', '.bbbbbbbbs', '.bbbbbbbb.', '.dddddddd.'],
  climbB: ['.bbbbbbbbs', 'bbbbbbbbbb', 'sbbbbbbbb.', '.bbbbbbbb.', '.dddddddd.'],
} as const;

const LEGS = {
  stand: ['.bbb..bbb.', '.bbb..bbb.', '.fff..fff.'],
  squat: ['..........', '.bbb..bbb.', '.fff..fff.'],
  wide: ['.bbb..bbb.', 'bbb....bbb', 'ff......ff'],
  pass: ['..bbbbbb..', '...bbbb...', '...ffff...'],
  tuck: ['.bbb..bbb.', '.ff...bbb.', '.......ff.'],
  climbA: ['.bbb..bbb.', '.fff..bbb.', '......fff.'],
  climbB: ['.bbb..bbb.', '.bbb..fff.', '.fff......'],
} as const;

interface Pose {
  head: readonly string[];
  torso: keyof typeof TORSO;
  legs: keyof typeof LEGS;
  /** Body shifted down by this many pixels (the feet stay put). */
  dy: 0 | 1;
}

const POSES: Record<Anim, Pose[]> = {
  idle: [
    { head: HEAD_FRONT, torso: 'idle', legs: 'stand', dy: 0 },
    { head: HEAD_FRONT, torso: 'idle', legs: 'squat', dy: 1 },
  ],
  run: [
    { head: HEAD_FRONT, torso: 'idle', legs: 'wide', dy: 1 },
    { head: HEAD_FRONT, torso: 'idle', legs: 'pass', dy: 0 },
  ],
  jump: [{ head: HEAD_FRONT, torso: 'up', legs: 'tuck', dy: 0 }],
  climb: [
    { head: HEAD_BACK, torso: 'climbA', legs: 'climbA', dy: 0 },
    { head: HEAD_BACK, torso: 'climbB', legs: 'climbB', dy: 0 },
  ],
  sit: [{ head: HEAD_FRONT, torso: 'idle', legs: 'squat', dy: 1 }],
  interact: [
    { head: HEAD_FRONT, torso: 'reach', legs: 'stand', dy: 0 },
    { head: HEAD_FRONT, torso: 'reach', legs: 'squat', dy: 1 },
  ],
};

/** Frames per second of each animation. */
export const ANIM_FPS: Record<Anim, number> = { idle: 2, run: 9, jump: 1, climb: 6, sit: 1, interact: 2 };

export const SKIN_COUNT = 8;
export const HAT_COUNT = 8;

const SKINS: Record<string, string>[] = [
  { s: '#f1c9a5', h: '#1b2a4a', b: PAL.azure, d: PAL.blue, a: PAL.ice },
  { s: '#d9a273', h: PAL.white, b: PAL.steel, d: PAL.navy, a: PAL.cyan },
  { s: '#a8693f', h: PAL.ink1, b: PAL.cyan, d: PAL.azure, a: PAL.white },
  { s: '#6e4428', h: PAL.ink2, b: PAL.ice, d: PAL.cyan, a: PAL.blue },
  { s: '#f1c9a5', h: PAL.cyan, b: '#5b5fd6', d: '#3d3fa0', a: PAL.white },
  { s: '#d9a273', h: PAL.blue, b: '#2ba6a6', d: '#1c7474', a: PAL.ice },
  { s: '#a8693f', h: PAL.ice, b: PAL.white, d: '#a9bdd6', a: PAL.azure },
  { s: '#6e4428', h: PAL.white, b: '#7d8db3', d: '#55648a', a: PAL.cyan },
].map((p) => ({ ...p, e: PAL.ink0, f: PAL.ink1 }));

const HAT_PAL: Record<string, string> = { w: PAL.white, c: PAL.cyan, i: PAL.ice, z: PAL.azure, n: PAL.steel, k: PAL.ink0 };

/** Hat overlays on the 10x16 character canvas; `y` is the first canvas row they cover. */
const HATS: ({ y: number; rows: string[] } | null)[] = [
  null,
  { y: 0, rows: ['...wwww...', '..wwwwww..', '.wwwwwwww.', 'wwwwwwwwww'] }, // hard hat
  { y: 1, rows: ['..cccccc..', '.cccccccc.', '.cccccccii'] }, // cap
  { y: 1, rows: ['..nnnnnn..', '.n......n.', '..........', '..........', 'ww........', 'ww........', '......cc..'] }, // headset
  { y: 0, rows: ['....ii....', '..zzzzzz..', '.zzzzzzzz.', '.iiiiiiii.'] }, // beanie
  { y: 4, rows: ['...wwwwwww', '.nnwccwccw'] }, // goggles
  { y: 0, rows: ['....c.....', '....n.....', '..zzzzzz..', '.zzzzzzzz.'] }, // antenna helmet
  { y: 1, rows: ['.i..ii..i.', '.iiiiiiii.', '.iwiiiiwi.'] }, // crown
];

const CHAR_W = 10;
const CHAR_H = 16;
const charCache = new Map<string, Sprite>();

function composeCharacter(skin: number, hat: number, pose: Pose): Sprite {
  const pal = SKINS[((skin % SKIN_COUNT) + SKIN_COUNT) % SKIN_COUNT]!;
  const c = makeCanvas(CHAR_W, CHAR_H);
  const ctx = ctx2d(c);
  // Legs first, then the body on top so a bobbing torso overlaps the hips.
  ctx.drawImage(bake(LEGS[pose.legs], pal), 0, 13);
  ctx.drawImage(bake([...pose.head, ...TORSO[pose.torso]], pal), 0, 2 + pose.dy);
  const h = HATS[((hat % HAT_COUNT) + HAT_COUNT) % HAT_COUNT];
  if (h) ctx.drawImage(bake(h.rows, HAT_PAL), 0, h.y + pose.dy);
  return c;
}

/** Outlined character frame, 12x18. Draw it with its bottom centre at the player's feet. */
export function characterSprite(skin: number, hat: number, anim: Anim, frame: number, facing: Facing): Sprite {
  const poses = POSES[anim] ?? POSES.idle;
  const f = ((frame % poses.length) + poses.length) % poses.length;
  const key = `${skin}|${hat}|${anim}|${f}|${facing}`;
  let s = charCache.get(key);
  if (!s) {
    const base = outlined(composeCharacter(skin, hat, poses[f]!), PAL.white);
    s = facing === 'l' ? flipped(base) : base;
    charCache.set(key, s);
  }
  return s;
}

export function drawCharacter(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  look: { skin: number; hat: number },
  anim: Anim,
  timeSec: number,
  facing: Facing,
): void {
  const frame = Math.floor(timeSec * ANIM_FPS[anim]);
  const s = characterSprite(look.skin, look.hat, anim, frame, facing);
  ctx.drawImage(s, Math.round(x - s.width / 2), Math.round(y - s.height + 1));
}

// ---------------------------------------------------------------- MURPHY

const SKULL = [
  '..wwwwwwww..',
  '.wwwwwwwwww.',
  'wwwwwwwwwwww',
  'ww..wwww..ww',
  'wwE.wwwwE.ww',
  'wwwww..wwwww',
  '.wwwwwwwwww.',
  '..w.w.w.w.w.',
];
const JAW = ['..wwwwwwww..', '...wwwwww...'];

const skullCache = new Map<string, Sprite>();

/** MURPHY's face, 12x11. `mouthOpen` animates the jaw while a line is being typed. */
export function skullSprite(state: AvatarState, mouthOpen: boolean): Sprite {
  const key = `${state}|${mouthOpen}`;
  let s = skullCache.get(key);
  if (!s) {
    const eye = state === 'angry' ? PAL.red : state === 'glitch' ? PAL.white : PAL.cyan;
    const bone = state === 'angry' ? '#ffd9dd' : PAL.ice;
    const pal = { w: bone, E: eye };
    s = makeCanvas(12, 11);
    const ctx = ctx2d(s);
    ctx.drawImage(bake(SKULL, pal), 0, 0);
    ctx.drawImage(bake(JAW, pal), 0, mouthOpen ? 9 : 8);
    if (state === 'glitch') {
      // Tear two rows sideways.
      const img = ctx.getImageData(0, 3, 12, 2);
      ctx.clearRect(0, 3, 12, 2);
      ctx.putImageData(img, 2, 3);
    }
    skullCache.set(key, s);
  }
  return s;
}

// ---------------------------------------------------------------- icons (12x12)

const ICONS: Record<AbilityId | 'key' | 'lock', string[]> = {
  hold_the_line: [
    '............',
    '..cccccccc..',
    '.cc......cc.',
    '.c..ww.ww.c.',
    '.c..ww.ww.c.',
    '.c..ww.ww.c.',
    '.c..ww.ww.c.',
    '.c..ww.ww.c.',
    '.cc......cc.',
    '..cc....cc..',
    '...cccccc...',
    '............',
  ],
  forecast: [
    '............',
    '....cccc....',
    '..cc....cc..',
    '.c...ww...c.',
    'c...wccw...c',
    'c..wcwwcw..c',
    'c...wccw...c',
    '.c...ww...c.',
    '..cc....cc..',
    '....cccc....',
    '............',
    '............',
  ],
  field_repair: [
    '............',
    '.......www..',
    '......ww....',
    '......ww..w.',
    '......wwwww.',
    '.....cwww...',
    '....ccc.....',
    '...ccc......',
    '..ccc.......',
    '.ccc........',
    '.cc.........',
    '............',
  ],
  override: [
    '............',
    '......www...',
    '.....www....',
    '....www.....',
    '...wwwwww...',
    '.....www....',
    '....www.....',
    '...ccc......',
    '..cc........',
    '..c.........',
    '............',
    '............',
  ],
  key: [
    '............',
    '..www.......',
    '.w...w......',
    '.w...wwwwww.',
    '.w...w..w.w.',
    '..www...w.w.',
    '............',
    '............',
    '............',
    '............',
    '............',
    '............',
  ],
  lock: [
    '............',
    '....rrrr....',
    '...r....r...',
    '...r....r...',
    '..rrrrrrrr..',
    '..rrrrrrrr..',
    '..rrr..rrr..',
    '..rrr..rrr..',
    '..rrrrrrrr..',
    '..rrrrrrrr..',
    '............',
    '............',
  ],
};

const iconCache = new Map<string, Sprite>();

export function iconSprite(name: keyof typeof ICONS): Sprite {
  let s = iconCache.get(name);
  if (!s) {
    s = bake(ICONS[name], { w: PAL.white, c: PAL.cyan, r: PAL.red });
    iconCache.set(name, s);
  }
  return s;
}

/** A DOM canvas showing a sprite, scaled up by CSS with crisp pixels. */
export function spriteCanvas(sprite: Sprite, className = 'pix'): HTMLCanvasElement {
  const c = makeCanvas(sprite.width, sprite.height);
  c.className = className;
  c.setAttribute('aria-hidden', 'true');
  ctx2d(c).drawImage(sprite, 0, 0);
  return c;
}
