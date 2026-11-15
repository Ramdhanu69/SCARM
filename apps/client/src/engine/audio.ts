// All sound is synthesised with WebAudio: square/triangle beeps and filtered noise. No audio files.
const MUTE_KEY = 'scram.muted';

type Wave = 'square' | 'triangle' | 'sawtooth' | 'sine';

interface ToneOpts {
  type?: Wave;
  vol?: number;
  /** Start offset in seconds from now. */
  at?: number;
  /** Glide to this frequency over the note. */
  to?: number;
}

export type SfxName =
  | 'ui'
  | 'open'
  | 'close'
  | 'jump'
  | 'land'
  | 'ok'
  | 'bad'
  | 'solved'
  | 'zone'
  | 'tick'
  | 'go'
  | 'telegraph'
  | 'laugh'
  | 'laughLong'
  | 'key'
  | 'turn'
  | 'ability'
  | 'notice'
  | 'victory'
  | 'meltdown'
  | 'quake'
  | 'steam';

const NOTE = (semitonesFromA4: number): number => 440 * 2 ** (semitonesFromA4 / 12);

class Sfx {
  muted = false;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private alarmTimer: number | null = null;
  private alarmUntil = 0;

  constructor() {
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      // storage can be blocked; sound simply starts unmuted
    }
  }

  /** Browsers only allow audio after a user gesture: call from any click or key press. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    try {
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
    } catch {
      this.ctx = null;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    try {
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      // ignore
    }
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : 0.5, this.ctx.currentTime, 0.02);
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  private tone(freq: number, dur: number, o: ToneOpts = {}): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted) return;
    const t0 = ctx.currentTime + (o.at ?? 0);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = o.type ?? 'square';
    osc.frequency.setValueAtTime(freq, t0);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t0 + dur);
    const vol = o.vol ?? 0.18;
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(vol, t0 + 0.005);
    gain.gain.setValueAtTime(vol, t0 + Math.max(0.006, dur - 0.02));
    gain.gain.linearRampToValueAtTime(0, t0 + dur);
    osc.connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private noise(dur: number, vol: number, cutoff: number, at = 0, cutoffTo?: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted) return;
    const t0 = ctx.currentTime + at;
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff, t0);
    if (cutoffTo) filter.frequency.exponentialRampToValueAtTime(cutoffTo, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.linearRampToValueAtTime(0, t0 + dur);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(t0);
  }

  private seq(notes: number[], step: number, o: ToneOpts = {}): void {
    notes.forEach((n, i) => this.tone(NOTE(n), step * 0.95, { ...o, at: (o.at ?? 0) + i * step }));
  }

  /** A pixel "ha-ha-ha": short square blips that each dip in pitch, one per frequency. */
  private laugh(freqs: number[], at: number, drawnOut = false): void {
    freqs.forEach((f, i) => {
      const last = drawnOut && i === freqs.length - 1;
      this.tone(f, last ? 0.24 : 0.07, { to: f * (last ? 0.7 : 0.84), vol: 0.13, at: at + i * 0.11 });
    });
  }

  play(name: SfxName): void {
    switch (name) {
      case 'ui':
        return this.tone(880, 0.04, { vol: 0.1 });
      case 'open':
        return this.seq([7, 14], 0.05, { vol: 0.12 });
      case 'close':
        return this.seq([14, 7], 0.05, { vol: 0.12 });
      case 'jump':
        return this.tone(300, 0.11, { to: 620, vol: 0.1 });
      case 'land':
        return this.noise(0.05, 0.12, 900);
      case 'ok':
        return this.seq([3, 7, 10, 15], 0.07, { vol: 0.16 });
      case 'bad':
        this.tone(160, 0.28, { type: 'sawtooth', to: 90, vol: 0.2 });
        return this.tone(113, 0.28, { type: 'square', to: 70, vol: 0.1 });
      case 'solved':
        return this.seq([3, 7, 10, 15, 19, 22], 0.07, { vol: 0.15, type: 'triangle' });
      case 'zone':
        this.seq([3, 3, 3, 10], 0.11, { vol: 0.16 });
        return this.seq([15, 14, 15, 22], 0.11, { vol: 0.14, at: 0.44, type: 'triangle' });
      case 'tick':
        return this.tone(1000, 0.035, { vol: 0.12 });
      case 'go':
        return this.tone(1500, 0.3, { vol: 0.16 });
      case 'telegraph':
        return this.seq([12, 9, 6], 0.13, { vol: 0.16, type: 'triangle' });
      case 'laugh':
        return this.laugh([659, 587, 523, 440], 0);
      case 'laughLong':
        // Starts a beat late so it is heard after the crisis's own sound.
        this.laugh([784, 698, 622, 554], 0.3);
        return this.laugh([659, 587, 523, 466, 392], 0.82, true);
      case 'key':
        this.tone(1300, 0.02, { vol: 0.12 });
        return this.tone(320, 0.07, { vol: 0.14, at: 0.03 });
      case 'turn':
        return this.tone(200, 0.35, { to: 900, vol: 0.16, type: 'sawtooth' });
      case 'ability':
        return this.seq([10, 17, 22], 0.06, { vol: 0.14, type: 'triangle' });
      case 'notice':
        return this.seq([12, 12], 0.09, { vol: 0.1, type: 'triangle' });
      case 'quake':
        return this.noise(0.9, 0.35, 220, 0, 60);
      case 'steam':
        return this.noise(1.2, 0.16, 5200, 0, 1800);
      case 'victory':
        this.seq([3, 7, 10, 15, 10, 15, 19, 22, 19, 22, 27], 0.12, { vol: 0.16 });
        return this.seq([-9, -9, -2, -2, 3, 3, 7, 7, 10, 10, 15], 0.12, { vol: 0.1, type: 'triangle' });
      case 'meltdown':
        this.noise(3, 0.5, 4000, 0, 80);
        this.tone(420, 2.6, { to: 35, type: 'sawtooth', vol: 0.22 });
        return this.tone(210, 2.6, { to: 30, type: 'square', vol: 0.12 });
    }
  }

  /** Two-tone siren for `ms` milliseconds. Calling again extends it; 0 stops it. */
  alarm(ms: number): void {
    this.alarmUntil = ms > 0 ? Math.max(this.alarmUntil, performance.now() + ms) : 0;
    if (ms <= 0 || this.alarmTimer !== null) return;
    let hi = true;
    const beat = (): void => {
      if (performance.now() >= this.alarmUntil) {
        if (this.alarmTimer !== null) window.clearInterval(this.alarmTimer);
        this.alarmTimer = null;
        return;
      }
      this.tone(hi ? 660 : 495, 0.3, { vol: 0.13 });
      hi = !hi;
    };
    beat();
    this.alarmTimer = window.setInterval(beat, 340);
  }
}

export const sfx = new Sfx();
