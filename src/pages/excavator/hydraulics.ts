/**
 * Excavator kinematics + educational hydraulics (no THREE dependency, no per-call allocation).
 *
 * Frame "U" (upper structure / swing frame): f = forward (the -Z axis in the scene), y = up.
 * Angles are CCW in the (f, y) plane == rotation about +X in scene coordinates (positive lifts forward vectors).
 */

const D = Math.PI / 180;

export const LIM = {
  boom: { min: -35 * D, max: 60 * D },
  arm: { min: -150 * D, max: -30 * D },
  bucket: { min: -160 * D, max: 35 * D },
} as const;

/** Maximum joint rates (rad/s) at full stick and unrestricted flow. */
export const RATE = { boom: 0.26, arm: 0.45, bucket: 0.65, swing: 0.7 };
export const G = 9.81;
export const SOIL_DENSITY = 1700; // kg/m3
export const MAX_LOAD = 0.8; // m3 bucket capacity

export const GEO = {
  boomFoot: [1.05, 0.92],
  /** Elbow (boom -> arm joint), boom-local. */
  elbow: [5.7, 0],
  armLen: 2.9,
  /** Boom cylinder: base on the upper frame (U), rod end on boom (boom-local). */
  boomCylBase: [1.084, 0.299],
  boomCylRod: [1.896, -0.696],
  /** Arm cylinder: base on boom top (boom-local), rod end on arm heel (arm-local). */
  armCylBase: [3.174, 1.463],
  armCylRod: [-0.713, 0.301],
  /** Bucket linkage (arm-local): cylinder base, stick-link pivot H. */
  bktCylBase: [1.161, 0.606],
  bktH: [2.384, 0.262],
  /** Bucket-local lug (link pivot). */
  bktLug: [0.101, 0.277],
  l1: 0.793,
  l2: 0.934,
  /** Bucket-local cutting tip and soil centre (f, y). */
  tip: [1.14, -0.56],
  soil: [0.46, -0.27],
  /** Unit mouth normal in bucket-local (after the backhoe reflection of the GLB). */
  mouthN: [-0.349, -0.939],
} as const;

export interface CylSpec {
  name: string;
  bore: number; // m
  rod: number; // m
  count: number;
}
export const CYL: { boom: CylSpec; arm: CylSpec; bucket: CylSpec } = {
  boom: { name: '붐 실린더', bore: 0.12, rod: 0.085, count: 2 },
  arm: { name: '암 실린더', bore: 0.135, rod: 0.095, count: 1 },
  bucket: { name: '버킷 실린더', bore: 0.115, rod: 0.08, count: 1 },
};
export const areaHead = (c: CylSpec): number => (Math.PI * c.bore * c.bore) / 4;
export const areaRod = (c: CylSpec): number => (Math.PI * (c.bore * c.bore - c.rod * c.rod)) / 4;

export const RELIEF_BAR = 350;
export const PUMP_LPM_PER_RPM = 0.16; // L/min per engine rpm (two pumps combined)
export const RPM_MIN = 800;
export const RPM_MAX = 2200;
/** Full-stick flow demand of the swing motor and the travel motors (L/min). */
export const SWING_LPM = 80;
export const TRAVEL_LPM = 130;

const MASS = { boom: 2100, arm: 1050, bucket: 750 };

// ------------------------------------------------------------------ cylinder lengths
export function lenBoom(th: number): number {
  const c = Math.cos(th);
  const s = Math.sin(th);
  const rf = GEO.boomFoot[0] + c * GEO.boomCylRod[0] - s * GEO.boomCylRod[1];
  const ry = GEO.boomFoot[1] + s * GEO.boomCylRod[0] + c * GEO.boomCylRod[1];
  return Math.hypot(rf - GEO.boomCylBase[0], ry - GEO.boomCylBase[1]);
}

export function lenArm(ta: number): number {
  const c = Math.cos(ta);
  const s = Math.sin(ta);
  const rf = GEO.elbow[0] + c * GEO.armCylRod[0] - s * GEO.armCylRod[1];
  const ry = s * GEO.armCylRod[0] + c * GEO.armCylRod[1];
  return Math.hypot(rf - GEO.armCylBase[0], ry - GEO.armCylBase[1]);
}

/** Solve junction J of the 4-bar. Returns false when unreachable. Writes into `out`. */
function solveJ(tk: number, out: { f: number; y: number; bkf: number; bky: number }): boolean {
  const c = Math.cos(tk);
  const s = Math.sin(tk);
  const bkf = GEO.armLen + c * GEO.bktLug[0] - s * GEO.bktLug[1];
  const bky = s * GEO.bktLug[0] + c * GEO.bktLug[1];
  const dx = bkf - GEO.bktH[0];
  const dy = bky - GEO.bktH[1];
  const d = Math.hypot(dx, dy);
  if (d > GEO.l1 + GEO.l2 || d < Math.abs(GEO.l1 - GEO.l2) || d < 1e-6) return false;
  const a = (GEO.l1 * GEO.l1 - GEO.l2 * GEO.l2 + d * d) / (2 * d);
  const hh = Math.sqrt(Math.max(0, GEO.l1 * GEO.l1 - a * a));
  out.f = GEO.bktH[0] + (a * dx) / d - (hh * dy) / d;
  out.y = GEO.bktH[1] + (a * dy) / d + (hh * dx) / d;
  out.bkf = bkf;
  out.bky = bky;
  return true;
}
const jTmp = { f: 0, y: 0, bkf: 0, bky: 0 };
export function lenBucket(tk: number): number {
  if (!solveJ(tk, jTmp)) return 1;
  return Math.hypot(jTmp.f - GEO.bktCylBase[0], jTmp.y - GEO.bktCylBase[1]);
}

export const STROKE = {
  boom: { min: lenBoom(LIM.boom.min), max: lenBoom(LIM.boom.max) },
  arm: { min: lenArm(LIM.arm.max), max: lenArm(LIM.arm.min) },
  bucket: { min: lenBucket(LIM.bucket.max), max: lenBucket(LIM.bucket.min) },
};

// ------------------------------------------------------------------ pose
export class Pose {
  th = 0.3;
  ta = -1.5;
  tk = -1.2;
  aA = 0; // absolute arm angle
  aK = 0; // absolute bucket angle
  // points in U frame (f, y)
  B0f = 0; B0y = 0; // boom foot
  Ef = 0; Ey = 0; // elbow
  A1f = 0; A1y = 0; // bucket pin
  tipF = 0; tipY = 0;
  soilF = 0; soilY = 0;
  nF = 0; nY = 0; // mouth unit normal (U frame)
  // cylinders
  bcBf = 0; bcBy = 0; bcRf = 0; bcRy = 0;
  acBf = 0; acBy = 0; acRf = 0; acRy = 0;
  kcBf = 0; kcBy = 0; // bucket cylinder base
  Hf = 0; Hy = 0; Jf = 0; Jy = 0; Bkf = 0; Bky = 0;
  // centres of gravity
  cgBoomF = 0; cgBoomY = 0; cgArmF = 0; cgArmY = 0; cgBktF = 0; cgBktY = 0;
  lenB = 0; lenA = 0; lenK = 0;

  solve(): void {
    const th = this.th;
    const ta = this.ta;
    const tk = this.tk;
    this.aA = th + ta;
    this.aK = th + ta + tk;
    const cb = Math.cos(th), sb = Math.sin(th);
    const ca = Math.cos(this.aA), sa = Math.sin(this.aA);
    const ck = Math.cos(this.aK), sk = Math.sin(this.aK);

    this.B0f = GEO.boomFoot[0];
    this.B0y = GEO.boomFoot[1];
    const loc = (c: number, s: number, of: number, oy: number, pf: number, py: number, out: 'f' | 'y'): number =>
      out === 'f' ? of + c * pf - s * py : oy + s * pf + c * py;

    this.Ef = loc(cb, sb, this.B0f, this.B0y, GEO.elbow[0], GEO.elbow[1], 'f');
    this.Ey = loc(cb, sb, this.B0f, this.B0y, GEO.elbow[0], GEO.elbow[1], 'y');
    this.A1f = this.Ef + ca * GEO.armLen;
    this.A1y = this.Ey + sa * GEO.armLen;
    this.tipF = loc(ck, sk, this.A1f, this.A1y, GEO.tip[0], GEO.tip[1], 'f');
    this.tipY = loc(ck, sk, this.A1f, this.A1y, GEO.tip[0], GEO.tip[1], 'y');
    this.soilF = loc(ck, sk, this.A1f, this.A1y, GEO.soil[0], GEO.soil[1], 'f');
    this.soilY = loc(ck, sk, this.A1f, this.A1y, GEO.soil[0], GEO.soil[1], 'y');
    this.nF = ck * GEO.mouthN[0] - sk * GEO.mouthN[1];
    this.nY = sk * GEO.mouthN[0] + ck * GEO.mouthN[1];

    // boom cylinder
    this.bcBf = GEO.boomCylBase[0];
    this.bcBy = GEO.boomCylBase[1];
    this.bcRf = loc(cb, sb, this.B0f, this.B0y, GEO.boomCylRod[0], GEO.boomCylRod[1], 'f');
    this.bcRy = loc(cb, sb, this.B0f, this.B0y, GEO.boomCylRod[0], GEO.boomCylRod[1], 'y');
    // arm cylinder
    this.acBf = loc(cb, sb, this.B0f, this.B0y, GEO.armCylBase[0], GEO.armCylBase[1], 'f');
    this.acBy = loc(cb, sb, this.B0f, this.B0y, GEO.armCylBase[0], GEO.armCylBase[1], 'y');
    this.acRf = loc(ca, sa, this.Ef, this.Ey, GEO.armCylRod[0], GEO.armCylRod[1], 'f');
    this.acRy = loc(ca, sa, this.Ef, this.Ey, GEO.armCylRod[0], GEO.armCylRod[1], 'y');
    // bucket linkage
    this.kcBf = loc(ca, sa, this.Ef, this.Ey, GEO.bktCylBase[0], GEO.bktCylBase[1], 'f');
    this.kcBy = loc(ca, sa, this.Ef, this.Ey, GEO.bktCylBase[0], GEO.bktCylBase[1], 'y');
    this.Hf = loc(ca, sa, this.Ef, this.Ey, GEO.bktH[0], GEO.bktH[1], 'f');
    this.Hy = loc(ca, sa, this.Ef, this.Ey, GEO.bktH[0], GEO.bktH[1], 'y');
    if (solveJ(tk, jTmp)) {
      this.Jf = loc(ca, sa, this.Ef, this.Ey, jTmp.f, jTmp.y, 'f');
      this.Jy = loc(ca, sa, this.Ef, this.Ey, jTmp.f, jTmp.y, 'y');
      this.Bkf = loc(ca, sa, this.Ef, this.Ey, jTmp.bkf, jTmp.bky, 'f');
      this.Bky = loc(ca, sa, this.Ef, this.Ey, jTmp.bkf, jTmp.bky, 'y');
    }

    this.lenB = Math.hypot(this.bcRf - this.bcBf, this.bcRy - this.bcBy);
    this.lenA = Math.hypot(this.acRf - this.acBf, this.acRy - this.acBy);
    this.lenK = Math.hypot(this.Jf - this.kcBf, this.Jy - this.kcBy);

    this.cgBoomF = loc(cb, sb, this.B0f, this.B0y, 2.7, 0.55, 'f');
    this.cgBoomY = loc(cb, sb, this.B0f, this.B0y, 2.7, 0.55, 'y');
    this.cgArmF = loc(ca, sa, this.Ef, this.Ey, 1.3, 0.05, 'f');
    this.cgArmY = loc(ca, sa, this.Ef, this.Ey, 1.3, 0.05, 'y');
    this.cgBktF = loc(ck, sk, this.A1f, this.A1y, 0.5, -0.25, 'f');
    this.cgBktY = loc(ck, sk, this.A1f, this.A1y, 0.5, -0.25, 'y');
  }
}

// ------------------------------------------------------------------ flow sharing
export interface FlowState {
  /** Available pump flow (L/min). */
  pump: number;
  /** Sum of demanded flows (L/min). */
  demand: number;
  /** Speed scale 0..1 applied to every actuator. */
  scale: number;
  boom: number; arm: number; bucket: number; swing: number; travel: number; // demanded L/min each
}
export const newFlow = (): FlowState => ({ pump: 0, demand: 0, scale: 1, boom: 0, arm: 0, bucket: 0, swing: 0, travel: 0 });

export const pumpFlow = (rpm: number): number => rpm * PUMP_LPM_PER_RPM;

/** Cylinder-linear-velocity-based flow (L/min) to move a joint at `omega` (rad/s). dLdTh in m/rad. */
export function cylFlow(spec: CylSpec, dLdTh: number, omega: number): number {
  const v = dLdTh * omega; // m/s, positive == extension
  const a = v >= 0 ? areaHead(spec) : areaRod(spec);
  return Math.abs(v) * a * spec.count * 60000;
}

const EPS = 0.01;
export const dLboom = (th: number): number => (lenBoom(th + EPS) - lenBoom(th - EPS)) / (2 * EPS);
export const dLarm = (ta: number): number => (lenArm(ta + EPS) - lenArm(ta - EPS)) / (2 * EPS);
export const dLbucket = (tk: number): number => (lenBucket(tk + EPS) - lenBucket(tk - EPS)) / (2 * EPS);

// ------------------------------------------------------------------ loads / pressure
export interface LoadState {
  /** Force per cylinder (N); positive = pushing (head side). */
  fBoom: number; fArm: number; fBucket: number;
  /** Pressure per cylinder (bar). */
  pBoom: number; pArm: number; pBucket: number;
  /** True when pressure is on the rod side. */
  rodBoom: boolean; rodArm: boolean; rodBucket: boolean;
}
export const newLoad = (): LoadState => ({
  fBoom: 0, fArm: 0, fBucket: 0, pBoom: 20, pArm: 20, pBucket: 20, rodBoom: false, rodArm: false, rodBucket: false,
});

const holdTorque = (m: number, f: number, jf: number): number => m * G * (f - jf);

export function computeLoads(p: Pose, soilKg: number, digF: number, digY: number, out: LoadState): void {
  // external force at the tip (soil resistance), torque about joints reduces to r x F
  const ext = (jf: number, jy: number): number => -((p.tipF - jf) * digY - (p.tipY - jy) * digF);

  let tB = holdTorque(MASS.boom, p.cgBoomF, p.B0f) + holdTorque(MASS.arm, p.cgArmF, p.B0f);
  tB += holdTorque(MASS.bucket, p.cgBktF, p.B0f) + holdTorque(soilKg, p.soilF, p.B0f) + ext(p.B0f, p.B0y);
  let tA = holdTorque(MASS.arm, p.cgArmF, p.Ef) + holdTorque(MASS.bucket, p.cgBktF, p.Ef) + holdTorque(soilKg, p.soilF, p.Ef) + ext(p.Ef, p.Ey);
  const tK = holdTorque(MASS.bucket, p.cgBktF, p.A1f) + holdTorque(soilKg, p.soilF, p.A1f) + ext(p.A1f, p.A1y);
  // arm: lever of arm cg uses elbow; boom-cg term above intentionally excluded.
  tA += 0;

  const clampL = (v: number): number => (Math.abs(v) < 0.05 ? (v < 0 ? -0.05 : 0.05) : v);
  out.fBoom = tB / clampL(dLboom(p.th)) / CYL.boom.count;
  out.fArm = tA / clampL(dLarm(p.ta)) / CYL.arm.count;
  out.fBucket = tK / clampL(dLbucket(p.tk)) / CYL.bucket.count;

  const bar = (f: number, spec: CylSpec): number => {
    const a = f >= 0 ? areaHead(spec) : areaRod(spec);
    return Math.min(RELIEF_BAR, 18 + Math.abs(f) / a / 1e5);
  };
  out.pBoom = bar(out.fBoom, CYL.boom);
  out.pArm = bar(out.fArm, CYL.arm);
  out.pBucket = bar(out.fBucket, CYL.bucket);
  out.rodBoom = out.fBoom < 0;
  out.rodArm = out.fArm < 0;
  out.rodBucket = out.fBucket < 0;
}
