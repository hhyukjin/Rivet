import { Drone, type Voice } from '../../core/audio';

/** Turbofan: N2 whine, N1 fan buzz, thrust rumble, starter spool-up. Silent when stopped. */
export class JetVoice implements Voice {
  private readonly whine: Drone;
  private readonly fan: Drone;
  private readonly rumble: Drone;
  private readonly starter: Drone;
  constructor(ctx: AudioContext, out: AudioNode) {
    this.whine = new Drone(ctx, out, { type: 'sawtooth', freq: 600, filter: 'bandpass', filterFreq: 1500, q: 5, noise: 0.1 });
    this.fan = new Drone(ctx, out, { type: 'square', freq: 90, filter: 'lowpass', filterFreq: 500, noise: 0.05 });
    this.rumble = new Drone(ctx, out, { type: 'sine', osc: 0, noise: 1, filter: 'lowpass', filterFreq: 200 });
    this.starter = new Drone(ctx, out, { type: 'sawtooth', freq: 150, filter: 'bandpass', filterFreq: 600, q: 3, noise: 0.2 });
  }

  update(n1: number, n2: number, thrustKN: number, state: string, type: 'turbojet' | 'turbofan' | 'turboprop' = 'turbofan', ab = 0, maxThrust = 130): void {
    const on = n2 > 0.01;
    const f2 = 500 + 2900 * n2;
    this.whine.setFreq(f2);
    this.whine.setFilter(f2 * 1.6);
    this.whine.setGain(on ? 0.05 * Math.pow(n2, 1.4) * (type === 'turbojet' ? 1.6 : type === 'turboprop' ? 0.7 : 1) : 0);
    if (type === 'turboprop') {
      // propeller blade-passage frequency: rpm/60 * blades (~100 Hz at 1200 rpm, 5 blades), low buzz
      this.fan.setFreq((n1 * 1200 * 5) / 60);
      this.fan.setFilter(220 + 300 * n1);
      this.fan.setGain(n1 > 0.01 ? 0.09 * Math.pow(n1, 1.1) : 0);
    } else if (type === 'turbojet') {
      this.fan.setFreq(70 + 120 * n1);
      this.fan.setFilter(300 + 700 * n1);
      this.fan.setGain(n1 > 0.01 ? 0.03 * n1 : 0);
    } else {
      this.fan.setFreq(55 + 190 * n1);
      this.fan.setFilter(250 + 900 * n1);
      this.fan.setGain(n1 > 0.01 ? 0.05 * Math.pow(n1, 1.2) : 0);
    }
    const th = Math.min(1, thrustKN / maxThrust);
    const roar = type === 'turbojet' ? 1.5 + 0.5 * ab : type === 'turboprop' ? 0.45 : 1;
    this.rumble.setFilter(140 + (type === 'turbojet' ? 700 : 420) * th + 300 * ab);
    this.rumble.setGain(on ? (0.05 + 0.4 * th + 0.08 * n2) * roar : 0);
    const st = state === 'starting' && n2 < 0.28;
    this.starter.setFreq(140 + 1500 * n2);
    this.starter.setFilter(400 + 2200 * n2);
    this.starter.setGain(st ? 0.045 : 0, 0.15);
  }

  dispose(): void {
    this.whine.dispose();
    this.fan.dispose();
    this.rumble.dispose();
    this.starter.dispose();
  }
}
