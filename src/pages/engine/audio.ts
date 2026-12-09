import { pulse, Drone, type Voice } from '../../core/audio';

/** Firing thumps: one pulse each time the crank passes a firing TDC (every 180 deg in a 4-cyl 4-stroke). */
export class EngineVoice implements Voice {
  private prev = -1;
  private n = 0;
  private readonly hum: Drone;
  constructor(private readonly ctx: AudioContext, private readonly out: AudioNode) {
    this.hum = new Drone(ctx, out, { type: 'sine', freq: 50, noise: 0.1, filter: 'lowpass', filterFreq: 220 });
  }

  /** theta: crank angle 0..720, rpm: learning rpm. */
  update(theta: number, rpm: number, diesel: boolean): void {
    const prev = this.prev;
    this.prev = theta;
    // blend into a steady hum when thumps overlap (>~9 per second)
    const rate = rpm / 30;
    const blend = Math.min(1, Math.max(0, (rate - 6) / 10));
    this.hum.setFreq(rate * 2 + 40);
    this.hum.setGain(0.06 * blend);
    if (prev < 0) return;
    let fwd = theta - prev;
    if (fwd < -360) fwd += 720;
    if (fwd <= 0 || fwd > 120) return; // paused, scrubbed or stepping backwards
    const a = Math.floor(prev / 180);
    const b = Math.floor((prev + fwd) / 180);
    const cnt = Math.min(3, b - a);
    const t0 = this.ctx.currentTime;
    for (let i = 0; i < cnt; i++) {
      const slot = (this.n++ % 4) as 0 | 1 | 2 | 3;
      const g = (1 - 0.55 * blend) * (0.9 + 0.1 * (slot & 1));
      const t = t0 + 0.004 + i * 0.002;
      if (diesel) {
        pulse(this.out, t, { freq: 52 + slot * 3, decay: 0.16, gain: 0.5 * g, noise: 0.3, noiseFreq: 300 });
        pulse(this.out, t, { decay: 0.02, gain: 0.35 * g, noise: 1, noiseFreq: 2600, noiseType: 'bandpass' });
        pulse(this.out, t + 0.028, { freq: 110, decay: 0.05, gain: 0.18 * g, sweep: 0.7 });
      } else {
        pulse(this.out, t, { freq: 72 + slot * 4, decay: 0.12, gain: 0.45 * g, noise: 0.45, noiseFreq: 500 });
      }
    }
  }

  dispose(): void {
    this.hum.dispose();
  }
}
