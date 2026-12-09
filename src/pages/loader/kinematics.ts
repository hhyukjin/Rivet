/**
 * Wheel loader kinematics (no THREE dependency, no per-call allocation).
 *
 * Planar linkage frame "F" (front frame): f = forward from the hinge pin (the -Z axis in the scene), y = up from the ground.
 * Angles are CCW in the (f, y) plane, i.e. a rotation about +X in scene coordinates.
 *
 * Z-bar linkage (4-bar solved every frame):
 *   frame pivot A --(lift arm, angle th)--> bucket pin K, bellcrank pivot C on the arm.
 *   tilt cylinder:  frame pin T -> bellcrank pin D          (length Lc, input)
 *   bellcrank:      rigid body C-D-E (angle phi)
 *   tilt link:      E -> bucket lug G                       (fixed length)
 *   bucket:         rigid body K-G (+ tip), angle ab (absolute)
 * Lift cylinder:    frame pin S -> arm pin Q (length follows th).
 */

export const D2R = Math.PI / 180;

export const GEO = {
  /** Axle to hinge distances (m): rear axle -> hinge, hinge -> front axle. */
  Lr: 1.7,
  Lf: 1.7,
  track: 2.2,
  wheelR: 0.82,
  tireW: 0.55,
  /** Lift arm pivot on the front frame (f, y). */
  A: [0.95, 2.25],
  /** Arm-local (u along the arm reference, w up) points. */
  K: [3.45, -0.05],
  C: [1.5, 0.25],
  /** Bellcrank-local offsets at phi = 0: cylinder pin D, link pin E. */
  d: [0.162, -0.677],
  e: [-0.007, 0.672],
  /** Bucket-local offset of the link lug (above/behind the pin) at ab = 0. */
  g: [0.064, 0.514],
  /** Tilt-cylinder base on the front-frame tower. */
  T: [0.351, 1.815],
  link: 2.126,
  /** Lift cylinder: base on the frame, rod pin on the arm (arm-local). */
  S: [0.8, 1.0],
  Q: [1.45, -0.25],
  /** Bucket-local geometry (neutral = floor horizontal). */
  heel: [-0.1, -0.62],
  tip: [1.4, -0.62],
  top: [0.55, 0.95],
  width: 3.0,
  /** Steering cylinder lugs (rear frame lug: x, z behind the hinge; front frame lug: x, z ahead (negative) of the hinge). */
  steerR: [0.95, 0.65],
  steerF: [0.3, -0.35],
} as const;

export const LIM = {
  /** Lift arm angle limits (rad, CCW). */
  th: { min: -28 * D2R, max: 38 * D2R },
  /** Tilt cylinder length limits (m). */
  lc: { min: 1.9, max: 2.62 },
  /** Hinge angle limit (rad). */
  steer: 40 * D2R,
} as const;

/** Maximum rates: arm (rad/s), tilt cylinder (m/s), steering (rad/s). */
export const RATE = { lift: 0.34, tilt: 0.42, steer: 0.55 };

export const MAX_LOAD = 3.0; // m3
export const GRAVEL_DENSITY = 1700; // kg/m3 (loose gravel)
export const VMAX = 5.5; // m/s forward (about 20 km/h)

const sqrt = Math.sqrt;
const hypot = Math.hypot;
const cos = Math.cos;
const sin = Math.sin;
const atan2 = Math.atan2;

/** Circle-circle intersection. Writes into `out`; returns false when the circles do not meet. */
function circ(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number, sign: number, out: number[]): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const d = hypot(dx, dy);
  if (d > r0 + r1 || d < Math.abs(r0 - r1) || d < 1e-9) return false;
  const a = (r0 * r0 - r1 * r1 + d * d) / (2 * d);
  const hh = sqrt(Math.max(0, r0 * r0 - a * a));
  out[0] = x0 + (a * dx) / d - (sign * hh * dy) / d;
  out[1] = y0 + (a * dy) / d + (sign * hh * dx) / d;
  return true;
}
const tmp = [0, 0];
const SD = 1;
const SG = -1;
const dLen = hypot(GEO.d[0], GEO.d[1]);
const gLen = hypot(GEO.g[0], GEO.g[1]);
const dAng = atan2(GEO.d[1], GEO.d[0]);
const gAng = atan2(GEO.g[1], GEO.g[0]);

/** Solved loader linkage pose (all points in the front frame (f, y)). */
export class Pose {
  /** Inputs. */
  th = LIM.th.min;
  lc = 2.319;
  /** Outputs. */
  ab = 0; // bucket absolute angle (rad, 0 = floor horizontal, + = roll back)
  phi = 0; // bellcrank absolute angle
  Cf = 0; Cy = 0; // bellcrank pivot
  Kf = 0; Ky = 0; // bucket pin
  Df = 0; Dy = 0; // cylinder pin on bellcrank
  Ef = 0; Ey = 0; // link pin on bellcrank
  Gf = 0; Gy = 0; // bucket lug
  Qf = 0; Qy = 0; // lift cylinder rod pin
  tipF = 0; tipY = 0; // cutting edge
  heelF = 0; heelY = 0;
  lenLift = 0;
  lenTilt = 0;

  /** Solve the 4-bar for (th, lc). Returns false (pose left unchanged) when unreachable. */
  solve(): boolean {
    const th = this.th;
    const c = cos(th);
    const s = sin(th);
    const Cf = GEO.A[0] + c * GEO.C[0] - s * GEO.C[1];
    const Cy = GEO.A[1] + s * GEO.C[0] + c * GEO.C[1];
    const Kf = GEO.A[0] + c * GEO.K[0] - s * GEO.K[1];
    const Ky = GEO.A[1] + s * GEO.K[0] + c * GEO.K[1];
    if (!circ(Cf, Cy, dLen, GEO.T[0], GEO.T[1], this.lc, SD, tmp)) return false;
    const Df = tmp[0];
    const Dy = tmp[1];
    const phi = atan2(Dy - Cy, Df - Cf) - dAng;
    const cp = cos(phi);
    const sp = sin(phi);
    const Ef = Cf + cp * GEO.e[0] - sp * GEO.e[1];
    const Ey = Cy + sp * GEO.e[0] + cp * GEO.e[1];
    if (!circ(Kf, Ky, gLen, Ef, Ey, GEO.link, SG, tmp)) return false;
    const Gf = tmp[0];
    const Gy = tmp[1];
    const ab = atan2(Gy - Ky, Gf - Kf) - gAng;
    this.ab = ab;
    this.phi = phi;
    this.Cf = Cf; this.Cy = Cy; this.Kf = Kf; this.Ky = Ky;
    this.Df = Df; this.Dy = Dy; this.Ef = Ef; this.Ey = Ey; this.Gf = Gf; this.Gy = Gy;
    const ca = cos(ab);
    const sa = sin(ab);
    this.tipF = Kf + ca * GEO.tip[0] - sa * GEO.tip[1];
    this.tipY = Ky + sa * GEO.tip[0] + ca * GEO.tip[1];
    this.heelF = Kf + ca * GEO.heel[0] - sa * GEO.heel[1];
    this.heelY = Ky + sa * GEO.heel[0] + ca * GEO.heel[1];
    this.Qf = GEO.A[0] + c * GEO.Q[0] - s * GEO.Q[1];
    this.Qy = GEO.A[1] + s * GEO.Q[0] + c * GEO.Q[1];
    this.lenLift = hypot(this.Qf - GEO.S[0], this.Qy - GEO.S[1]);
    this.lenTilt = this.lc;
    return true;
  }
}

/** Lift cylinder length at arm angle `th`. */
export function lenLift(th: number): number {
  const c = cos(th);
  const s = sin(th);
  return hypot(GEO.A[0] + c * GEO.Q[0] - s * GEO.Q[1] - GEO.S[0], GEO.A[1] + s * GEO.Q[0] + c * GEO.Q[1] - GEO.S[1]);
}
export const LIFT_STROKE = { min: lenLift(LIM.th.min), max: lenLift(LIM.th.max) };
export const TILT_STROKE = { min: LIM.lc.min, max: LIM.lc.max };

/** Steering cylinder length (side +1 = right, -1 = left) for hinge angle `g` (rad, + = left turn). */
export function lenSteer(side: number, g: number): number {
  const c = cos(g);
  const s = sin(g);
  const fx = side * GEO.steerF[0];
  const fz = GEO.steerF[1];
  // front lug expressed in the rear frame relative to the hinge (rotation about +Y by g)
  const x = fx * c + fz * s;
  const z = -fx * s + fz * c;
  return hypot(x - side * GEO.steerR[0], z - GEO.steerR[1]);
}
export const STEER_STROKE = (() => {
  let mn = 1e9;
  let mx = 0;
  for (let q = -1; q <= 1; q += 0.05) {
    const l = lenSteer(1, q * LIM.steer);
    if (l < mn) mn = l;
    if (l > mx) mx = l;
  }
  return { min: mn, max: mx };
})();

const sp = new Pose();
/** Effective lever arm dLc/d(ab) (m/rad) of the tilt cylinder on the bucket at the current pose (allocation free). */
export function tiltLever(p: Pose): number {
  sp.th = p.th;
  sp.lc = p.lc + 0.01;
  if (!sp.solve()) return 0.5;
  const up = sp.ab;
  sp.lc = p.lc - 0.01;
  if (!sp.solve()) return 0.5;
  const dn = sp.ab;
  const da = up - dn;
  return Math.abs(da) > 1e-6 ? 0.02 / Math.abs(da) : 0.5;
}

export interface TurnRadii {
  /** Rear / front axle centre circle (both axles share it: the rear wheels follow the front wheels' track). */
  axle: number;
  /** Hinge pin circle. */
  hinge: number;
  /** Outer tyre edge. */
  outer: number;
  /** Outer bucket corner (`reach` = bucket tip distance ahead of the front axle). */
  bucket: number;
}
/** Steady-state turning radii (m) for hinge angle `gamma` (rad). Infinity when driving straight. */
export function turnRadii(gamma: number, reach: number, out: TurnRadii): void {
  const g = Math.abs(gamma);
  if (g < 0.003) {
    out.axle = out.hinge = out.outer = out.bucket = Infinity;
    return;
  }
  const r = (GEO.Lr * cos(g) + GEO.Lf) / sin(g);
  out.axle = r;
  out.hinge = sqrt(r * r + GEO.Lr * GEO.Lr);
  out.outer = r + GEO.track / 2 + GEO.tireW / 2;
  const ob = r + GEO.width / 2;
  out.bucket = sqrt(ob * ob + reach * reach);
}
