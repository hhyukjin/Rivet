import * as THREE from 'three';

/**
 * Runtime involute spur gear generator (module m, pressure angle 20 deg).
 * Gear lies in the XY plane, tooth #0 centred on +X, extruded along Z and centred on z = 0.
 */
export const PRESSURE_ANGLE = (20 * Math.PI) / 180;
const inv = (a: number): number => Math.tan(a) - a;

export interface GearParams {
  m: number;
  z: number;
  width: number;
  /** bore radius (0 = none) */
  bore?: number;
  /** number of lightening holes (0 = auto for big gears) */
  holes?: number;
  /** bevel (chamfer) of the edges as a fraction of the module */
  chamfer?: number;
}

/**
 * Tooth profile outline as flat [x0,y0,x1,y1,...] (CCW). `backlash` in module units.
 * Addendum = m, dedendum = 1.25 m. The involute flank is clipped at the addendum circle (flat top land, arc-approximated),
 * and a small quadratic root fillet blends the flank into the root circle.
 */
export function toothOutline(z: number, m: number, flank = 8, backlash = 0.04): number[] {
  const rp = (m * z) / 2;
  const rb = rp * Math.cos(PRESSURE_ANGLE);
  const ra = rp + m;
  const rf = rp - 1.25 * m;
  const r0 = Math.max(rb, rf);
  const half = (r: number): number => Math.PI / (2 * z) + inv(PRESSURE_ANGLE) - inv(Math.acos(Math.min(1, rb / r))) - (backlash * m) / rp / 2;
  const out: number[] = [];
  const hasFillet = true;
  const rs = Math.min(r0 + 0.22 * m, ra - 0.3 * m); // fillet end on the flank
  const fil = Math.min(0.28 * m, 0.3 * rf) / rf; // angular width of the fillet on the root circle
  for (let i = 0; i < z; i++) {
    const c = (2 * Math.PI * i) / z;
    const push = (r: number, a: number): void => {
      out.push(r * Math.cos(c + a), r * Math.sin(c + a));
    };
    // ---- rising flank (negative side): root fillet, then involute (radial segment below the base circle)
    const aF = -half(r0);
    if (hasFillet) {
      const ctrl = [rf * Math.cos(aF), rf * Math.sin(aF)];
      const p0 = [rf * Math.cos(aF - fil), rf * Math.sin(aF - fil)];
      const p2 = [rs * Math.cos(-half(rs)), rs * Math.sin(-half(rs))];
      for (let j = 0; j <= 4; j++) {
        const t = j / 4;
        const x = (1 - t) * (1 - t) * p0[0] + 2 * (1 - t) * t * ctrl[0] + t * t * p2[0];
        const y = (1 - t) * (1 - t) * p0[1] + 2 * (1 - t) * t * ctrl[1] + t * t * p2[1];
        const rr = Math.hypot(x, y);
        push(rr, Math.atan2(y, x));
      }
    }
    for (let j = 1; j <= flank; j++) {
      const r = rs + ((ra - rs) * j) / flank;
      push(r, -half(r));
    }
    // ---- flat top land (follows the addendum circle)
    const ha = half(ra);
    for (let j = 1; j < 3; j++) push(ra, -ha + (2 * ha * j) / 3);
    for (let j = flank; j >= 1; j--) {
      const r = rs + ((ra - rs) * j) / flank;
      push(r, half(r));
    }
    // ---- falling flank root fillet (mirror)
    if (hasFillet) {
      const ctrl = [rf * Math.cos(-aF), rf * Math.sin(-aF)];
      const p0 = [rs * Math.cos(half(rs)), rs * Math.sin(half(rs))];
      const p2 = [rf * Math.cos(-aF + fil), rf * Math.sin(-aF + fil)];
      for (let j = 0; j <= 4; j++) {
        const t = j / 4;
        const x = (1 - t) * (1 - t) * p0[0] + 2 * (1 - t) * t * ctrl[0] + t * t * p2[0];
        const y = (1 - t) * (1 - t) * p0[1] + 2 * (1 - t) * t * ctrl[1] + t * t * p2[1];
        push(Math.hypot(x, y), Math.atan2(y, x));
      }
    }
    push(rf, Math.PI / z);
  }
  return out;
}

const cache = new Map<string, THREE.BufferGeometry>();

/** Cached extruded gear geometry (do not dispose individually; call disposeGearCache on unmount). */
export function gearGeometry(p: GearParams): THREE.BufferGeometry {
  const key = `${p.m}|${p.z}|${p.width}|${p.bore ?? 0}|${p.holes ?? -1}|${p.chamfer ?? 0.12}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const o = toothOutline(p.z, p.m);
  const shape = new THREE.Shape();
  shape.moveTo(o[0], o[1]);
  for (let i = 2; i < o.length; i += 2) shape.lineTo(o[i], o[i + 1]);
  shape.closePath();
  const rp = (p.m * p.z) / 2;
  const rf = rp - 1.25 * p.m;
  const bore = p.bore ?? 0;
  if (bore > 0) {
    const hole = new THREE.Path();
    hole.absarc(0, 0, bore, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }
  const nh = p.holes !== undefined && p.holes >= 0 ? p.holes : rf > bore + 6 * p.m ? 5 : 0;
  if (nh > 0 && rf - bore > 4 * p.m) {
    const rc = (rf + bore) / 2;
    const rh = Math.min((rf - bore) / 2 - p.m * 0.9, rc * Math.sin(Math.PI / nh) * 0.7);
    if (rh > p.m * 0.5) {
      for (let i = 0; i < nh; i++) {
        const a = (2 * Math.PI * (i + 0.5)) / nh;
        const hole = new THREE.Path();
        hole.absarc(rc * Math.cos(a), rc * Math.sin(a), rh, 0, Math.PI * 2, true);
        shape.holes.push(hole);
      }
    }
  }
  const bevel = p.m * (p.chamfer ?? 0.12);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: p.width - 2 * bevel,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 1,
    curveSegments: 24,
    steps: 1,
  });
  geo.translate(0, 0, -(p.width - 2 * bevel) / 2);
  cache.set(key, geo);
  return geo;
}

/** Same gear but with its axis along +X (shape x->Y, shape y->Z, extrusion z->X). Cached separately. */
const cacheX = new Map<string, THREE.BufferGeometry>();
export function gearGeometryX(p: GearParams): THREE.BufferGeometry {
  const key = `${p.m}|${p.z}|${p.width}|${p.bore ?? 0}|${p.holes ?? -1}|${p.chamfer ?? 0.12}`;
  let g = cacheX.get(key);
  if (!g) {
    g = gearGeometry(p).clone();
    // cyclic permutation (x,y,z) -> (y,z,x) positions: new = (z, x, y)
    const mat = new THREE.Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);
    g.applyMatrix4(mat);
    cacheX.set(key, g);
  }
  return g;
}

export function disposeGearCache(): void {
  for (const g of cache.values()) g.dispose();
  for (const g of cacheX.values()) g.dispose();
  cache.clear();
  cacheX.clear();
}

/**
 * Meshing phase. Gear A (z teeth zA) at angle `aA` (tooth centre of #0, measured in the plane from the +axis1 direction),
 * partner B at direction angle `beta` from A. Returns B's rotation so teeth interleave.
 * Both angles are measured with the same handedness; B turns opposite to A.
 */
export function meshAngle(aA: number, zA: number, zB: number, beta: number): number {
  return beta + Math.PI - Math.PI / zB - (zA / zB) * (aA - beta);
}
