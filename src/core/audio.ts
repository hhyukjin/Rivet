/**
 * Shared WebAudio engine (no audio files). One lazily-created AudioContext, muted by default,
 * persisted in localStorage ('rivet-sound'). Pages attach voices with `audio.attach(factory)`;
 * the voice only exists while sound is on and the context is running, and is disposed on mute/unmount.
 */
const KEY = 'rivet-sound';
const MASTER = 0.25;

export interface Voice {
  dispose(): void;
}
export interface Attachment<T extends Voice> {
  /** The live voice, or null while muted / before the first user gesture. */
  readonly v: T | null;
  dispose(): void;
}

type Listener = (on: boolean) => void;

let _on = false;
try {
  _on = localStorage.getItem(KEY) === '1';
} catch {
  /* storage unavailable */
}
let _ctx: AudioContext | null = null;
let _master: GainNode | null = null;
let _noise: AudioBuffer | null = null;
const listeners = new Set<Listener>();
const attachments = new Set<Attach<Voice>>();
const drones = new Set<Drone>();
let gestureArmed = false;

class Attach<T extends Voice> implements Attachment<T> {
  v: T | null = null;
  private killT = 0;
  private gone = false;
  constructor(private readonly factory: (ctx: AudioContext, out: GainNode) => T) {
    attachments.add(this as Attach<Voice>);
    this.sync();
  }
  sync(): void {
    if (this.gone) return;
    if (_on && _ctx && _master) {
      if (this.killT) {
        clearTimeout(this.killT);
        this.killT = 0;
      }
      if (!this.v) this.v = this.factory(_ctx, _master);
    } else if (this.v && !this.killT) {
      // let the master fade finish, then stop the voice
      this.killT = window.setTimeout(() => {
        this.killT = 0;
        this.v?.dispose();
        this.v = null;
      }, 260);
    }
  }
  dispose(): void {
    if (this.gone) return;
    this.gone = true;
    if (this.killT) clearTimeout(this.killT);
    this.v?.dispose();
    this.v = null;
    attachments.delete(this as Attach<Voice>);
  }
}

function ensureCtx(): AudioContext | null {
  if (_ctx) return _ctx;
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  _ctx = new AC();
  _master = _ctx.createGain();
  _master.gain.value = 0;
  // soft limiter so layered voices cannot clip
  const comp = _ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 12;
  comp.ratio.value = 6;
  _master.connect(comp);
  comp.connect(_ctx.destination);
  return _ctx;
}

function applyState(): void {
  if (_on) {
    const c = ensureCtx();
    if (c && _master) {
      void c.resume().catch(() => undefined);
      _master.gain.cancelScheduledValues(c.currentTime);
      _master.gain.setTargetAtTime(MASTER, c.currentTime, 0.06);
    }
  } else if (_ctx && _master) {
    _master.gain.cancelScheduledValues(_ctx.currentTime);
    _master.gain.setTargetAtTime(0, _ctx.currentTime, 0.04);
    const c = _ctx;
    window.setTimeout(() => {
      if (!_on && c.state === 'running') void c.suspend().catch(() => undefined);
    }, 400);
  }
  for (const a of attachments) a.sync();
  for (const fn of listeners) fn(_on);
}

function armGesture(): void {
  if (gestureArmed || _ctx) return;
  gestureArmed = true;
  const go = (): void => {
    window.removeEventListener('pointerdown', go, true);
    window.removeEventListener('keydown', go, true);
    gestureArmed = false;
    if (_on) applyState();
  };
  window.addEventListener('pointerdown', go, true);
  window.addEventListener('keydown', go, true);
}

document.addEventListener('visibilitychange', () => {
  if (!_ctx) return;
  if (document.hidden) void _ctx.suspend().catch(() => undefined);
  else if (_on) void _ctx.resume().catch(() => undefined);
});

/** Looping white-noise buffer shared by all voices (2 s, created once per context). */
export function createNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  if (_noise && _noise.sampleRate === ctx.sampleRate) return _noise;
  const len = Math.floor(ctx.sampleRate * 2);
  const b = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  _noise = b;
  return b;
}

export interface PulseOpts {
  freq?: number; // body sine (Hz); 0 / omitted = noise only
  decay?: number; // seconds
  gain?: number;
  noise?: number; // noise level relative to gain
  noiseFreq?: number; // noise filter centre (Hz)
  noiseType?: BiquadFilterType;
  sweep?: number; // end freq = freq * sweep (default 0.5)
}

/** One-shot thump/click scheduled at `time` (AudioContext time). Nodes free themselves after stop. */
export function pulse(out: AudioNode, time: number, o: PulseOpts = {}): void {
  const ctx = out.context as AudioContext;
  const decay = o.decay ?? 0.12;
  const gain = o.gain ?? 0.3;
  const end = time + decay * 1.6 + 0.03;
  if (o.freq) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.setValueAtTime(o.freq, time);
    osc.frequency.exponentialRampToValueAtTime(Math.max(10, o.freq * (o.sweep ?? 0.5)), time + decay);
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gain, time + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0003, time + decay);
    osc.connect(g).connect(out);
    osc.start(time);
    osc.stop(end);
  }
  if (o.noise) {
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx);
    const f = ctx.createBiquadFilter();
    f.type = o.noiseType ?? 'lowpass';
    f.frequency.value = o.noiseFreq ?? 600;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gain * o.noise, time + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0003, time + decay);
    src.connect(f).connect(g).connect(out);
    src.start(time, Math.random() * 1.8);
    src.stop(end);
  }
}

export interface DroneOpts {
  type?: OscillatorType;
  freq?: number;
  osc?: number; // oscillator level (0..1)
  noise?: number; // noise level (0..1)
  filter?: BiquadFilterType;
  filterFreq?: number;
  q?: number;
}

/** Continuous voice: oscillator + filtered noise -> filter -> gain. All setters are smoothed. */
export class Drone implements Voice {
  private readonly osc: OscillatorNode;
  private readonly src: AudioBufferSourceNode;
  private readonly oscG: GainNode;
  private readonly noiseG: GainNode;
  private readonly filt: BiquadFilterNode;
  private readonly g: GainNode;
  private readonly last = new Map<AudioParam, number>();
  private dead = false;

  constructor(private readonly ctx: AudioContext, out: AudioNode, o: DroneOpts = {}) {
    this.osc = ctx.createOscillator();
    this.osc.type = o.type ?? 'sawtooth';
    this.osc.frequency.value = o.freq ?? 100;
    this.src = ctx.createBufferSource();
    this.src.buffer = createNoiseBuffer(ctx);
    this.src.loop = true;
    this.oscG = ctx.createGain();
    this.oscG.gain.value = o.osc ?? 1;
    this.noiseG = ctx.createGain();
    this.noiseG.gain.value = o.noise ?? 0;
    this.filt = ctx.createBiquadFilter();
    this.filt.type = o.filter ?? 'lowpass';
    this.filt.frequency.value = o.filterFreq ?? 1000;
    this.filt.Q.value = o.q ?? 0.7;
    this.g = ctx.createGain();
    this.g.gain.value = 0;
    this.osc.connect(this.oscG).connect(this.filt);
    this.src.connect(this.noiseG).connect(this.filt);
    this.filt.connect(this.g).connect(out);
    this.osc.start();
    this.src.start(0, Math.random() * 1.8);
    drones.add(this);
  }

  private set(p: AudioParam, v: number, tc: number): void {
    const l = this.last.get(p);
    if (l !== undefined && Math.abs(v - l) <= Math.abs(l) * 0.004 + 1e-5) return;
    this.last.set(p, v);
    p.setTargetAtTime(v, this.ctx.currentTime, tc);
  }
  setFreq(f: number, tc = 0.05): void { this.set(this.osc.frequency, f, tc); }
  setGain(g: number, tc = 0.06): void { this.set(this.g.gain, g, tc); }
  setFilter(f: number, tc = 0.06): void { this.set(this.filt.frequency, f, tc); }
  setNoise(n: number, tc = 0.06): void { this.set(this.noiseG.gain, n, tc); }
  setOsc(n: number, tc = 0.06): void { this.set(this.oscG.gain, n, tc); }

  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    drones.delete(this);
    try {
      this.osc.stop();
      this.src.stop();
    } catch {
      /* already stopped */
    }
    this.osc.disconnect();
    this.src.disconnect();
    this.oscG.disconnect();
    this.noiseG.disconnect();
    this.filt.disconnect();
    this.g.disconnect();
  }
}

export const audio = {
  isOn: (): boolean => _on,
  /** Turn sound on/off. Call from a user gesture when turning on so the context may start. */
  setOn(on: boolean): void {
    _on = on;
    try {
      localStorage.setItem(KEY, on ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (on && !_ctx && !navigator.userActivation?.isActive) armGesture();
    applyState();
  },
  toggle(): boolean {
    audio.setOn(!_on);
    return _on;
  },
  onChange(fn: Listener): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** The AudioContext, or null until the first gesture after unmuting. */
  ctx: (): AudioContext | null => _ctx,
  /** Master output node (null until the context exists). */
  out: (): GainNode | null => _master,
  /** Create a page voice whenever sound is on; disposed when muted or on `dispose()`. */
  attach<T extends Voice>(factory: (ctx: AudioContext, out: GainNode) => T): Attachment<T> {
    return new Attach(factory);
  },
  /** Live voice counts (diagnostics). */
  voices: (): { attached: number; drones: number } => ({
    attached: [...attachments].filter((a) => a.v).length,
    drones: drones.size,
  }),
  init(): void {
    if (_on) armGesture();
  },
};

if (import.meta.env.DEV) {
  (window as unknown as { __audio: unknown }).__audio = {
    get state() { return _ctx?.state ?? 'none'; },
    get on() { return _on; },
    get master() { return _master?.gain.value ?? null; },
    voices: () => audio.voices(),
    attachments: () => attachments.size,
    ctx: () => _ctx,
  };
}
