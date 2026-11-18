import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlayerView } from '@scram/shared';
import { openLock } from '../src/hud/lock';
import type { PlayClient } from '../src/net/play';

vi.mock('../src/engine/audio', () => ({ sfx: { play: vi.fn() } }));

const SENTENCE = 'I am a disgrace to this reactor';
const viewWith = (done: number, endsAt: number): PlayerView => ({ sabotage: { lock: { sentence: SENTENCE, done, repeats: 3, endsAt }, lie: null } }) as unknown as PlayerView;

function setup(ack: { ok: boolean; error?: string } = { ok: true }) {
  const send = vi.fn(async (_event: string, _data: unknown) => ack);
  const client = { clock: { now: (t: number) => t }, send } as unknown as PlayClient;
  const lock = openLock(client);
  const field = lock.overlay.root.querySelector<HTMLInputElement>('.lock-input')!;
  const enter = (text: string): void => {
    field.value = text;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
  };
  const text = (selector: string): string | null | undefined => lock.overlay.root.querySelector(selector)?.textContent;
  return { send, lock, field, enter, text };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('Humiliation Lock prompt', () => {
  it('shows the sentence and the progress the server reports', () => {
    const { lock, text } = setup();
    lock.update(viewWith(1, Date.now() + 90_000));
    expect(text('.lock-sentence')).toBe(SENTENCE);
    expect(text('.lock-count')).toBe('Typed correctly 1 of 3 times in a row.');
    lock.update(viewWith(2, Date.now() + 80_000));
    expect(text('.lock-count')).toBe('Typed correctly 2 of 3 times in a row.');
  });

  it('sends exactly what was typed when Enter is pressed, then clears the box', async () => {
    const { send, field, enter, text } = setup();
    enter('  i am a disgrace to this reactor ');
    expect(send).toHaveBeenCalledWith('sabotage:typed', { text: '  i am a disgrace to this reactor ' });
    await vi.waitFor(() => expect(field.value).toBe(''));
    expect(text('.lock-status')).toBe('');
  });

  it('sends nothing for an empty box, and one attempt at a time', async () => {
    const { send, field, enter } = setup();
    enter('   ');
    expect(send).not.toHaveBeenCalled();
    enter('first');
    enter('second');
    expect(send).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(field.value).toBe(''));
  });

  it('says why when the server refuses the attempt', async () => {
    const { enter, text } = setup({ ok: false, error: 'wrong_sentence' });
    enter('nope');
    await vi.waitFor(() => expect(text('.lock-status')).toContain('count starts over'));
  });

  it('refuses pasted and dropped text but not typing', () => {
    const { field } = setup();
    for (const kind of ['paste', 'drop']) {
      const ev = new Event(kind, { cancelable: true, bubbles: true });
      field.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    const before = (inputType: string): boolean => {
      const ev = new InputEvent('beforeinput', { inputType, data: 'a', cancelable: true });
      field.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(before('insertText')).toBe(false);
    expect(before('insertFromPaste')).toBe(true);
    expect(before('insertFromDrop')).toBe(true);
  });

  it('counts down to the release and stops its timer once the panel is gone', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { lock, text } = setup();
    lock.update(viewWith(0, 1_000_000 + 90_000));
    expect(text('.panel-sub')).toBe('MURPHY lets go in 90s');
    vi.advanceTimersByTime(10_000);
    expect(text('.panel-sub')).toBe('MURPHY lets go in 80s');
    lock.overlay.close();
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
