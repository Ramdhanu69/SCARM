// Keyboard input mapped to game actions. Typing in a form field never moves the character.
export type Action =
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'jump'
  | 'interact'
  | 'cancel'
  | 'ability1'
  | 'ability2'
  | 'ability3'
  | 'ability4'
  | 'mute'
  | 'debug'
  | 'help';

const KEYS: Record<string, Action> = {
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  Space: 'jump',
  KeyE: 'interact',
  Enter: 'interact',
  NumpadEnter: 'interact',
  Escape: 'cancel',
  Digit1: 'ability1',
  Digit2: 'ability2',
  Digit3: 'ability3',
  Digit4: 'ability4',
  KeyM: 'mute',
  F3: 'debug',
  Backquote: 'debug',
  KeyH: 'help',
};

const SCROLL_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space']);

/** Form fields swallow every key; a focused button only keeps the keys that activate it. */
function swallows(target: EventTarget | null, action: Action): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
  return /^(BUTTON|A|SUMMARY)$/.test(el.tagName) && (action === 'interact' || action === 'jump');
}

export class Input {
  /** When false (an overlay has focus) movement keys are ignored; `cancel` still fires. */
  enabled = true;
  private readonly held = new Set<Action>();
  private readonly queue = new Set<Action>();
  private readonly off: (() => void)[] = [];

  constructor(target: Window = window) {
    const down = (e: KeyboardEvent): void => {
      const action = KEYS[e.code];
      if (!action || e.ctrlKey || e.metaKey || e.altKey) return;
      if (action === 'cancel') {
        this.queue.add('cancel');
        return;
      }
      if (!this.enabled || swallows(e.target, action)) return;
      if (SCROLL_KEYS.has(e.code) || e.code === 'F3') e.preventDefault();
      if (!e.repeat) this.queue.add(action);
      this.held.add(action);
    };
    const up = (e: KeyboardEvent): void => {
      const action = KEYS[e.code];
      if (action) this.held.delete(action);
    };
    const clear = (): void => this.held.clear();
    target.addEventListener('keydown', down);
    target.addEventListener('keyup', up);
    target.addEventListener('blur', clear);
    this.off.push(
      () => target.removeEventListener('keydown', down),
      () => target.removeEventListener('keyup', up),
      () => target.removeEventListener('blur', clear),
    );
  }

  isHeld(a: Action): boolean {
    return this.enabled && this.held.has(a);
  }

  /** True once per key press. */
  pressed(a: Action): boolean {
    return this.queue.delete(a);
  }

  /** Call at the end of a simulation step so unhandled presses do not fire later. */
  endStep(): void {
    this.queue.clear();
  }

  release(): void {
    this.held.clear();
    this.queue.clear();
  }

  dispose(): void {
    for (const f of this.off) f();
  }
}
