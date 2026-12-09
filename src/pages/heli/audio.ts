import { Drone, pulse, type Voice } from '../../core/audio';

const BLADES = 4;

/** Blade-slap pulses at (scaled) blade-passage frequency plus collective-driven downwash noise. */
export class HeliVoice implements Voice {
  private readonly wash: Drone;
  private phase = 0;
  constructor(private readonly ctx: AudioContext, private readonly out: AudioNode) {
    this.wash = new Drone(ctx, out, { type: 'sine', osc: 0, noise: 1, filter: 'lowpass', filterFreq: 500 });
  }

  /** frac: rotor speed fraction (slow-motion), coll: collective -1..1. */
  update(dt: number, frac: number, coll: number): void {
    const hz = (BLADES * 400 * frac) / 60; // real blade passage ~ 26 Hz at 100 %
    const c = (coll + 1) / 2;
    this.wash.setFilter(260 + 700 * frac);
    this.wash.setGain(frac > 0.02 ? 0.16 * Math.sqrt(frac) * (0.3 + 0.7 * c) : 0);
    if (frac < 0.02) return;
    this.phase += hz * Math.min(dt, 0.1);
    let n = 0;
    const amp = (0.25 + 0.3 * c) / (1 + hz / 10);
    while (this.phase >= 1 && n < 4) {
      this.phase -= 1;
      pulse(this.out, this.ctx.currentTime + 0.003 + n * 0.002, { freq: 85, decay: 0.07, gain: amp, noise: 0.9, noiseFreq: 700, sweep: 0.6 });
      n++;
    }
    if (this.phase >= 1) this.phase = 0;
  }

  dispose(): void {
    this.wash.dispose();
  }
}
