import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadPart, setPartMaterial } from '../../core/parts';
import { castIron, steel, titanium, bronze, hotEmissive } from '../../core/materials';
import { FlowSystem } from '../../core/flow';
import { addLabel, type Label } from '../../core/labels';
import { clamp01, damp, smoothstep, TAU } from '../../core/math';
import { PART_INFO, partInfo, type PartId, type EngineType } from './content';
import type { EngineSim } from './sim';

/*
 * Coordinates: engine axis = +X (intake at -X), Y up, camera looks from +Z into the half-section (z <= 0 kept).
 * Metres. Fan tip radius 0.9. See flow-path tables below for the core gas path.
 */

// ------------------------------------------------------------------ tables
type Tbl = ReadonlyArray<readonly number[]>;

/** Core gas path: [x, hub radius, casing radius]. */
const CORE: Tbl = [
  [-0.7, 0.22, 0.41],
  [0.26, 0.2, 0.415],
  [0.32, 0.18, 0.412],
  [0.54, 0.175, 0.392],
  [0.62, 0.17, 0.385],
  [0.68, 0.155, 0.35],
  [1.36, 0.0865, 0.2],
  [1.42, 0.09, 0.205],
  [1.5, 0.12, 0.3],
  [1.78, 0.13, 0.27],
  [1.86, 0.128, 0.235],
  [1.92, 0.128, 0.23],
  [2.03, 0.139, 0.25],
  [2.16, 0.162, 0.29],
  [2.52, 0.215, 0.38],
  [2.6, 0.22, 0.385],
  [2.78, 0.17, 0.34],
  [3.15, 0.005, 0.33],
  [3.7, 0.0, 0.3],
];

/** Nacelle inner wall [x, radius]. */
const NAC_IN: Tbl = [
  [-0.7, 0.96],
  [-0.5, 0.96],
  [-0.4, 0.935],
  [-0.2, 0.915],
  [-0.1, 0.925],
  [0.12, 0.93],
  [1.0, 0.88],
  [1.8, 0.8],
  [2.35, 0.72],
];
const NAC_OUT: Tbl = [
  [-0.49, 0.99],
  [-0.4, 1.03],
  [-0.2, 1.08],
  [0.1, 1.11],
  [0.8, 1.06],
  [1.6, 0.93],
  [2.35, 0.735],
];

function pw(tbl: Tbl, x: number, c = 1): number {
  const n = tbl.length;
  if (x <= tbl[0][0]) return tbl[0][c];
  for (let i = 1; i < n; i++) {
    if (x <= tbl[i][0]) {
      const a = tbl[i - 1];
      const b = tbl[i];
      return a[c] + ((b[c] - a[c]) * (x - a[0])) / (b[0] - a[0]);
    }
  }
  return tbl[n - 1][c];
}
const rin = (x: number): number => pw(CORE, x, 1);
const rout = (x: number): number => pw(CORE, x, 2);
const bump = (x: number): number => 0.03 * smoothstep(1.4, 1.48, x) * (1 - smoothstep(1.8, 1.88, x));
const casingR = (x: number): number => rout(x) + 0.006 + bump(x);
const cowlR = (x: number): number => casingR(x) + 0.034 * (1 - smoothstep(2.6, 2.78, x));

// ---------------------------------------------------------------- rotors
interface RotorDef {
  part: PartId;
  name: 'fan_disc' | 'compressor_rotor' | 'turbine_rotor';
  x: number;
  tip: number;
  sx: number;
  spool: 1 | 2;
}
const ROTORS: RotorDef[] = [];
ROTORS.push({ part: 'fan', name: 'fan_disc', x: 0, tip: 1, sx: 1, spool: 1 });
[0.32, 0.43, 0.54].forEach((x, i) => ROTORS.push({ part: 'lpc', name: 'compressor_rotor', x, tip: 0.4 - 0.01 * i, sx: 0.28, spool: 1 }));
for (let i = 0; i < 9; i++) ROTORS.push({ part: 'hpc', name: 'compressor_rotor', x: 0.68 + 0.085 * i, tip: 0.34 - 0.01875 * i, sx: 0.2, spool: 2 });
[1.92, 2.03].forEach((x, i) => ROTORS.push({ part: 'hpt', name: 'turbine_rotor', x, tip: 0.22 + 0.02 * i, sx: 0.26, spool: 2 }));
[2.16, 2.28, 2.4, 2.52].forEach((x, i) => ROTORS.push({ part: 'lpt', name: 'turbine_rotor', x, tip: 0.28 + 0.03 * i, sx: 0.28, spool: 1 }));

interface StatorDef {
  part: PartId;
  xs: number[];
  count: number;
  stagger: number;
  chord: number;
}
const STATORS: StatorDef[] = [
  { part: 'lpc', xs: [0.375, 0.485, 0.595], count: 28, stagger: 0.45, chord: 0.03 },
  { part: 'hpc', xs: Array.from({ length: 9 }, (_, i) => 0.68 + 0.085 * i + 0.0425), count: 36, stagger: 0.5, chord: 0.026 },
  { part: 'hpt', xs: [1.865, 1.975], count: 24, stagger: 0.95, chord: 0.04 },
  { part: 'lpt', xs: [2.1, 2.22, 2.34, 2.46], count: 32, stagger: 0.8, chord: 0.04 },
];

const SECTIONS: { part: PartId; x0: number; x1: number }[] = [
  { part: 'lpc', x0: 0.26, x1: 0.64 },
  { part: 'hpc', x0: 0.64, x1: 1.42 },
  { part: 'combustor', x0: 1.42, x1: 1.86 },
  { part: 'hpt', x0: 1.86, x1: 2.1 },
  { part: 'lpt', x0: 2.1, x1: 2.56 },
  { part: 'nozzle', x0: 2.56, x1: 2.78 },
];

export const CAMS = {
  overview: { pos: [-1.9, 2.3, 5.4], target: [1.35, 0, 0] },
  stages: [
    { pos: [-1.6, 0.8, 3.0], target: [0.1, 0, 0] },
    { pos: [0.9, 0.55, 2.2], target: [0.95, 0, 0] },
    { pos: [1.6, 0.5, 1.7], target: [1.65, 0, 0] },
    { pos: [2.35, 0.6, 2.3], target: [2.3, 0, 0] },
    { pos: [4.2, 0.7, 2.6], target: [3.0, 0, 0] },
  ],
} as const;

export const PROP_BLADES = 5;
/** Turboprop visual rev/s at 100 %: free power turbine = gearbox input sun 1 (one shaft, one angle). */
export const TP_PT_REV = 1.8;
/** Turboprop gas generator visual rev/s at 100 %: real ratio ~38,000 : 18,000 rpm vs the power turbine. */
export const TP_GG_REV = TP_PT_REV * (38000 / 18000);
/** Visual-only reduction-housing profile [x, r]. */
const GEAR_PROF: [number, number][] = [[-0.72, 0.0], [-0.7, 0.16], [-0.62, 0.27], [-0.45, 0.305], [-0.2, 0.3], [0.0, 0.265], [0.12, 0.23], [0.26, 0.22]];
const gearR = (x: number): number => (x <= -0.72 ? 0 : x >= 0.26 ? 0.22 : pw(GEAR_PROF as unknown as Tbl, x, 1));

/** Visual rev/s at 100 % with the speed slider at 100 % (N1 : N2 compressed for readability). */
export const N1_REV = 0.6;
export const N2_REV = 1.2;

// ---------------------------------------------------------------- helpers
const lathe = (pts: [number, number][], segs = 72): THREE.BufferGeometry => {
  const g = new THREE.LatheGeometry(
    pts.map(([x, r]) => new THREE.Vector2(Math.max(0, r), x)),
    segs,
  );
  g.rotateZ(-Math.PI / 2); // lathe axis Y -> X
  return g;
};

function sampleShell(x0: number, x1: number, rf: (x: number) => number, step = 0.02): [number, number][] {
  const out: [number, number][] = [];
  const n = Math.max(1, Math.ceil((x1 - x0) / step));
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    out.push([x, rf(x)]);
  }
  return out;
}

function bladeRingGeo(n: number, hubR: number, tipR: number, chord: number, thick: number, stagger: number): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = [];
  const hub = new THREE.CylinderGeometry(hubR, hubR, chord, 32, 1);
  hub.rotateZ(Math.PI / 2);
  geos.push(hub);
  for (let i = 0; i < n; i++) {
    const b = new THREE.BoxGeometry(chord, tipR - hubR, thick);
    b.rotateY(stagger);
    b.translate(0, (hubR + tipR) / 2, 0);
    b.rotateX((i / n) * TAU);
    geos.push(b);
  }
  const m = mergeGeometries(geos, false) ?? hub;
  for (const g of geos) if (g !== m) g.dispose();
  return m;
}

/** Procedural fallbacks (same frame as the GLBs: axis X, normalized tip radius). */
const fallbackFor = (name: RotorDef['name']) => (): THREE.BufferGeometry => {
  if (name === 'fan_disc') {
    const blades = bladeRingGeo(22, 0.215, 0.9, 0.12, 0.012, 0.9);
    const cone = new THREE.ConeGeometry(0.215, 0.35, 24);
    cone.rotateZ(-Math.PI / 2);
    cone.translate(0.275, 0, 0);
    const m = mergeGeometries([blades, cone], false) ?? blades;
    return m;
  }
  if (name === 'compressor_rotor') return bladeRingGeo(32, 0.455, 1, 0.18, 0.012, 0.7);
  return bladeRingGeo(18, 0.58, 1, 0.18, 0.03, 0.6);
};

/** Twisted propeller blades (radial +Y, axis X), `n` copies around the axis. */
function propellerGeo(n: number, r0: number, r1: number): THREE.BufferGeometry {
  const NS = 16;
  const NC = 8;
  const L = 2 * NC;
  const pos: number[] = [];
  const idx: number[] = [];
  const loop: [number, number][] = [];
  for (let i = 0; i <= NC; i++) {
    const u = -0.5 + i / NC;
    loop.push([u, Math.pow(Math.max(0, 1 - 4 * u * u), 0.6)]);
  }
  for (let i = NC - 1; i >= 1; i--) {
    const u = -0.5 + i / NC;
    loop.push([u, -Math.pow(Math.max(0, 1 - 4 * u * u), 0.6)]);
  }
  for (let j = 0; j <= NS; j++) {
    const sp = j / NS;
    const r = r0 + (r1 - r0) * sp;
    const chord = 0.08 + 0.17 * Math.sin(Math.PI * Math.min(1, sp * 1.1 + 0.05)) * (1 - 0.35 * sp);
    const beta = 1.2 - 0.88 * Math.pow(sp, 0.8);
    const cb = Math.cos(beta);
    const sb = Math.sin(beta);
    for (const [u, t] of loop) {
      const c = u * chord;
      const th = t * 0.07 * chord;
      pos.push(c * sb + th * cb, r, c * cb - th * sb);
    }
  }
  for (let j = 0; j < NS; j++) {
    for (let k = 0; k < L; k++) {
      const a = j * L + k;
      const b = j * L + ((k + 1) % L);
      const c = (j + 1) * L + k;
      const d = (j + 1) * L + ((k + 1) % L);
      idx.push(a, c, b, b, c, d);
    }
  }
  const base = new THREE.BufferGeometry();
  base.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  base.setIndex(idx);
  const geos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < n; i++) {
    const g = base.clone();
    g.rotateX((i / n) * TAU);
    geos.push(g);
  }
  const m = mergeGeometries(geos, false) ?? base;
  m.computeVertexNormals();
  base.dispose();
  for (const g of geos) if (g !== m) g.dispose();
  return m;
}

/** Two-stage planetary reduction (identical stages): Zr = Zs + 2 Zp, (Zs + Zr) / N integer, ring fixed. */
const PL_ZS = 14;
const PL_ZP = 13;
const PL_ZR = PL_ZS + 2 * PL_ZP; // 40
const PL_N = 3; // (14 + 40) / 3 = 18
const PL_M = 0.0118; // module (scene units)
const PL_W = 0.06; // face width
/** Carrier speed / sun speed per stage = Zs / (Zs + Zr). */
const PL_KAPPA = PL_ZS / (PL_ZS + PL_ZR);
/** Visual propeller rev/s at 100 % = power turbine x kappa^2 = TP_PT_REV / 14.88 (prop angle is derived from the turbine angle in update()). */
export const PROP_REV = TP_PT_REV * PL_KAPPA * PL_KAPPA;

/** Toothed spur gear (external) or toothed annulus (internal ring), axis = X, tooth 0 centred on +Y. */
function planetGearGeo(teeth: number, internal: boolean, ringWall = 0): THREE.BufferGeometry {
  const m = PL_M;
  const rp = (teeth * m) / 2;
  const geos: THREE.BufferGeometry[] = [];
  const tw = 0.42 * Math.PI * m;
  if (!internal) {
    const body = new THREE.CylinderGeometry(rp - 0.85 * m, rp - 0.85 * m, PL_W, 32, 1);
    body.rotateZ(Math.PI / 2);
    geos.push(body);
  } else {
    const ri = rp + 0.85 * m;
    geos.push(lathe([[-PL_W / 2, ri], [-PL_W / 2, ri + ringWall], [PL_W / 2, ri + ringWall], [PL_W / 2, ri], [-PL_W / 2, ri]], 64));
  }
  const lo = internal ? rp - 0.75 * m : rp - 0.9 * m;
  const hi = internal ? rp + 0.9 * m : rp + 0.75 * m;
  for (let i = 0; i < teeth; i++) {
    const t = new THREE.BoxGeometry(PL_W, hi - lo, tw);
    t.translate(0, (hi + lo) / 2, 0);
    t.rotateX((i / teeth) * TAU);
    geos.push(t);
  }
  const g = mergeGeometries(geos, false) ?? geos[0];
  for (const x of geos) if (x !== g) x.dispose();
  return g;
}

// ---------------------------------------------------------------- flow
const LUT_N = 512;

const TEMP_KNOTS = [
  [15, 0.31, 0.76, 0.97],
  [350, 0.7, 0.9, 0.55],
  [600, 1.0, 0.8, 0.15],
  [1000, 1.0, 0.42, 0.08],
  [1500, 1.0, 0.86, 0.62],
] as const;

/** Writes colour for temperature `t` (deg C) into `arr[o..o+2]`. */
function tempColor(t: number, arr: Float32Array, o: number): void {
  const K = TEMP_KNOTS;
  if (t <= K[0][0]) {
    arr[o] = K[0][1];
    arr[o + 1] = K[0][2];
    arr[o + 2] = K[0][3];
    return;
  }
  for (let i = 1; i < K.length; i++) {
    if (t <= K[i][0]) {
      const a = K[i - 1];
      const b = K[i];
      const f = (t - a[0]) / (b[0] - a[0]);
      arr[o] = a[1] + (b[1] - a[1]) * f;
      arr[o + 1] = a[2] + (b[2] - a[2]) * f;
      arr[o + 2] = a[3] + (b[3] - a[3]) * f;
      return;
    }
  }
  const e = K[K.length - 1];
  arr[o] = e[1];
  arr[o + 1] = e[2];
  arr[o + 2] = e[3];
}

class Stream {
  readonly flow: FlowSystem;
  private readonly x: Float32Array;
  private readonly rho: Float32Array;
  private readonly th: Float32Array;
  private readonly jit: Float32Array;
  readonly rinL = new Float32Array(LUT_N);
  readonly routL = new Float32Array(LUT_N);
  readonly spdL = new Float32Array(LUT_N);
  readonly swlL = new Float32Array(LUT_N);
  readonly col = new Float32Array(LUT_N * 3);
  private readonly inv: number;

  constructor(
    private readonly count: number,
    size: number,
    private readonly x0: number,
    private readonly x1: number,
    rinF: (x: number) => number,
    routF: (x: number) => number,
    spdF: (x: number) => number,
    swlF: (x: number) => number,
    opacity: number,
  ) {
    this.flow = new FlowSystem({ count, size, opacity, detail: 6 });
    this.x = new Float32Array(count);
    this.rho = new Float32Array(count);
    this.th = new Float32Array(count);
    this.jit = new Float32Array(count);
    this.inv = (LUT_N - 1) / (x1 - x0);
    for (let i = 0; i < LUT_N; i++) {
      const x = x0 + (i / (LUT_N - 1)) * (x1 - x0);
      this.rinL[i] = rinF(x);
      this.routL[i] = routF(x);
      this.spdL[i] = spdF(x);
      this.swlL[i] = swlF(x);
    }
    for (let i = 0; i < count; i++) {
      this.x[i] = x0 + Math.random() * (x1 - x0);
      this.rho[i] = Math.random();
      this.th[i] = Math.random() * TAU;
      this.jit[i] = 0.85 + Math.random() * 0.3;
    }
  }

  step(dt: number, speed: number, swirl: number, active: number): void {
    const f = this.flow;
    f.setActiveCount(active);
    const { x0, x1, inv } = this;
    for (let i = 0; i < active; i++) {
      let x = this.x[i];
      let li = ((x - x0) * inv) | 0;
      if (li < 0) li = 0;
      else if (li >= LUT_N) li = LUT_N - 1;
      x += this.spdL[li] * speed * this.jit[i] * dt;
      if (x >= x1) {
        x = x0 + Math.random() * 0.04;
        this.rho[i] = Math.random();
        this.th[i] = Math.random() * TAU;
        this.jit[i] = 0.85 + Math.random() * 0.3;
        li = 0;
      } else {
        li = ((x - x0) * inv) | 0;
        if (li >= LUT_N) li = LUT_N - 1;
      }
      this.x[i] = x;
      const th = (this.th[i] += this.swlL[li] * swirl * dt);
      const a = this.rinL[li];
      const r = a + (this.routL[li] - a) * (0.08 + 0.84 * this.rho[i]);
      const edge = Math.min(1, (x - x0) * 4, (x1 - x) * 3);
      const c = li * 3;
      f.setParticleXYZ(i, x, r * Math.cos(th), r * Math.sin(th), this.col[c], this.col[c + 1], this.col[c + 2], edge);
    }
    f.commit();
  }

  setProfile(rinF: (x: number) => number, routF: (x: number) => number, spdF: (x: number) => number, swlF: (x: number) => number): void {
    for (let i = 0; i < LUT_N; i++) {
      const x = this.x0 + i / this.inv;
      this.rinL[i] = rinF(x);
      this.routL[i] = routF(x);
      this.spdL[i] = spdF(x);
      this.swlL[i] = swlF(x);
    }
  }

  xAt(li: number): number {
    return this.x0 + li / this.inv;
  }
  dispose(): void {
    this.flow.dispose();
  }
}

// ---------------------------------------------------------------- model
interface PartRec {
  id: PartId;
  mats: THREE.MeshStandardMaterial[];
  hl: number;
  active: boolean;
}

interface Spinner {
  pivot: THREE.Object3D;
  phase: number;
}

export interface JetModel {
  root: THREE.Group;
  update(sim: EngineSim, dt: number, t: number, speed: number): void;
  setCutaway(on: boolean): void;
  setHighlight(hover: PartId | null, selected: PartId | null, focus: readonly PartId[]): void;
  onLabelClick(cb: (part: PartId) => void): void;
  pick(clientX: number, clientY: number, camera: THREE.Camera, dom: HTMLElement): PartId | null;
  /** Screen-space label overlap avoidance; call once per frame. */
  arrangeLabels(camera: THREE.Camera, width: number, height: number, dt: number): void;
  /** Show the station ring + tag (k = 0,2,3,4,5,9). */
  showStation(k: number): void;
  /** Hide it after `delay` seconds. */
  hideStation(delay?: number): void;
  dispose(): void;
}

export async function buildJet(): Promise<JetModel> {
  const root = new THREE.Group();
  const pickRoot = new THREE.Group();
  root.add(pickRoot);
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  const planes = [plane];
  let cutaway = true;

  const parts = new Map<PartId, PartRec>();
  (Object.keys(PART_INFO) as PartId[]).forEach((id) => parts.set(id, { id, mats: [], hl: 0, active: false }));

  const clipped = <T extends THREE.MeshStandardMaterial>(m: T): T => {
    m.side = THREE.DoubleSide;
    m.clippingPlanes = planes;
    m.emissiveIntensity = 1;
    return m;
  };
  const reg = <T extends THREE.MeshStandardMaterial>(id: PartId, m: T): T => {
    parts.get(id)!.mats.push(m);
    return m;
  };

  // materials per part
  const matCasing = (id: PartId) => reg(id, clipped(castIron({ color: 0x3f484e })));
  const matCowl = (id: PartId) => reg(id, clipped(steel({ color: 0x59636b, roughness: 0.5, metalness: 0.6 })));
  const matStator = (id: PartId) => reg(id, clipped(steel({ color: 0xa5b0b7, roughness: 0.35 })));
  const matDrum = (id: PartId, hot: boolean) =>
    reg(id, clipped(hot ? castIron({ color: 0x4d4742, metalness: 0.9, roughness: 0.4 }) : titanium({ color: 0x8c96a0 })));

  const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, id: PartId, clip: boolean, parent: THREE.Object3D = pickRoot): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    m.userData.partId = id;
    m.userData.clip = clip;
    parent.add(m);
    return m;
  };

  const cutLines: THREE.Line[] = [];
  const cutMat = new THREE.LineBasicMaterial({ color: 0xff7a1a, toneMapped: false });
  function cutLine(pts: [number, number][]): THREE.Line[] {
    const out: THREE.Line[] = [];
    for (const sgn of [1, -1]) {
      const g = new THREE.BufferGeometry().setFromPoints(pts.map(([x, r]) => new THREE.Vector3(x, sgn * r, 0)));
      const l = new THREE.Line(g, cutMat);
      root.add(l);
      cutLines.push(l);
      out.push(l);
    }
    return out;
  }

  // ---- swappable groups (fade + radial scale)
  interface Group {
    objs: THREE.Object3D[];
    lines: THREE.Line[];
    labels: Label[];
    mats: THREE.Material[];
    v: number;
    tp: boolean;
    show: (t: EngineType, ab: boolean) => boolean;
  }
  const makeGroup = (show: Group['show']): Group => ({ objs: [], lines: [], labels: [], mats: [], v: 1, tp: false, show });
  const gFan = makeGroup((t) => t === 'turbofan');
  const gInlet = makeGroup((t) => t !== 'turbofan');
  const gNose = makeGroup((t) => t === 'turbojet');
  const gGear = makeGroup((t) => t === 'turboprop');
  const gProp = makeGroup((t) => t === 'turboprop');
  const gAB = makeGroup((t, ab) => t === 'turbojet' && ab);
  const groups = [gFan, gInlet, gNose, gGear, gProp, gAB];
  for (const g of groups) g.v = g.show('turbofan', false) ? 1 : 0;
  const gAdd = (g: Group, ...o: THREE.Object3D[]): void => {
    g.objs.push(...o);
  };

  // ---- casings, cowls, hub drums per section
  const caseMats = new Map<PartId, THREE.MeshStandardMaterial>();
  const cowlMats = new Map<PartId, THREE.MeshStandardMaterial>();
  for (const s of SECTIONS) {
    const cm = matCasing(s.part);
    const wm = matCowl(s.part);
    caseMats.set(s.part, cm);
    cowlMats.set(s.part, wm);
    mk(lathe(sampleShell(s.x0, s.x1, casingR)), cm, s.part, true);
    cutLine(sampleShell(s.x0, s.x1, cowlR, 0.04));
    const cowl = sampleShell(s.x0, s.x1, cowlR);
    if (s.part === 'lpc') cowl.unshift([0.236, 0.41], [0.246, 0.436]);
    mk(lathe(cowl), wm, s.part, true);
    if (s.part === 'combustor') continue;
    if (s.part === 'nozzle') {
      // exhaust cone (solid, whole)
      const cone = sampleShell(2.56, 3.15, (x) => rin(x) * 0.99, 0.02);
      cone.push([3.15, 0]);
      const coneMat = reg('nozzle', castIron({ color: 0x59534e, metalness: 0.85, roughness: 0.45 }));
      mk(lathe(cone), coneMat, 'nozzle', false);
      continue;
    }
    const hot = s.part === 'hpt' || s.part === 'lpt';
    mk(lathe(sampleShell(s.x0, s.x1, (x) => rin(x) * 0.985)), matDrum(s.part, hot), s.part, true);
  }

  // ---- combustor liners + fuel nozzles
  {
    const lm = reg('combustor', clipped(hotEmissive(1, { color: 0x6a4a3a })));
    mk(lathe(sampleShell(1.44, 1.84, (x) => rout(x) - 0.004)), lm, 'combustor', true);
    mk(lathe(sampleShell(1.44, 1.84, (x) => rin(x) * 1.0)), lm, 'combustor', true);
    // dilution-hole rings (decor)
    const nozzleMat = reg('combustor', clipped(bronze()));
    const NN = 18;
    const rm = 0.21;
    const stemLen = casingR(1.5) - rm;
    const tipGeo = new THREE.ConeGeometry(0.016, 0.07, 10);
    tipGeo.rotateZ(-Math.PI / 2);
    const stemGeo = new THREE.CylinderGeometry(0.006, 0.006, stemLen, 8);
    const tips = new THREE.InstancedMesh(tipGeo, nozzleMat, NN);
    const stems = new THREE.InstancedMesh(stemGeo, nozzleMat, NN);
    tips.userData.partId = stems.userData.partId = 'combustor';
    tips.userData.clip = stems.userData.clip = true;
    const d = new THREE.Object3D();
    for (let i = 0; i < NN; i++) {
      const phi = (i / NN) * TAU;
      d.position.set(1.5, rm * Math.cos(phi), rm * Math.sin(phi));
      d.rotation.set(0, 0, 0);
      d.updateMatrix();
      tips.setMatrixAt(i, d.matrix);
      const rs = rm + stemLen / 2;
      d.position.set(1.5, rs * Math.cos(phi), rs * Math.sin(phi));
      d.rotation.set(phi, 0, 0);
      d.updateMatrix();
      stems.setMatrixAt(i, d.matrix);
    }
    pickRoot.add(tips, stems);
  }

  // ---- stator vane rings
  for (const sd of STATORS) {
    const mat = matStator(sd.part);
    const geo = new THREE.BoxGeometry(sd.chord, 1, 0.006);
    const inst = new THREE.InstancedMesh(geo, mat, sd.count * sd.xs.length);
    inst.userData.partId = sd.part;
    inst.userData.clip = true;
    const d = new THREE.Object3D();
    const rm = new THREE.Matrix4();
    let k = 0;
    for (const x of sd.xs) {
      const a = rin(x) * 1.0;
      const b = rout(x);
      const span = b - a;
      for (let i = 0; i < sd.count; i++) {
        d.position.set(x, (a + b) / 2, 0);
        d.rotation.set(0, sd.stagger * (i % 2 === 0 ? 1 : 1), 0);
        d.scale.set(1, span, 1);
        d.updateMatrix();
        rm.makeRotationX((i / sd.count) * TAU + x * 3);
        inst.setMatrixAt(k++, rm.multiply(d.matrix));
      }
    }
    pickRoot.add(inst);
  }

  // ---- nacelle + OGV (part: bypass)
  {
    // exterior: matte light grey; interior (duct wall): darker, slightly metallic so it never washes out
    const matOut = reg('bypass', clipped(steel({ color: 0xb4bcc2, roughness: 0.8, metalness: 0.15 })));
    const matIn = reg('bypass', clipped(steel({ color: 0x3a434a, roughness: 0.5, metalness: 0.6 })));
    const inner = new THREE.SplineCurve(NAC_IN.slice(1).map((p) => new THREE.Vector2(p[0], p[1]))).getPoints(48);
    const outer = new THREE.SplineCurve(NAC_OUT.map((p) => new THREE.Vector2(p[0], p[1]))).getPoints(48);
    gAdd(gFan, mk(lathe(inner.map((p): [number, number] => [p.x, p.y]), 96), matIn, 'bypass', true));
    const prof: [number, number][] = [[-0.5, 0.96], [-0.508, 0.972]];
    for (const p of outer) prof.push([p.x, p.y]);
    gAdd(gFan, mk(lathe(prof, 96), matOut, 'bypass', true));
    // orange "cut cap" lines where the section plane slices the shells
    gFan.lines.push(...cutLine(inner.map((p): [number, number] => [p.x, p.y])), ...cutLine(prof));

    const NV = 40;
    const x = 0.36;
    const a = cowlR(x) + 0.005;
    const b = pw(NAC_IN, x) - 0.005;
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.04, 1, 0.01), matStator('bypass'), NV);
    inst.userData.partId = 'bypass';
    inst.userData.clip = true;
    const d = new THREE.Object3D();
    const rm = new THREE.Matrix4();
    for (let i = 0; i < NV; i++) {
      d.position.set(x, (a + b) / 2, 0);
      d.rotation.set(0, 0.35, 0);
      d.scale.set(1, b - a, 1);
      d.updateMatrix();
      rm.makeRotationX((i / NV) * TAU);
      inst.setMatrixAt(i, rm.multiply(d.matrix));
    }
    pickRoot.add(inst);
    gAdd(gFan, inst);
  }

  // ---- turbojet / turboprop inlet cowl, turbojet nose cone
  {
    const inlet: [number, number][] = [[-0.7, 0.425], [-0.68, 0.44], [-0.4, 0.437], [0.246, 0.436]];
    gAdd(gInlet, mk(lathe(inlet), reg('lpc', clipped(steel({ color: 0x59636b, roughness: 0.5, metalness: 0.6 }))), 'lpc', true));
    gInlet.lines.push(...cutLine(inlet));
    const nose: [number, number][] = [[-0.62, 0], [-0.58, 0.05], [-0.5, 0.1], [-0.38, 0.16], [-0.2, 0.2], [0.0, 0.22], [0.26, 0.22]];
    gAdd(gNose, mk(lathe(nose), reg('lpc', clipped(titanium({ color: 0x8c96a0 }))), 'lpc', true));
  }

  // ---- reduction gearbox (turboprop): two-stage planetary (epicyclic), ring gears fixed, stage-1 carrier -> stage-2 sun, stage-2 carrier = prop shaft
  interface Stage {
    sun: THREE.Object3D;
    carrier: THREE.Object3D;
    planets: { obj: THREE.Object3D; psi: number }[];
  }
  const stages: Stage[] = [];
  {
    const hm = reg('gearbox', clipped(castIron({ color: 0x4a5258, metalness: 0.7, roughness: 0.45 })));
    gAdd(gGear, mk(lathe(GEAR_PROF, 64), hm, 'gearbox', true));
    gGear.lines.push(...cutLine(GEAR_PROF));
    const gm = reg('gearbox', clipped(steel({ color: 0xc9a46a, roughness: 0.35, metalness: 0.85 })));
    const rm = reg('gearbox', clipped(steel({ color: 0x8e9aa3, roughness: 0.4, metalness: 0.8 })));
    const tm = reg('gearbox', clipped(titanium({ color: 0xd0d8dd })));
    const gb = new THREE.Group();
    pickRoot.add(gb);
    gAdd(gGear, gb);
    const sunG = planetGearGeo(PL_ZS, false);
    const planetG = planetGearGeo(PL_ZP, false);
    const ringG = planetGearGeo(PL_ZR, true, 1.4 * PL_M);
    const orbit = ((PL_ZS + PL_ZP) * PL_M) / 2;
    const cyl = (r: number, x0: number, x1: number, seg = 20): THREE.BufferGeometry => {
      const c = new THREE.CylinderGeometry(r, r, x1 - x0, seg);
      c.rotateZ(Math.PI / 2);
      c.translate((x0 + x1) / 2, 0, 0);
      return c;
    };
    // fixed ring phase so planets (spaced 2pi/N, psi0 = 0) mesh with it: r0 = pi (Zp - 2) / Zr
    const r0 = (Math.PI * (PL_ZP - 2)) / PL_ZR;
    const build = (xc: number, carrierX: number): Stage => {
      const ring = mk(ringG, rm, 'gearbox', true, gb);
      ring.position.x = xc;
      ring.rotation.x = r0;
      const sun = mk(sunG, gm, 'gearbox', true, gb);
      sun.position.x = xc;
      const carrier = new THREE.Group();
      gb.add(carrier);
      mk(cyl(orbit + 0.026, carrierX - 0.006, carrierX + 0.006, 36), rm, 'gearbox', true, carrier);
      const planets: Stage['planets'] = [];
      for (let i = 0; i < PL_N; i++) {
        const psi = (i / PL_N) * TAU;
        const p = mk(planetG, gm, 'gearbox', true, carrier);
        p.position.set(xc, orbit * Math.cos(psi), orbit * Math.sin(psi));
        planets.push({ obj: p, psi });
        const pin = mk(cyl(0.012, carrierX, xc + PL_W / 2 + 0.004, 10), tm, 'gearbox', true, carrier);
        pin.position.set(0, orbit * Math.cos(psi), orbit * Math.sin(psi));
      }
      const st: Stage = { sun, carrier, planets };
      stages.push(st);
      return st;
    };
    const s2 = build(-0.5, -0.552); // output stage (towards the propeller)
    const s1 = build(-0.33, -0.372); // input stage (first in stages[] order is s2; update walks sun-2 -> sun-1)
    // carrier 1 -> sun 2 sleeve (rotates with carrier 1), input shaft from the free turbine into sun 1, prop shaft on carrier 2
    mk(cyl(0.035, -0.47, -0.372, 20), tm, 'gearbox', true, s1.carrier);
    mk(cyl(0.032, -0.3, 0.14, 20), tm, 'gearbox', true, s1.sun);
    mk(cyl(0.045, -0.78, -0.552, 24), tm, 'gearbox', true, s2.carrier);
  }

  // ---- propeller
  const propPivot = new THREE.Group();
  {
    const pm = reg('prop', castIron({ color: 0x2c3237, metalness: 0.5, roughness: 0.4 }));
    pm.side = THREE.DoubleSide;
    const blades = mk(propellerGeo(PROP_BLADES, 0.2, 0.95), pm, 'prop', false, propPivot);
    blades.position.x = 0.02;
    const sm = reg('prop', titanium({ color: 0xb8c2c9, roughness: 0.25 }));
    mk(lathe([[-0.3, 0], [-0.28, 0.07], [-0.2, 0.14], [-0.08, 0.195], [0.05, 0.215], [0.14, 0.215], [0.14, 0.0]], 48), sm, 'prop', false, propPivot);
    propPivot.position.x = -0.82;
    propPivot.userData.partId = 'prop';
    propPivot.userData.clip = false;
    pickRoot.add(propPivot);
    gAdd(gProp, propPivot);
  }

  // ---- afterburner duct (turbojet, optional)
  {
    const prof: [number, number][] = [[2.74, 0.36], [3.0, 0.375], [3.45, 0.375], [3.65, 0.34], [3.8, 0.345]];
    const am = reg('afterburner', clipped(castIron({ color: 0x4d4742, metalness: 0.9, roughness: 0.4 })));
    gAdd(gAB, mk(lathe(prof), am, 'afterburner', true));
    gAB.lines.push(...cutLine(prof));
    const fm = reg('afterburner', clipped(bronze({ color: 0xc58a4a })));
    const ring = new THREE.TorusGeometry(0.25, 0.012, 8, 40);
    ring.rotateY(Math.PI / 2);
    ring.translate(3.05, 0, 0);
    gAdd(gAB, mk(ring, fm, 'afterburner', true));
    for (let i = 0; i < 8; i++) {
      const bar = new THREE.CylinderGeometry(0.006, 0.006, 0.17, 6);
      bar.translate(0, 0.205, 0);
      bar.rotateX((i / 8) * TAU);
      bar.translate(2.95, 0, 0);
      gAdd(gAB, mk(bar, fm, 'afterburner', true));
    }
  }

  // ---- shafts (spool)
  {
    const n1 = reg('spool', titanium({ color: 0xd0d8dd, roughness: 0.25 }));
    const g = new THREE.CylinderGeometry(0.045, 0.045, 2.7, 24);
    g.rotateZ(Math.PI / 2);
    g.translate(1.25, 0, 0);
    mk(g, n1, 'spool', false);
    const n2m = reg('spool', clipped(bronze({ color: 0xc58a4a })));
    mk(lathe([[0.64, 0.1], [1.95, 0.1]], 40), n2m, 'spool', true);
  }

  // ---- rotors (GLB with procedural fallback)
  const spin1: Spinner[] = [];
  const spin2: Spinner[] = [];
  const rotorMats = new Map<PartId, THREE.MeshStandardMaterial>();
  const rotorMat = (id: PartId): THREE.MeshStandardMaterial => {
    let m = rotorMats.get(id);
    if (!m) {
      const hot = id === 'hpt' || id === 'lpt';
      m = reg(id, hot ? castIron({ color: 0x4d4742, metalness: 0.9, roughness: 0.4 }) : titanium());
      m.emissiveIntensity = 1;
      rotorMats.set(id, m);
    }
    return m;
  };
  await Promise.all(
    ROTORS.map(async (rd, idx) => {
      const obj = await loadPart(rd.name, fallbackFor(rd.name));
      setPartMaterial(obj, rotorMat(rd.part), false);
      obj.scale.set(rd.sx, rd.tip, rd.tip);
      if (rd.name === 'fan_disc') obj.rotation.y = Math.PI; // GLB spinner points +X -> flip to -X
      const pivot = new THREE.Group();
      pivot.position.x = rd.x;
      pivot.userData.partId = rd.part;
      pivot.userData.clip = false;
      pivot.add(obj);
      pickRoot.add(pivot);
      if (rd.part === 'fan') gAdd(gFan, pivot);
      (rd.spool === 1 ? spin1 : spin2).push({ pivot, phase: idx * 0.61 });
    }),
  );

  // ---- flames, light, shock diamonds
  const flameTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,250,225,1)');
    grd.addColorStop(0.25, 'rgba(255,170,60,0.85)');
    grd.addColorStop(0.6, 'rgba(255,80,20,0.3)');
    grd.addColorStop(1, 'rgba(255,60,10,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  const flameMat = new THREE.SpriteMaterial({ map: flameTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false });
  const flames: THREE.Sprite[] = [];
  for (let i = 0; i < 18; i++) {
    const phi = ((i + 0.5) / 18) * TAU;
    const s = new THREE.Sprite(flameMat);
    s.position.set(1.6, 0.21 * Math.cos(phi), 0.21 * Math.sin(phi));
    s.userData.phase = i * 1.7;
    s.visible = false;
    root.add(s);
    flames.push(s);
  }
  const glow = new THREE.PointLight(0xff7a30, 0, 1.6, 1.5);
  glow.position.set(1.65, 0, 0);
  root.add(glow);

  const plumeTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d')!;
    const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, 'rgba(255,225,180,0.9)');
    grd.addColorStop(0.3, 'rgba(255,150,70,0.45)');
    grd.addColorStop(0.7, 'rgba(255,100,40,0.12)');
    grd.addColorStop(1, 'rgba(255,90,30,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  const plumeMat = new THREE.SpriteMaterial({ map: plumeTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, toneMapped: false });
  const plume: THREE.Sprite[] = [];
  for (let i = 0; i < 5; i++) {
    const sp = new THREE.Sprite(plumeMat);
    sp.position.set(3.3 + i * 0.32, 0, 0);
    sp.visible = false;
    root.add(sp);
    plume.push(sp);
  }

  // ---- afterburner flame + shock diamonds (soft additive sprites)
  const abMat = new THREE.SpriteMaterial({ map: plumeTex, color: 0xffa24a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, toneMapped: false });
  const abCoreMat = new THREE.SpriteMaterial({ map: plumeTex, color: 0xcfe4ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, toneMapped: false });
  const abSprites: THREE.Sprite[] = [];
  for (let i = 0; i < 6; i++) {
    const sp = new THREE.Sprite(abMat);
    sp.visible = false;
    root.add(sp);
    abSprites.push(sp);
  }
  const diamondTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.3, 'rgba(190,215,255,0.7)');
    grd.addColorStop(1, 'rgba(120,160,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  const diamondMat = new THREE.SpriteMaterial({ map: diamondTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, toneMapped: false });
  const diamonds: THREE.Sprite[] = [];
  for (let i = 0; i < 6; i++) {
    const sp = new THREE.Sprite(diamondMat);
    sp.visible = false;
    root.add(sp);
    diamonds.push(sp);
  }
  const abCore = new THREE.Sprite(abCoreMat);
  abCore.visible = false;
  root.add(abCore);
  const abLight = new THREE.PointLight(0xffa860, 0, 2.5, 1.5);
  abLight.position.set(3.4, 0, 0);
  root.add(abLight);

  // ---- particle streams
  const coreSpd: Tbl = [
    [-0.7, 0.8],
    [0, 1.0],
    [0.3, 1.0],
    [1.4, 0.8],
    [1.5, 0.55],
    [1.8, 0.6],
    [1.9, 1.0],
    [2.56, 1.5],
    [2.8, 2.2],
    [3.7, 2.5],
  ];
  // core stream is split at the LPC: the front part (in front of the fan) depth-tests so the
  // fan blades occlude it; the part downstream reads through the blades (no depth test).
  const X_SPLIT = 0.3;
  let curType: EngineType = 'turbofan';
  const coreRin = (x: number): number => (curType === 'turboprop' && x < 0.26 ? Math.max(rin(x), gearR(x) + 0.012) : rin(x));
  const coreSpdF = (x: number): number => pw(coreSpd, x, 1) * (curType === 'turbojet' ? 1 + 0.5 * smoothstep(1.9, 2.8, x) : curType === 'turboprop' ? 1 - 0.3 * smoothstep(1.9, 2.8, x) : 1);
  const coreSwl = (x: number): number => smoothstep(-0.1, 0.1, x) * (1 - smoothstep(1.2, 1.5, x)) * 1.6;
  const mkCore = (n: number, x0: number, x1: number): Stream => new Stream(n, 0.015, x0, x1, coreRin, rout, coreSpdF, coreSwl, 1);
  const CORE_F = 400;
  const CORE_B = 1500;
  const coreF = mkCore(CORE_F, -0.7, X_SPLIT);
  const coreB = mkCore(CORE_B, X_SPLIT, 3.7);
  const cores = [coreF, coreB];
  const bypassIn = (x: number): number => (x < 0.26 ? 0.46 : x <= 2.78 ? cowlR(x) + 0.012 : rout(x) + 0.02);
  const bypassOut = (x: number): number => (x <= 2.35 ? pw(NAC_IN, x) - 0.035 : 0.685 - (0.13 * (x - 2.35)) / 1.35);
  const bypassSpd = (x: number): number => 1.35 * (x > 2.35 ? 1.35 : 1);
  const bypassSwl = (x: number): number => smoothstep(-0.1, 0.1, x) * (1 - smoothstep(0.3, 0.5, x)) * 1.3;
  // propeller wash: outside the nacelle, accelerated, helical, slightly contracting
  const washOut = (x: number): number => 0.93 - 0.22 * smoothstep(0, 3.7, x);
  const washSpd = (x: number): number => 1.15 + 0.2 * smoothstep(0, 2, x);
  const washSwl = (x: number): number => 1.8 * (1 - 0.5 * smoothstep(0, 3.7, x));
  const bypass = new Stream(1100, 0.0098, -0.7, 3.7, bypassIn, bypassOut, bypassSpd, bypassSwl, 0.85);
  type Kind = 'bypass' | 'wash' | 'none';
  let curKind: Kind = 'bypass';
  let streamK = 1;
  const applyKind = (k: Kind): void => {
    if (k === 'bypass') bypass.setProfile(bypassIn, bypassOut, bypassSpd, bypassSwl);
    else if (k === 'wash') bypass.setProfile(bypassIn, washOut, washSpd, washSwl);
  };
  {
    // depth-tested streams: blades/fan occlude them (no depth write, drawn after the engine)
    for (const st of [coreF, bypass]) {
      const m = st.flow.mesh.material as THREE.MeshBasicMaterial;
      m.depthTest = true;
      m.depthWrite = false;
      m.transparent = true;
    }
    const cm = coreB.flow.mesh.material as THREE.MeshBasicMaterial;
    cm.depthTest = false;
    cm.transparent = true;
    coreF.flow.mesh.renderOrder = 10;
    coreB.flow.mesh.renderOrder = 10;
    bypass.flow.mesh.renderOrder = 9;
  }
  for (const st of [coreF, coreB, bypass]) {
    (st.flow.mesh.material as THREE.MeshBasicMaterial).clippingPlanes = planes;
    root.add(st.flow.mesh);
  }
  // bypass colour: cyan, slightly whiter after the nozzle
  for (let i = 0; i < LUT_N; i++) {
    const x = bypass.xAt(i);
    const w = smoothstep(2.5, 3.5, x) * 0.5;
    bypass.col[i * 3] = 0.31 + (0.75 - 0.31) * w;
    bypass.col[i * 3 + 1] = 0.76 + (0.88 - 0.76) * w;
    bypass.col[i * 3 + 2] = 0.97;
  }

  // ---- labels
  let labelCb: ((part: PartId) => void) | null = null;
  const labels: { part: PartId; label: Label; on: boolean; dx: number; dy: number; nudge: number; w: number; line: HTMLElement | null; tag: HTMLElement | null }[] = [];
  const labelGroup = new Map<Label, Group>();
  const addAnchor = (part: PartId, idx: number, text: string, x: number, y: number, dx: number, dy: number): void => {
    const a = new THREE.Object3D();
    a.position.set(x, y, 0);
    root.add(a);
    const label = addLabel(a, idx, text, new THREE.Vector3(), { leader: { dx, dy } });
    const tag = label.element.querySelector('.cl-tag') as HTMLElement | null;
    if (tag) {
      tag.style.cursor = 'pointer';
      tag.addEventListener('click', () => labelCb?.(part));
    }
    labels.push({ part, label, on: false, dx, dy, nudge: 0, w: 0, line: label.element.querySelector('.cl-line'), tag });
  };
  const lastLabel = (): Label => labels[labels.length - 1].label;
  addAnchor('fan', 1, PART_INFO.fan.short, 0, 0.88, -36, -40);
  addAnchor('lpc', 2, PART_INFO.lpc.short, 0.43, 0.41, 22, -52);
  addAnchor('hpc', 3, PART_INFO.hpc.short, 1.0, -0.27, 22, 54);
  addAnchor('combustor', 4, PART_INFO.combustor.short, 1.64, 0.3, 22, -52);
  addAnchor('hpt', 5, PART_INFO.hpt.short, 1.97, -0.25, 22, 54);
  addAnchor('lpt', 6, PART_INFO.lpt.short, 2.34, 0.33, 22, -52);
  addAnchor('nozzle', 7, PART_INFO.nozzle.short, 2.7, -0.3, 22, 54);
  addAnchor('bypass', 8, PART_INFO.bypass.short, 1.2, 0.99, 24, -40);
  addAnchor('gearbox', 9, PART_INFO.gearbox.short, -0.4, 0.3, -30, -50);
  addAnchor('prop', 10, PART_INFO.prop.short, -0.82, 0.93, -40, -30);
  addAnchor('afterburner', 11, PART_INFO.afterburner.short, 3.3, 0.37, 22, -52);
  for (const l of labels) {
    const g = l.part === 'fan' || l.part === 'bypass' ? gFan : l.part === 'gearbox' ? gGear : l.part === 'prop' ? gProp : l.part === 'afterburner' ? gAB : null;
    if (g) {
      g.labels.push(l.label);
      labelGroup.set(l.label, g);
    }
  }
  void lastLabel;

  // ---- screen-space label overlap avoidance (preallocated, no per-frame allocation)
  const NL = labels.length;
  const lpos = new THREE.Vector3();
  const rx0 = new Float32Array(NL);
  const rx1 = new Float32Array(NL);
  const ry0 = new Float32Array(NL);
  const ry1 = new Float32Array(NL);
  const rOn = new Uint8Array(NL);
  const rDy = new Float32Array(NL);
  const TAG_H = 24;
  const TAG_GAP = 6;
  function arrangeLabels(camera: THREE.Camera, w: number, hh: number, dt: number): void {
    if (w < 2) return;
    for (let i = 0; i < NL; i++) {
      const l = labels[i];
      const vis = !!l.tag && !l.label.element.classList.contains('is-hidden');
      rOn[i] = vis ? 1 : 0;
      if (!vis) continue;
      if (l.w === 0) l.w = l.tag!.offsetWidth;
      l.label.object.getWorldPosition(lpos);
      lpos.project(camera);
      const ax = (lpos.x * 0.5 + 0.5) * w;
      const ay = (-lpos.y * 0.5 + 0.5) * hh;
      const x0 = l.dx >= 0 ? ax + l.dx : ax + l.dx - l.w;
      rx0[i] = x0;
      rx1[i] = x0 + l.w;
      ry0[i] = ay; // anchor y, tag centre = ay + dy
      rDy[i] = l.dy;
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < NL; i++) {
        if (!rOn[i]) continue;
        for (let j = 0; j < i; j++) {
          if (!rOn[j]) continue;
          const ci = ry0[i] + rDy[i];
          const cj = ry0[j] + rDy[j];
          if (rx0[i] < rx1[j] && rx1[i] > rx0[j] && Math.abs(ci - cj) < TAG_H) rDy[i] += (labels[i].dy >= 0 ? 1 : -1) * (TAG_H + TAG_GAP);
        }
      }
    }
    for (let i = 0; i < NL; i++) {
      if (!rOn[i]) continue;
      const l = labels[i];
      l.nudge = damp(l.nudge, rDy[i] - l.dy, 14, dt);
      if (Math.abs(l.nudge) < 0.05) l.nudge = 0;
      const dy = l.dy + l.nudge;
      l.line!.style.width = `${Math.hypot(l.dx, dy)}px`;
      l.line!.style.transform = `rotate(${Math.atan2(dy, l.dx)}rad)`;
      l.tag!.style.top = `${dy}px`;
    }
  }

  // ---- station marker (R15-12): thin cyan torus ring + tag at the duct radius
  const STATION_NAMES: Record<number, string> = { 0: '대기', 2: '압축기 입구', 3: '압축기 출구', 4: '터빈 입구', 5: '터빈 출구', 9: '노즐 출구' };
  const stationX = (k: number, type: EngineType): number => {
    switch (k) {
      case 0: return type === 'turboprop' ? -1.05 : -0.55;
      case 2: return type === 'turbofan' ? 0 : 0.26;
      case 3: return 1.42;
      case 4: return 1.86;
      case 5: return 2.56;
      default: return 2.78;
    }
  };
  const stationR = (k: number, x: number, type: EngineType): number => {
    if (k === 0) return type === 'turboprop' ? 0.5 : type === 'turbojet' ? 0.5 : cowlR(-0.2) * 0.98;
    if (k === 2 && type === 'turbofan') return cowlR(0.02);
    return cowlR(x);
  };
  const stMat = new THREE.MeshBasicMaterial({ color: 0x4fc3f7, transparent: true, opacity: 0.95, depthTest: false });
  const stRing = new THREE.Mesh(new THREE.TorusGeometry(1, 0.012, 10, 96), stMat);
  stRing.rotation.y = Math.PI / 2;
  stRing.renderOrder = 20;
  stRing.visible = false;
  root.add(stRing);
  const stAnchor = new THREE.Object3D();
  root.add(stAnchor);
  const stLabel = addLabel(stAnchor, 'ST', '', new THREE.Vector3(), { leader: { dx: -26, dy: 150 }, className: 'cl-st' });
  stLabel.setVisible(false);
  const stIdx = stLabel.element.querySelector('.cl-idx') as HTMLElement | null;
  const stTxt = stLabel.element.querySelector('.cl-tag > span:last-child') as HTMLElement | null;
  let stHide = -1;
  function showStation(k: number): void {
    const x = stationX(k, curType);
    const r = stationR(k, x, curType);
    stRing.position.set(x, 0, 0);
    stRing.scale.set(r, r, r);
    stRing.visible = true;
    stAnchor.position.set(x, -r, 0);
    if (stIdx) stIdx.textContent = `ST ${k}`;
    if (stTxt) stTxt.textContent = STATION_NAMES[k] ?? '';
    stLabel.setVisible(true);
    stHide = -1;
  }
  function hideStation(delay = 0.3): void {
    stHide = delay;
  }

  // ---- state
  let hover: PartId | null = null;
  let selected: PartId | null = null;
  let focus: readonly PartId[] = [];
  let a1 = 0;
  let a2 = 0;
  let lastSwirlN1 = 0;
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  const heatOf = (id: PartId, sim: EngineSim): number => {
    const tc = sim.tc;
    switch (id) {
      case 'lpc':
        return 15 + 0.22 * (tc - 15);
      case 'hpc':
        return tc;
      case 'combustor':
        return sim.tb;
      case 'hpt':
        return sim.tb * 0.85 + sim.egt * 0.15;
      case 'lpt':
        return sim.egt * 1.05;
      case 'nozzle':
        return sim.egt * 0.95;
      case 'afterburner':
        return sim.egt * 0.9 + 1000 * sim.ab; // reheat ~1,700–2,000 °C when lit
      default:
        return 15;
    }
  };

  const HEAT_GAIN: Partial<Record<PartId, number>> = { combustor: 0.9, hpt: 0.26, lpt: 0.12, nozzle: 0.18, hpc: 0.2, lpc: 0.1, afterburner: 0.2 };

  const coreTemp = (x: number, tc: number, tb: number, egt: number): number => {
    if (x < 0.26) return 15;
    if (x < 0.64) return 15 + 0.22 * (tc - 15) * smoothstep(0.26, 0.64, x);
    if (x < 1.42) {
      const t0 = 15 + 0.22 * (tc - 15);
      return t0 + (tc - t0) * smoothstep(0.64, 1.42, x);
    }
    if (x < 1.86) return tc + (tb - tc) * smoothstep(1.5, 1.7, x);
    if (x < 2.56) return tb + (egt - tb) * smoothstep(1.86, 2.56, x);
    const mix = smoothstep(2.78, 3.6, x);
    return egt + (15 + (egt - 15) * 0.5 - egt) * mix;
  };

  let ap = 0;
  const typeParts = (type: EngineType): void => {
    curType = type;
    coreF.setProfile(coreRin, rout, coreSpdF, coreSwl);
    coreB.setProfile(coreRin, rout, coreSpdF, coreSwl);
    for (const l of labels) {
      l.label.setText(partInfo(type, l.part).short);
      l.w = 0;
    }
  };

  const applyGroup = (g: Group, on: boolean, dt: number): void => {
    g.v = damp(g.v, on ? 1 : 0, 9, dt);
    if (on && g.v > 0.995) g.v = 1;
    if (!on && g.v < 0.01) g.v = 0;
    const vis = g.v > 0.01;
    const s = 0.8 + 0.2 * g.v;
    const tp = g.v < 1;
    if (g.mats.length === 0) {
      const set = new Set<THREE.Material>();
      for (const o of g.objs) o.traverse((c) => {
        const m = (c as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (m) for (const x of Array.isArray(m) ? m : [m]) set.add(x);
      });
      g.mats = [...set];
    }
    for (const o of g.objs) {
      o.visible = vis;
      o.scale.set(1, s, s);
    }
    for (const l of g.lines) {
      l.userData.swap = vis;
      l.visible = vis && cutaway;
    }
    for (const l of g.labels) l.setVisible(vis);
    if (tp !== g.tp || tp) {
      g.tp = tp;
      for (const m of g.mats) {
        if (m.transparent !== tp) {
          m.transparent = tp;
          m.needsUpdate = true;
        }
        m.opacity = g.v;
      }
    }
  };

  function update(sim: EngineSim, dt: number, t: number, speed: number): void {
    if (stHide >= 0) {
      stHide -= dt;
      if (stHide < 0) {
        stRing.visible = false;
        stLabel.setVisible(false);
        stHide = -2;
      }
    }
    if (sim.type !== curType) typeParts(sim.type);
    const ty = sim.type;
    for (const g of groups) applyGroup(g, g.show(ty, sim.afterburner), dt);
    const tp = ty === 'turboprop';
    a1 += sim.n1 * (tp ? TP_PT_REV : N1_REV) * speed * TAU * dt;
    a2 += sim.n2 * (tp ? TP_GG_REV : N2_REV) * speed * TAU * dt;
    // prop shaft = power-turbine angle through both stages (carrier/sun = kappa each): exactly a1 / 14.88
    if (tp) ap = a1 * PL_KAPPA * PL_KAPPA;
    const a1v = ty === 'turbojet' ? a2 : a1;
    for (const s of spin1) s.pivot.rotation.x = a1v + s.phase;
    for (const s of spin2) s.pivot.rotation.x = a2 + s.phase;
    propPivot.rotation.x = ap;
    // stages[0] = output stage (carrier = prop shaft, angle ap); its sun turns with carrier 1; sun 1 is the turbine input
    let thS = ap / PL_KAPPA;
    for (const st of stages) {
      const thC = thS * PL_KAPPA;
      st.sun.rotation.x = thS;
      st.carrier.rotation.x = thC;
      const A = thS - thC; // sun relative to carrier
      for (const p of st.planets) p.obj.rotation.x = p.psi + Math.PI - Math.PI / PL_ZP - (PL_ZS / PL_ZP) * (A - p.psi);
      thS /= PL_KAPPA;
    }

    // highlight + heat glow
    const pulse = 0.5 + 0.5 * Math.sin(t * 5);
    for (const rec of parts.values()) {
      const want = hover === rec.id || selected === rec.id || focus.includes(rec.id) ? 1 : 0;
      rec.hl = damp(rec.hl, want, 14, dt);
      const hlI = rec.hl * (0.3 + 0.2 * pulse);
      const heatI = smoothstep(380, 1500, heatOf(rec.id, sim)) * (HEAT_GAIN[rec.id] ?? 0.2);
      const r = heatI + hlI;
      const g = heatI * 0.33 + hlI * 0.5;
      const b = heatI * 0.07 + hlI * 0.1;
      for (const m of rec.mats) m.emissive.setRGB(r, g, b);
      const on = rec.hl > 0.5;
      if (on !== rec.active) {
        rec.active = on;
        for (const l of labels) if (l.part === rec.id) l.label.setActive(on);
      }
    }

    // flames / light
    const fuel = sim.fuelOn;
    const fScale = (0.07 + 0.2 * sim.n2 * sim.n2) * fuel;
    for (const f of flames) {
      const ph = f.userData.phase as number;
      const fl = 1 + 0.18 * Math.sin(t * 23 + ph) + 0.1 * Math.sin(t * 37 + ph * 2);
      const s = fScale * fl;
      f.scale.set(s * 1.4, s, 1);
      f.visible = fuel > 0.02 && !(cutaway && f.position.z > 0.01);
    }
    flameMat.opacity = clamp01(fuel * 1.2);
    glow.intensity = fuel * (0.6 + 2.2 * sim.n2);

    // exhaust plume glow: soft additive sprites, scales with throttle
    const tjBoost = ty === 'turbojet' ? 1.25 : ty === 'turboprop' ? 0.45 : 1;
    const pI = 0.6 * fuel * smoothstep(0.2, 1, sim.n1) * tjBoost;
    plumeMat.opacity = Math.min(1, pI);
    for (let i = 0; i < plume.length; i++) {
      const sp = plume[i];
      sp.visible = pI > 0.01;
      const k = (0.5 + 0.9 * sim.n1) * (ty === 'turbojet' ? 1.3 + 0.5 * sim.ab : ty === 'turboprop' ? 0.6 : 1) * (0.55 + 0.45 * (1 - i / plume.length)) * (1 + 0.05 * Math.sin(t * 13 + i * 1.9));
      sp.scale.set(0.9 * k * (1 + i * 0.3), 0.45 * k, 1);
      sp.position.x = 3.25 + i * 0.3 * (0.6 + 0.7 * sim.n1);
    }

    // afterburner flame, core glow and shock diamonds
    const ab = sim.ab;
    abMat.opacity = 0.75 * ab;
    abCoreMat.opacity = 0.9 * ab;
    diamondMat.opacity = ab * (0.85 + 0.15 * Math.sin(t * 29));
    abLight.intensity = ab * 3.2;
    for (let i = 0; i < abSprites.length; i++) {
      const sp = abSprites[i];
      sp.visible = ab > 0.01;
      const fl = 1 + 0.08 * Math.sin(t * 31 + i * 2.1);
      sp.position.set(3.25 + i * 0.3, 0, 0);
      sp.scale.set((0.95 - 0.05 * i) * fl * 1.25, (0.62 - 0.05 * i) * fl, 1);
    }
    abCore.visible = ab > 0.01;
    abCore.position.set(3.45, 0, 0);
    abCore.scale.set(0.9 * (1 + 0.06 * Math.sin(t * 40)), 0.28, 1);
    for (let i = 0; i < diamonds.length; i++) {
      const sp = diamonds[i];
      sp.visible = ab > 0.05;
      sp.position.set(3.95 + i * 0.36, 0, 0);
      const w = 0.2 * (1 - 0.09 * i) * (1 + 0.1 * Math.sin(t * 17 + i));
      sp.scale.set(w * 1.5, w * 0.8, 1);
    }

    // particles
    const tc = sim.tc;
    const tb = sim.tb;
    const egt = sim.egt;
    for (const core of cores) {
      for (let i = 0; i < LUT_N; i++) {
        const x = core.xAt(i);
        const T = coreTemp(x, tc, tb, egt);
        tempColor(T, core.col, i * 3);
        const gw = 0.55 * smoothstep(2.9, 3.6, x);
        if (gw > 0) {
          core.col[i * 3] += (0.62 - core.col[i * 3]) * gw;
          core.col[i * 3 + 1] += (0.65 - core.col[i * 3 + 1]) * gw;
          core.col[i * 3 + 2] += (0.67 - core.col[i * 3 + 2]) * gw;
        }
      }
    }
    const n1 = sim.n1;
    lastSwirlN1 = damp(lastSwirlN1, n1, 6, dt);
    const flowSpeed = n1 > 0.002 ? (0.35 + 2.0 * n1) * (ty === 'turbojet' ? 1.2 + 0.25 * ab : 1) : 0;
    const frac = n1 > 0.01 ? clamp01(n1 * 5) : 0;
    const wantKind: Kind = ty === 'turbofan' ? 'bypass' : ty === 'turboprop' ? 'wash' : 'none';
    streamK = damp(streamK, curKind === wantKind ? 1 : 0, 8, dt);
    if (curKind !== wantKind && streamK < 0.03) {
      curKind = wantKind;
      applyKind(curKind);
    }
    const sk = curKind === 'none' ? 0 : streamK;
    coreF.step(dt, flowSpeed, lastSwirlN1, Math.floor(CORE_F * frac));
    coreB.step(dt, flowSpeed, lastSwirlN1, Math.floor(CORE_B * frac));
    bypass.step(dt, flowSpeed * (curKind === 'wash' ? 0.9 : 1), lastSwirlN1, Math.floor(1100 * frac * sk));
  }

  function setCutaway(on: boolean): void {
    cutaway = on;
    for (const l of cutLines) l.visible = on && l.userData.swap !== false;
    plane.constant = on ? 0 : 50;
  }

  function pick(clientX: number, clientY: number, camera: THREE.Camera, dom: HTMLElement): PartId | null {
    const rect = dom.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = ray.intersectObject(pickRoot, true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      let clip = false;
      let id: PartId | null = null;
      while (o) {
        if (!o.visible) {
          id = null;
          break;
        }
        if (o.userData.clip) clip = true;
        if (o.userData.partId && !id) id = o.userData.partId as PartId;
        o = o.parent;
      }
      if (!id) continue;
      if (clip && cutaway && h.point.z > 0) continue;
      return id;
    }
    return null;
  }

  function dispose(): void {
    coreF.dispose();
    coreB.dispose();
    bypass.dispose();
    for (const l of labels) l.label.dispose();
    stLabel.dispose();
    stRing.geometry.dispose();
    stMat.dispose();
    flameTex.dispose();
    plumeTex.dispose();
    diamondTex.dispose();
    abMat.dispose();
    abCoreMat.dispose();
    diamondMat.dispose();
    cutMat.dispose();
    flameMat.dispose();
    plumeMat.dispose();
    root.removeFromParent();
  }

  return {
    root,
    update,
    setCutaway,
    setHighlight(h, s, f) {
      hover = h;
      selected = s;
      focus = f;
    },
    onLabelClick(cb) {
      labelCb = cb;
    },
    pick,
    arrangeLabels,
    showStation,
    hideStation,
    dispose,
  };
}
