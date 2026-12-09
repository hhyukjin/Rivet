/** Small allocation-free math helpers. */

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const inverseLerp = (a: number, b: number, v: number): number => (a === b ? 0 : (v - a) / (b - a));
export const remap = (v: number, inLo: number, inHi: number, outLo: number, outHi: number): number =>
  lerp(outLo, outHi, inverseLerp(inLo, inHi, v));

/** Frame-rate independent exponential smoothing. `lambda` ≈ 1/τ (higher = snappier). */
export const damp = (current: number, target: number, lambda: number, dt: number): number =>
  dt <= 0 ? current : lerp(current, target, 1 - Math.exp(-lambda * dt));

export const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};
export const easeInOut = (t: number): number => t * t * (3 - 2 * t);

export const degToRad = (d: number): number => d * DEG;
export const radToDeg = (r: number): number => r / DEG;

/** Positive modulo (wrap `v` into [0, m)). */
export const wrap = (v: number, m: number): number => ((v % m) + m) % m;

/** Shortest signed angular difference b - a, in radians, within (-π, π]. */
export const angleDiff = (a: number, b: number): number => {
  const d = wrap(b - a + Math.PI, TAU) - Math.PI;
  return d;
};
