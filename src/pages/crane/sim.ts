import * as THREE from 'three';
import { clamp } from '../../core/math';

/** Tower crane simulation: slew / trolley / hoist actuators, pendulum hook + load, LMI. SI-ish units (m, s, t). */

export const G = 9.81;
/** Height of the slewing ring above the ground (m). */
export const MAST_H = 40.5;
/** World height of the trolley rope anchor (m). */
export const TROLLEY_Y = MAST_H + 0.35;
export const R_MIN = 3.5;
export const R_MAX = 49;
export const L_MIN = 2.5;
export const L_MAX = 40;
export const JIB_LEN = 50;
export const COUNTER_LEN = 15;
/** Counterweight 18.2 t acting 11 m behind the slewing axis. */
export const CW_MASS = 18.2;
export const CW_ARM = 11;
export const CW_MOMENT = CW_MASS * CW_ARM;
export const HOOK_MASS = 0.3;
/** wind drag: air density kg/m³, box drag coefficient, hook-block projected area m², mean wind m/s */
const RHO_AIR = 1.225;
const CD_BOX = 1.5;
const HOOK_AREA = 0.5;
const WIND_U = 10; // m/s mean → gusts 3.5–16.5 m/s, below the 20 m/s operating limit stated in content.ts
/** Distance from the hook-block centre down to the hook seat (where a lifting ring sits). */
export const HOOK_SEAT = 0.8;
/** Ring centre above the load top. */
export const RING_UP = 0.28;
/** Hook-block centre to its lowest point when nothing is hooked. */
export const HOOK_BOTTOM = 1.05;
export const LAND_LIMIT = 0.8;
export const ATTACH_DIST = 1.0;
/** Mast half-width incl. chord radius (m); the mast is a square lattice centred on the slewing axis. */
export const MAST_HW = 1.3;

/** Slewing: ~1 rpm; trolley and hoist slightly sped up for playability. */
const SLEW_MAX = 0.1;
const SLEW_ACC = 0.03;
/** Slew inertia of jib + counterweight + trolley about the axis (t*m^2): jib ~8 t at ~20 m (3200) + 18.2 t CW at 11 m (2200) + trolley/top ~600. */
const SLEW_I0 = 6000;
const TROLLEY_MAX = 1.6;
const TROLLEY_ACC = 0.6;
const HOIST_MAX = 1.6;
const HOIST_ACC = 0.9;

export const BUILDING = { x0: 19, x1: 35, z0: -19, z1: -7, roof: 18 };
export const ZONE = { cx: 27, cz: -13, hx: 5, hz: 3.75 };

/** Rated load (t) at a given radius: 12 t up to 15 m, then hyperbolic down to 2.5 t at 50 m. */
export function ratedLoad(r: number): number {
  return r <= 15 ? 12 : 203.57 / r - 1.571;
}

export interface LoadSpec {
  id: 'beam' | 'container' | 'bucket';
  name: string;
  mass: number;
  hx: number;
  hy: number;
  hz: number;
  x: number;
  z: number;
}

export const LOAD_SPECS: LoadSpec[] = [
  { id: 'beam', name: '철골 빔 다발', mass: 3.2, hx: 3, hy: 0.45, hz: 0.68, x: -16, z: 14 },
  { id: 'container', name: '컨테이너', mass: 4.5, hx: 3.03, hy: 1.3, hz: 1.22, x: 8, z: 30 },
  { id: 'bucket', name: '콘크리트 버킷', mass: 2.4, hx: 0.95, hy: 0.9, hz: 0.95, x: -24, z: -22 },
];

export class Load {
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  /** Visual offset that decays after hooking (smooth snap). */
  readonly blend = new THREE.Vector3();
  readonly ring = new THREE.Vector3();
  attached = false;
  placed = false;
  onSupport = true;
  rest = 0;
  constructor(readonly spec: LoadSpec) {
    this.reset();
  }
  reset(): void {
    this.pos.set(this.spec.x, this.spec.hy, this.spec.z);
    this.vel.set(0, 0, 0);
    this.blend.set(0, 0, 0);
    this.attached = false;
    this.placed = false;
    this.onSupport = true;
    this.rest = 0;
    this.updateRing();
  }
  updateRing(): void {
    this.ring.set(this.pos.x, this.pos.y + this.spec.hy + RING_UP, this.pos.z);
  }
}

export interface SimEvents {
  onImpact(load: Load, speed: number, hard: boolean): void;
  onPlaced(load: Load): void;
}

export interface CraneAxes {
  /** +1 = counter-clockwise (seen from above). */
  slew: number;
  /** +1 = trolley out. */
  trolley: number;
  /** +1 = hoist up. */
  hoist: number;
}

export interface Lmi {
  load: number;
  radius: number;
  rated: number;
  util: number;
  /** 0 ok, 1 warning (>=90%), 2 overload (>=100%). */
  level: 0 | 1 | 2;
  momentLoad: number;
}

interface Push {
  x: number;
  z: number;
  px: boolean;
  pz: boolean;
}

const SUB = 1 / 240;

export class CraneSim {
  theta = 0;
  r = 12;
  L = 12;
  wSlew = 0;
  /** I0 / (I0 + m*r^2): 1 = empty, smaller = heavier / farther load (slower slew acceleration). */
  slewInertiaRatio = 1;
  wTrol = 0;
  wHoist = 0;
  readonly T = new THREE.Vector3();
  readonly P = new THREE.Vector3();
  readonly V = new THREE.Vector3();
  readonly loads: Load[] = LOAD_SPECS.map((s) => new Load(s));
  attached = -1;
  windOn = false;
  windVec = new THREE.Vector3(0.6, 0, 0.8);
  time = 0;
  lastImpact = 0;
  impactCool = 0;
  hookContact = false;
  readonly lmi: Lmi = { load: HOOK_MASS, radius: 12, rated: 12, util: 0, level: 0, momentLoad: 0 };
  readonly stats = { windAcc: 0 };
  private readonly prev = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  private readonly push: Push = { x: 0, z: 0, px: false, pz: false };

  constructor(private readonly ev: SimEvents) {
    this.reset();
  }

  reset(): void {
    this.theta = 0;
    this.r = 12;
    this.L = 12;
    this.wSlew = this.wTrol = this.wHoist = 0;
    this.attached = -1;
    this.time = 0;
    this.lastImpact = 0;
    this.impactCool = 0;
    for (const l of this.loads) l.reset();
    this.updateT();
    this.P.set(this.T.x, TROLLEY_Y - this.L, this.T.z);
    this.V.set(0, 0, 0);
    this.computeLmi();
  }

  private updateT(): void {
    this.T.set(Math.cos(this.theta) * this.r, TROLLEY_Y, -Math.sin(this.theta) * this.r);
  }

  get attachedLoad(): Load | null {
    return this.attached >= 0 ? this.loads[this.attached] : null;
  }

  computeLmi(): void {
    const m = this.attached >= 0 ? this.loads[this.attached].spec.mass : 0;
    const l = this.lmi;
    l.load = m + HOOK_MASS;
    l.radius = this.r;
    l.rated = ratedLoad(this.r);
    l.util = l.load / l.rated;
    l.level = l.util >= 1 ? 2 : l.util >= 0.9 ? 1 : 0;
    l.momentLoad = l.load * this.r;
  }

  /** Hook seat world position (where a ring attaches). */
  seat(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.P.x, this.P.y - HOOK_SEAT, this.P.z);
  }

  /** Nearest ring within reach, or -1. */
  attachCandidate(): number {
    if (this.attached >= 0) return -1;
    let best = -1;
    let bd = ATTACH_DIST;
    for (let i = 0; i < this.loads.length; i++) {
      const l = this.loads[i];
      const dx = l.ring.x - this.P.x;
      const dy = l.ring.y - (this.P.y - HOOK_SEAT);
      const dz = l.ring.z - this.P.z;
      const dd = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    }
    if (best >= 0) {
      const l = this.loads[best];
      const dvx = l.vel.x - this.V.x;
      const dvy = l.vel.y - this.V.y;
      const dvz = l.vel.z - this.V.z;
      if (dvx * dvx + dvy * dvy + dvz * dvz > 2.5 * 2.5) return -1;
    }
    return best;
  }

  /** Space: hook the load in reach, or release the one on the hook. Returns a status string. */
  toggleHook(): 'attached' | 'released' | 'none' {
    if (this.attached >= 0) {
      const l = this.loads[this.attached];
      l.attached = false;
      l.vel.copy(this.V);
      l.rest = 0;
      this.attached = -1;
      return 'released';
    }
    const i = this.attachCandidate();
    if (i < 0) return 'none';
    const l = this.loads[i];
    l.attached = true;
    l.placed = false;
    l.rest = 0;
    // load centre target, keep the old position as a decaying visual offset
    const cy = this.P.y - HOOK_SEAT - RING_UP - l.spec.hy;
    l.blend.set(l.pos.x - this.P.x, l.pos.y - cy, l.pos.z - this.P.z);
    this.attached = i;
    this.syncAttached();
    return 'attached';
  }

  private syncAttached(): void {
    if (this.attached < 0) return;
    const l = this.loads[this.attached];
    l.pos.set(this.P.x, this.P.y - HOOK_SEAT - RING_UP - l.spec.hy, this.P.z);
    l.vel.copy(this.V);
    l.updateRing();
  }

  private static ramp(v: number, target: number, acc: number, h: number): number {
    const d = target - v;
    const s = acc * h;
    return d > s ? v + s : d < -s ? v - s : target;
  }

  /** Axis-aligned footprint support: returns floor height under the footprint and pushes out of walls. */
  private support(cx: number, cz: number, hx: number, hz: number, bottomPrev: number, self: number): number {
    let floor = 0;
    const p = this.push;
    p.x = cx;
    p.z = cz;
    p.px = p.pz = false;
    const B = BUILDING;
    this.box(B.x0, B.x1, B.z0, B.z1, B.roof, hx, hz, bottomPrev);
    if (this.boxHit) floor = Math.max(floor, B.roof);
    for (let j = 0; j < this.loads.length; j++) {
      if (j === self) continue;
      const o = this.loads[j];
      const top = o.pos.y + o.spec.hy;
      this.box(o.pos.x - o.spec.hx, o.pos.x + o.spec.hx, o.pos.z - o.spec.hz, o.pos.z + o.spec.hz, top, hx, hz, bottomPrev);
      if (this.boxHit) floor = Math.max(floor, top);
    }
    return floor;
  }

  private boxHit = false;
  private box(x0: number, x1: number, z0: number, z1: number, top: number, hx: number, hz: number, bottomPrev: number): void {
    const p = this.push;
    this.boxHit = false;
    const ox = Math.min(p.x + hx, x1) - Math.max(p.x - hx, x0);
    const oz = Math.min(p.z + hz, z1) - Math.max(p.z - hz, z0);
    if (ox <= 0 || oz <= 0) return;
    if (bottomPrev >= top - 0.1) {
      this.boxHit = true;
      return;
    }
    // side collision: push out along the axis of least penetration
    if (ox < oz) {
      p.x += p.x < (x0 + x1) / 2 ? -ox : ox;
      p.px = true;
    } else {
      p.z += p.z < (z0 + z1) / 2 ? -oz : oz;
      p.pz = true;
    }
  }

  step(dt: number, ax: CraneAxes, fine: number): void {
    const n = Math.min(8, Math.max(1, Math.ceil(dt / SUB)));
    const h = dt / n;
    this.computeLmi();
    const over = this.lmi.util >= 1;
    const mass = this.lmi.load;
    let cmdT = ax.trolley;
    let cmdH = ax.hoist;
    if (over && cmdT > 0) cmdT = 0;
    if (over && cmdH > 0) cmdH = 0;
    if (this.r >= R_MAX - 0.01 && cmdT > 0) cmdT = 0;
    if (this.r <= R_MIN + 0.01 && cmdT < 0) cmdT = 0;
    if (this.L >= L_MAX - 0.01 && cmdH < 0) cmdH = 0;
    if (this.L <= L_MIN + 0.01 && cmdH > 0) cmdH = 0;
    const loadK = 1 / (1 + mass * 0.07);
    const tSlew = ax.slew * SLEW_MAX * fine * (1 / (1 + mass * 0.02));
    const tTrol = cmdT * TROLLEY_MAX * fine * loadK;
    const tHoist = -cmdH * HOIST_MAX * fine * loadK; // L grows when lowering
    for (let s = 0; s < n; s++) {
      this.time += h;
      this.slewInertiaRatio = SLEW_I0 / (SLEW_I0 + mass * this.r * this.r);
      this.wSlew = CraneSim.ramp(this.wSlew, tSlew, SLEW_ACC * this.slewInertiaRatio, h);
      this.wTrol = CraneSim.ramp(this.wTrol, tTrol, TROLLEY_ACC, h);
      this.wHoist = CraneSim.ramp(this.wHoist, tHoist, HOIST_ACC, h);
      this.theta += this.wSlew * h;
      this.r = clamp(this.r + this.wTrol * h, R_MIN, R_MAX);
      this.L = clamp(this.L + this.wHoist * h, L_MIN, L_MAX);
      this.updateT();
      this.stepHook(h, mass);
      this.stepFree(h);
    }
    if (this.theta > Math.PI) this.theta -= Math.PI * 2;
    else if (this.theta < -Math.PI) this.theta += Math.PI * 2;
    this.impactCool = Math.max(0, this.impactCool - dt);
    // rest / placement bookkeeping
    for (let i = 0; i < this.loads.length; i++) {
      const l = this.loads[i];
      if (l.attached) {
        l.rest = 0;
        continue;
      }
      const sp = l.vel.x * l.vel.x + l.vel.y * l.vel.y + l.vel.z * l.vel.z;
      if (l.onSupport && sp < 0.02) l.rest += dt;
      else l.rest = 0;
      if (!l.placed && l.rest > 0.5) {
        const z = ZONE;
        if (Math.abs(l.pos.x - z.cx) < z.hx && Math.abs(l.pos.z - z.cz) < z.hz && l.pos.y - l.spec.hy >= BUILDING.roof - 0.25) {
          l.placed = true;
          this.ev.onPlaced(l);
        }
      }
      if (l.placed && l.pos.y - l.spec.hy < BUILDING.roof - 0.5) l.placed = false;
    }
    for (let i = 0; i < this.loads.length; i++) {
      const b = this.loads[i].blend;
      const k = Math.exp(-7 * dt);
      b.multiplyScalar(k);
    }
    this.computeLmi();
    this.syncAttached();
  }

  private stepHook(h: number, mass: number): void {
    const P = this.P;
    const V = this.V;
    const att = this.attachedLoad;
    V.y -= G * h;
    if (this.windOn) {
      // gust: dimensionless multiplier (0.35..1.65) on a mean wind of WIND_U m/s
      const gust = 1 + 0.4 * Math.sin(this.time * 0.8) + 0.25 * Math.sin(this.time * 2.3 + 1);
      const w = this.windVec;
      const wl = Math.hypot(w.x, w.z) || 1;
      const ux = w.x / wl;
      const uz = w.z / wl;
      // projected area normal to the wind: hook block + attached box (axis-aligned side faces)
      let area = HOOK_AREA;
      if (att) {
        const s = att.spec;
        area += 2 * s.hy * (2 * s.hz * Math.abs(ux) + 2 * s.hx * Math.abs(uz));
      }
      // drag on relative velocity along the wind: F = ½ρ·Cd·A·vr|vr|, a = F / (m_load + m_hook)
      const vr = WIND_U * gust - (V.x * ux + V.z * uz);
      const a = (0.5 * RHO_AIR * CD_BOX * area * vr * Math.abs(vr)) / (mass * 1000); // mass in t
      this.stats.windAcc = a;
      V.x += ux * a * h;
      V.z += uz * a * h;
    } else this.stats.windAcc = 0;
    const damp = 1 - 0.07 * h;
    V.multiplyScalar(damp);
    this.prev.copy(P);
    P.addScaledVector(V, h);
    // rope constraint (inextensible, can go slack)
    const d = this.d.copy(P).sub(this.T);
    const len = d.length();
    if (len > this.L) P.copy(this.T).addScaledVector(d, this.L / len);
    V.copy(P).sub(this.prev).multiplyScalar(1 / h);
    // contacts
    const hx = att ? att.spec.hx : 0.35;
    const hz = att ? att.spec.hz : 0.35;
    const D = att ? HOOK_SEAT + RING_UP + 2 * att.spec.hy : HOOK_BOTTOM;
    const floor = this.support(P.x, P.z, hx, hz, this.prev.y - D, this.attached);
    const p = this.push;
    if (p.px) {
      P.x = p.x;
      V.x = 0;
    }
    if (p.pz) {
      P.z = p.z;
      V.z = 0;
    }
    // tower mast: hook / hanging load cannot swing through it (square column, ground to slewing ring)
    if (P.y - D < MAST_H) {
      const ex = MAST_HW + hx;
      const ez = MAST_HW + hz;
      const px = ex - Math.abs(P.x);
      const pz = ez - Math.abs(P.z);
      if (px > 0 && pz > 0) {
        const REST = 0.2;
        if (px < pz) {
          const sx = P.x < 0 ? -1 : 1;
          P.x = sx * ex;
          if (V.x * sx < 0) V.x = -V.x * REST;
        } else {
          const sz = P.z < 0 ? -1 : 1;
          P.z = sz * ez;
          if (V.z * sz < 0) V.z = -V.z * REST;
        }
      }
    }
    this.hookContact = false;
    if (P.y - D < floor) {
      const impact = V.y < 0 ? -V.y : 0;
      P.y = floor + D;
      V.y = impact > 1.5 ? impact * 0.1 : 0;
      const f = Math.max(0, 1 - 6 * h);
      V.x *= f;
      V.z *= f;
      this.hookContact = true;
      if (att && impact > 0.3 && this.impactCool <= 0) {
        this.lastImpact = impact;
        this.impactCool = 0.8;
        this.ev.onImpact(att, impact, impact > LAND_LIMIT);
      }
    }
  }

  private stepFree(h: number): void {
    for (let i = 0; i < this.loads.length; i++) {
      const l = this.loads[i];
      if (l.attached) continue;
      l.vel.y -= G * h;
      const bottomPrev = l.pos.y - l.spec.hy;
      l.pos.addScaledVector(l.vel, h);
      const floor = this.support(l.pos.x, l.pos.z, l.spec.hx, l.spec.hz, bottomPrev, i);
      if (this.push.px) {
        l.pos.x = this.push.x;
        l.vel.x = 0;
      }
      if (this.push.pz) {
        l.pos.z = this.push.z;
        l.vel.z = 0;
      }
      if (l.pos.y - l.spec.hy < floor) {
        const impact = l.vel.y < 0 ? -l.vel.y : 0;
        l.pos.y = floor + l.spec.hy;
        l.vel.y = 0;
        const f = Math.max(0, 1 - 12 * h);
        l.vel.x *= f;
        l.vel.z *= f;
        l.onSupport = true;
        if (impact > 0.3 && this.impactCool <= 0) {
          this.lastImpact = impact;
          this.impactCool = 0.8;
          this.ev.onImpact(l, impact, impact > LAND_LIMIT);
        }
      } else l.onSupport = false;
      l.updateRing();
    }
  }
}
