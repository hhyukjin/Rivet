import { Drone, pulse, type Voice } from './audio';

export interface MachineState {
  rpm01: number; // engine speed 0..1
  flow01: number; // hydraulic actuator flow 0..1
  soil: number; // 0..1 pour/dig noise intensity (0 = none)
  gravel?: boolean; // brighter, coarser pour noise
  winch?: number; // signed hoist speed -1..1
}

/** Shared construction-machine voice: diesel idle hum, hydraulic whine, soil noise, winch tone. */
export class MachineSound implements Voice {
  private readonly hum: Drone;
  private readonly whine: Drone;
  private readonly soil: Drone;
  private readonly winch: Drone;
  private chugT = 0;

  constructor(private readonly ctx: AudioContext, private readonly out: AudioNode, private readonly diesel = true) {
    this.hum = new Drone(ctx, out, { type: 'sawtooth', freq: 40, filter: 'lowpass', filterFreq: 200, noise: 0.25, osc: 0.8 });
    this.whine = new Drone(ctx, out, { type: 'triangle', freq: 600, filter: 'bandpass', filterFreq: 1200, q: 2.5, osc: 1 });
    this.soil = new Drone(ctx, out, { type: 'sine', osc: 0, noise: 1, filter: 'bandpass', filterFreq: 900, q: 0.8 });
    this.winch = new Drone(ctx, out, { type: 'triangle', freq: 150, filter: 'lowpass', filterFreq: 700, noise: 0.15 });
  }

  update(dt: number, s: MachineState): void {
    const r = s.rpm01;
    this.hum.setFreq(34 + 46 * r);
    this.hum.setFilter(160 + 220 * r);
    this.hum.setGain((this.diesel ? 0.1 : 0.04) + 0.07 * r);
    const f = s.flow01;
    this.whine.setFreq(520 + 900 * f);
    this.whine.setFilter(900 + 900 * f);
    this.whine.setGain(f > 0.02 ? 0.035 * Math.pow(f, 0.7) : 0);
    const k = s.soil;
    this.soil.setFilter(s.gravel ? 1600 : 800);
    this.soil.setGain(k > 0 ? 0.2 * k * (0.45 + Math.random() * 0.9) : 0, 0.03);
    const w = Math.abs(s.winch ?? 0);
    this.winch.setFreq(110 + 160 * w);
    this.winch.setGain(w > 0.02 ? 0.05 * Math.min(1, w) : 0);
    // occasional diesel "chug" so the idle is not a pure drone
    if (this.diesel) {
      this.chugT -= dt;
      if (this.chugT <= 0) {
        this.chugT = 0.16 - 0.07 * r;
        pulse(this.out, this.ctx.currentTime + 0.005, { freq: 70 + 30 * r, decay: 0.07, gain: 0.05, noise: 0.5, noiseFreq: 400 });
      }
    }
  }

  dispose(): void {
    this.hum.dispose();
    this.whine.dispose();
    this.soil.dispose();
    this.winch.dispose();
  }
}
