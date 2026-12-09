/**
 * Pure swashplate / rotor kinematics (no three.js). All lengths in scene units, angles in radians.
 *
 * Frame ("airframe local", Y up, forward = -Z, right = +X, origin = rotor hub):
 *   azimuth psi is measured from the tail (+Z) in the rotation direction (counter-clockwise seen from above),
 *   unit vector d(psi) = (sin psi, 0, cos psi);  Ry(psi) maps +Z -> d(psi), +X -> leading edge direction d(psi + 90deg).
 *
 * Blade-local frame (rotates with the blade azimuth): +Z radial, +X leading edge, +Y up.
 * The blade flaps about the hub X axis (Rx(-beta), tip up for beta > 0) and pitches about its own Z axis (Rz(theta), leading edge up for theta > 0).
 *
 * Swashplate plane (stationary plate mid-surface): y(x, z) = h + gx*x + gz*z.
 * Rotating plate = same plane + D_R; its pitch-link balls sit LUG_R above that, at plan radius RS_R and plate azimuth psi_blade + LEAD.
 * The pitch link has a fixed length LP; blade pitch is the root of |ball - horn(theta, beta)| = LP.
 */
export const G = {
  R: 2.6, // rotor radius
  HUB_Y: 0,
  RS_R: 0.36, // rotating-plate ball radius
  LH: 0.36, // pitch horn arm length
  LEAD: Math.PI / 2, // link ball azimuth lead over its blade
  D_R: 0.085, // rotating plate mid-surface above stationary mid-surface
  LUG_R: 0.06, // ball centre above rotating mid-surface
  RS_S: 0.4, // servo lug plan radius
  LUG_S: 0.05, // stationary lug centre below stationary mid-surface
  Y_SERVO_TOP: -1.0, // top of servo bodies (rod starts here)
  AMAX: (10 * Math.PI) / 180, // max cyclic pitch amplitude
  THETA_BASE: (8 * Math.PI) / 180, // hover collective pitch
  THETA_RANGE: (8 * Math.PI) / 180, // +- from collective lever
  KF: 0.9, // flapping amplitude / cyclic pitch amplitude
  CONE_K: 0.3, // coning per radian of collective pitch
  SERVO_AZ: [Math.PI, Math.PI / 3, (5 * Math.PI) / 3] as const, // front, right-rear, left-rear
  LP: 0,
};

const _bn = Math.hypot(G.RS_R - G.LH * Math.cos(G.THETA_BASE), -0.6 - G.LH * Math.sin(G.THETA_BASE));
G.LP = _bn;

export interface Plane {
  h: number;
  gx: number;
  gz: number;
}

export const planeY = (p: Plane, x: number, z: number): number => p.h + p.gx * x + p.gz * z;

/** Horn tip in hub-blade-local coords for pitch theta, flap beta. */
export function hornTip(theta: number, beta: number, out: [number, number, number]): void {
  const x = G.LH * Math.cos(theta);
  const yy = G.LH * Math.sin(theta);
  out[0] = x;
  out[1] = G.HUB_Y + yy * Math.cos(beta);
  out[2] = -yy * Math.sin(beta);
}

const _h: [number, number, number] = [0, 0, 0];

/** Height of the link ball (z_local = 0, x_local = RS_R) that yields pitch theta with flap beta and the fixed link length. */
export function ballYFor(theta: number, beta: number): number {
  hornTip(theta, beta, _h);
  const dx = G.RS_R - _h[0];
  const s2 = G.LP * G.LP - dx * dx - _h[2] * _h[2];
  return _h[1] - Math.sqrt(Math.max(0, s2));
}

/** d(ballY)/d(theta) near theta. */
export function ballYSlope(theta: number, beta: number): number {
  const e = 1e-3;
  return (ballYFor(theta + e, beta) - ballYFor(theta - e, beta)) / (2 * e);
}

/** Plane from collective c (-1..1), stick forward f and right r (unit disc), coning angle. */
export function computePlane(c: number, f: number, r: number, cone: number, out: Plane): Plane {
  const th0 = G.THETA_BASE + G.THETA_RANGE * c;
  const ky = ballYSlope(th0, cone);
  out.h = ballYFor(th0, cone) - G.LUG_R - G.D_R;
  out.gx = (-G.AMAX * r * ky) / G.RS_R;
  out.gz = (G.AMAX * f * ky) / G.RS_R;
  return out;
}

/** Ball position in the blade-local frame of the blade at azimuth psi. */
export function ballLocal(psi: number, pl: Plane, out: [number, number, number]): void {
  const a = psi + G.LEAD;
  const px = G.RS_R * Math.sin(a);
  const pz = G.RS_R * Math.cos(a);
  const y = planeY(pl, px, pz) + G.D_R + G.LUG_R;
  const cs = Math.cos(psi);
  const sn = Math.sin(psi);
  out[0] = px * cs - pz * sn;
  out[1] = y;
  out[2] = px * sn + pz * cs;
}

const _b: [number, number, number] = [0, 0, 0];
const _t: [number, number, number] = [0, 0, 0];

function gap(theta: number, beta: number): number {
  hornTip(theta, beta, _t);
  const dx = _b[0] - _t[0];
  const dy = _b[1] - _t[1];
  const dz = _b[2] - _t[2];
  return dx * dx + dy * dy + dz * dz - G.LP * G.LP;
}

/** Blade pitch (rad) implied by the pitch link for a blade at azimuth psi. */
export function solvePitch(psi: number, pl: Plane, beta: number): number {
  ballLocal(psi, pl, _b);
  let lo = -0.6;
  let hi = 0.9;
  if (gap(lo, beta) > 0) return lo;
  if (gap(hi, beta) < 0) return hi;
  for (let i = 0; i < 24; i++) {
    const mid = 0.5 * (lo + hi);
    if (gap(mid, beta) > 0) hi = mid;
    else lo = mid;
  }
  return 0.5 * (lo + hi);
}

/** Two-bar (scissors) elbow: equal-length arms l from p1 to p2, bending towards `hint`. Writes xyz triples. */
export function elbow(
  p1: ArrayLike<number>,
  p2: ArrayLike<number>,
  l: number,
  hint: ArrayLike<number>,
  out: [number, number, number],
): void {
  let ax = p2[0] - p1[0];
  let ay = p2[1] - p1[1];
  let az = p2[2] - p1[2];
  const d = Math.hypot(ax, ay, az) || 1e-6;
  ax /= d;
  ay /= d;
  az /= d;
  const hh = Math.sqrt(Math.max(0, l * l - (d * d) / 4));
  let px = hint[0];
  let py = hint[1];
  let pz = hint[2];
  const dot = px * ax + py * ay + pz * az;
  px -= dot * ax;
  py -= dot * ay;
  pz -= dot * az;
  const pl = Math.hypot(px, py, pz) || 1;
  out[0] = (p1[0] + p2[0]) / 2 + (px / pl) * hh;
  out[1] = (p1[1] + p2[1]) / 2 + (py / pl) * hh;
  out[2] = (p1[2] + p2[2]) / 2 + (pz / pl) * hh;
}

export const norm360 = (deg: number): number => ((deg % 360) + 360) % 360;
