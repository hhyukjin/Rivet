import { Drone, type Voice } from '../../core/audio';

const BASE: Record<string, number> = { ratio: 210, box: 280, diff: 165 };

/** Gentle gear-mesh whine; pitch follows the (scaled-down) tooth-mesh frequency, level follows playback speed. */
export class GearVoice implements Voice {
  private readonly tone: Drone;
  private readonly tone2: Drone;
  constructor(ctx: AudioContext, out: AudioNode) {
    this.tone = new Drone(ctx, out, { type: 'triangle', freq: 210, filter: 'lowpass', filterFreq: 1400, noise: 0.04 });
    this.tone2 = new Drone(ctx, out, { type: 'sine', freq: 420, filter: 'lowpass', filterFreq: 2000 });
  }

  /** speed: playback speed multiplier while playing (0 when paused). */
  update(section: string, speed: number): void {
    const f = (BASE[section] ?? 200) * (0.75 + 0.25 * speed);
    const lvl = speed > 0 ? Math.min(1, 0.4 + 0.5 * speed) : 0;
    this.tone.setFreq(f);
    this.tone.setGain(0.035 * lvl);
    this.tone2.setFreq(f * 2.01);
    this.tone2.setGain(0.012 * lvl);
  }

  dispose(): void {
    this.tone.dispose();
    this.tone2.dispose();
  }
}
