import * as THREE from 'three';
import type { Viewer } from '../../core/Viewer';
import { disposeObject3D } from '../../core/Viewer';
import { loadPart, setPartMaterial } from '../../core/parts';
import { addLabel, type Label } from '../../core/labels';
import { FlowSystem } from '../../core/flow';
import { castIron, steel, bronze } from '../../core/materials';
import { DEG, TAU, clamp, damp, smoothstep } from '../../core/math';

// ------------------------------------------------------------------ constants (m)
export const CRANK_R = 0.043;
/** Pin-to-pin length. The baked rod mesh is 0.145 m; it is stretched along its axis by ROD_L / ROD_MESH_L (3.4%, eyes stay visually round). */
export const ROD_L = 0.1488;
const ROD_MESH_L = 0.145;
export const PITCH = 0.091;
export const BORE_R = 0.043;
export const DECK_Y = 0.2;
/** Underside of the head's combustion chamber roof (valve seat plane). */
export const CEIL_Y = 0.2375;
const PISTON_CROWN = 0.035;
const VALVE_TILT = 25 * DEG;
const VALVE_DX = 0.02;
const VALVE_Z = 0.021;
const MAX_LIFT = 0.0075;
/** Tappet cap top along the valve axis (from the seat) and cam base-circle radius. */
const CAP_TOP = 0.106;
const CAM_BASE_R = 0.0135;
/** DOHC direct-acting bucket layout: each cam axis lies ON its valve axis, one base radius beyond the cap top. */
const CAM_AX = CAP_TOP + CAM_BASE_R;
const CAM_Y = CEIL_Y + CAM_AX * Math.cos(VALVE_TILT);
const CAM_Z = VALVE_Z + CAM_AX * Math.sin(VALVE_TILT);
const DRIVE_X = -0.105;
const R_CRANK_PULLEY = 0.03;
const R_CAM_PULLEY = 0.06;

/** Crank throw phase (rad) per cylinder (index 0..3 = cyl 1..4). */
export const PHASE = [0, Math.PI, Math.PI, 0] as const;
/** Cycle offset (deg): cyl1 0, cyl3 180, cyl4 360, cyl2 540 → firing order 1-3-4-2. */
export const FIRE_OFFSET = [0, 540, 180, 360] as const;
/** Valve window (deg of the cylinder's own cycle; 0 = firing TDC): max-lift centres. IVO 340 / IVC 600, EVO 120 / EVC 380. */
const IN_CENTER = 470;
const EX_CENTER = 250;
/** Crank-degree duration of the lobe (cam half-width 65 deg x 2 x 2). */
const VALVE_DURATION = 260;
/** Direction (deg from +Y toward +Z) of the lobe nose at max lift: straight down the valve axis toward the valve. */
const NOSE_AT_PEAK_IN = 180 - 25;
const NOSE_AT_PEAK_EX = 180 + 25;
/** Static lobe nose angle at crank 0 (cam angle = crank / 2, rotating +Y toward +Z), matches scripts/build-parts.mjs. */
const noseAt0 = (f: number, centre: number, peakDir: number): number => {
  const peak = (f + centre) % 720;
  return (((peakDir - peak / 2) % 360) + 360) % 360;
};
const CAM_PHI_IN = FIRE_OFFSET.map((f) => noseAt0(f, IN_CENTER, NOSE_AT_PEAK_IN));
const CAM_PHI_EX = FIRE_OFFSET.map((f) => noseAt0(f, EX_CENTER, NOSE_AT_PEAK_EX));

/** Stroke index of a cycle angle: 0 intake, 1 compression, 2 power, 3 exhaust. */
export function strokeOf(alpha: number): number {
  return alpha < 180 ? 2 : alpha < 360 ? 3 : alpha < 540 ? 0 : 1;
}

/** Flat-tappet lift of the convex lobe (base + nose circle + tangent flanks): support function, = MAX_LIFT at nose, 0 at +-65 cam deg. */
function valveLift(alpha: number, center: number): number {
  let d = (((alpha - center + 360) % 720) + 720) % 720 - 360;
  d = Math.abs(d);
  const half = VALVE_DURATION / 2;
  if (d >= half) return 0;
  const c0 = Math.cos((half / 2) * DEG);
  return (MAX_LIFT * (Math.cos((d / 2) * DEG) - c0)) / (1 - c0);
}

// Gas colour keyframes (alpha deg → r,g,b,opacity) for the cylinder charge.
const GAS_KEYS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [0, 1.0, 0.82, 0.42, 0.66],
  [14, 1.0, 0.62, 0.18, 0.6],
  [60, 1.0, 0.42, 0.08, 0.66],
  [130, 0.8, 0.2, 0.06, 0.5],
  [180, 0.55, 0.14, 0.07, 0.4],
  [200, 0.46, 0.36, 0.3, 0.36],
  [340, 0.42, 0.35, 0.3, 0.3],
  [365, 0.15, 0.8, 1.0, 0.3],
  [540, 0.15, 0.8, 1.0, 0.34],
  [630, 0.5, 0.88, 0.75, 0.46],
  [690, 1.0, 0.72, 0.26, 0.5],
  [720, 1.0, 0.82, 0.42, 0.66],
];
/** Diesel: intake/compression charge is clear pale air; hot colours only after auto-ignition (~TDC). */
const GAS_KEYS_D: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [0, 1.0, 0.82, 0.42, 0.66],
  [14, 1.0, 0.62, 0.18, 0.6],
  [60, 1.0, 0.42, 0.08, 0.66],
  [130, 0.8, 0.2, 0.06, 0.5],
  [180, 0.55, 0.14, 0.07, 0.4],
  [200, 0.46, 0.36, 0.3, 0.36],
  [340, 0.42, 0.35, 0.3, 0.3],
  [365, 0.82, 0.96, 1.0, 0.16],
  [540, 0.82, 0.96, 1.0, 0.2],
  [680, 0.86, 0.95, 0.96, 0.3],
  [712, 0.92, 0.9, 0.82, 0.36],
  [720, 1.0, 0.82, 0.42, 0.66],
];
const gas = { r: 0, g: 0, b: 0, a: 0 };
function gasAt(alpha: number, K: ReadonlyArray<readonly [number, number, number, number, number]> = GAS_KEYS): void {
  let i = 0;
  while (i < K.length - 2 && alpha > K[i + 1][0]) i++;
  const a = K[i];
  const b = K[i + 1];
  const t = clamp((alpha - a[0]) / (b[0] - a[0]), 0, 1);
  gas.r = a[1] + (b[1] - a[1]) * t;
  gas.g = a[2] + (b[2] - a[2]) * t;
  gas.b = a[3] + (b[3] - a[3]) * t;
  gas.a = a[4] + (b[4] - a[4]) * t;
}

// -------------------------------------------------------------- geometry helpers
class Helix extends THREE.Curve<THREE.Vector3> {
  constructor(private readonly radius: number, private readonly height: number, private readonly turns: number) {
    super();
  }
  getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const a = t * this.turns * TAU;
    return target.set(Math.cos(a) * this.radius, t * this.height, Math.sin(a) * this.radius);
  }
}

/** Shape (x, y) extruded along +z → world (x:shape x, y:extrusion, z:-shape y). */
function extrudeToY(shape: THREE.Shape, depth: number, y0: number): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 24 });
  g.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)));
  g.translate(0, y0, 0);
  return g;
}

function boreShape(x0: number, x1: number, zHalf: number): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(x0, -zHalf);
  s.lineTo(x1, -zHalf);
  s.lineTo(x1, zHalf);
  s.lineTo(x0, zHalf);
  s.closePath();
  for (let c = 0; c < 4; c++) {
    const p = new THREE.Path();
    p.absarc(c * PITCH, 0, BORE_R, 0, TAU, true);
    s.holes.push(p);
  }
  return s;
}

function cylX(r: number, len: number, x: number, y = 0, z = 0, seg = 24): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, len, seg);
  g.rotateZ(Math.PI / 2);
  g.translate(x, y, z);
  return g;
}

/** Convex hull (CCW) of circles sampled in the (y,z) plane. Returns flat [u,v,...]. */
function hullOfCircles(circles: ReadonlyArray<readonly [number, number, number]>, grow: number): number[] {
  const pts: Array<[number, number]> = [];
  for (const [cu, cv, r] of circles) {
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * TAU;
      pts.push([cu + Math.cos(a) * (r + grow), cv + Math.sin(a) * (r + grow)]);
    }
  }
  pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Array<[number, number]> = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Array<[number, number]> = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  const out: number[] = [];
  for (const p of hull) out.push(p[0], p[1]);
  return out;
}

// ------------------------------------------------------------------ public types
export interface LabelSpec {
  id: string;
  label: Label;
  core: boolean;
  dx: number;
  dy: number;
  /** Smoothed vertical nudge (px) from overlap avoidance. */
  nudge: number;
  line: HTMLElement | null;
  tag: HTMLElement | null;
  w: number;
}

export interface EngineScene {
  readonly group: THREE.Group;
  /** Cycle angle (deg, 0..720) of each cylinder; refreshed by `update`. */
  readonly alpha: Float32Array;
  /** Stroke index (0 intake, 1 compression, 2 power, 3 exhaust) of each cylinder. */
  readonly stroke: Int8Array;
  /** Piston displacement 0 (TDC) .. 1 (BDC) of each cylinder. */
  readonly disp: Float32Array;
  update(thetaDeg: number, dt: number): void;
  pickPart(clientX: number, clientY: number): string | null;
  setHighlight(hover: string | null, selected: string | null): void;
  setCutaway(on: boolean): void;
  setXray(on: boolean): void;
  setExploded(on: boolean): void;
  /** Diesel mode: injectors + fuel spray + compression ignition instead of plugs + spark. */
  setDiesel(on: boolean): void;
  /** 0..1 current explode amount (smoothed). */
  readonly explode: number;
  setLabelsActive(id: string | null): void;
  setLabelMode(mode: 'core' | 'all' | 'off'): void;
  /** Briefly highlight cylinder 1 (bore ring glow). */
  pulseCyl1(): void;
  onLabelClick(fn: (id: string) => void): void;
  dispose(): void;
}

// ------------------------------------------------------------------ builder
export async function buildEngine(viewer: Viewer): Promise<EngineScene> {
  const root = new THREE.Group();
  root.name = 'inline4';
  viewer.scene.add(root);
  viewer.renderer.localClippingEnabled = true;

  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  const clipArr = [clipPlane];
  let cutaway = false;
  let xray = false;

  // ---------- materials (registered per part id for highlighting)
  const partMats = new Map<string, THREE.MeshStandardMaterial[]>();
  const hlCur = new Map<string, number>();
  const reg = (id: string, m: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial => {
    m.emissive = new THREE.Color(0xff7a1a);
    m.emissiveIntensity = 0;
    const l = partMats.get(id) ?? [];
    l.push(m);
    partMats.set(id, l);
    hlCur.set(id, 0);
    return m;
  };
  const tag = (o: THREE.Object3D, id: string): void =>
    o.traverse((c) => {
      if ((c as THREE.Mesh).isMesh) c.userData.partId = id;
    });
  const skin = (o: THREE.Object3D, id: string, m: THREE.Material): THREE.Object3D => {
    setPartMaterial(o, m);
    tag(o, id);
    return o;
  };
  const mesh = (geo: THREE.BufferGeometry, id: string, m: THREE.Material): THREE.Mesh => {
    const me = new THREE.Mesh(geo, m);
    tag(me, id);
    return me;
  };

  const mBlock = reg('block', castIron({ side: THREE.DoubleSide }));
  const mHead = reg('head', castIron({ color: 0x74808a, roughness: 0.5, side: THREE.DoubleSide }));
  const mPiston = reg('piston', steel({ color: 0xa4adb4, metalness: 0.8, roughness: 0.5, envMapIntensity: 0.75 }));
  const mRod = reg('conrod', steel({ color: 0xaab4bb }));
  const mCrank = reg('crankshaft', steel({ color: 0x7d878e, roughness: 0.45, envMapIntensity: 0.75 }));
  const mCamIn = reg('camIn', steel({ color: 0x7f8b94, roughness: 0.4 }));
  const mCamEx = reg('camEx', steel({ color: 0x7f8b94, roughness: 0.4 }));
  const mValveIn = reg('valveIn', steel({ color: 0xc5ced4, roughness: 0.25 }));
  const mValveEx = reg('valveEx', steel({ color: 0x9a8f86, roughness: 0.35 }));
  const mSpring = reg('spring', steel({ color: 0xb5bcc1, roughness: 0.3, envMapIntensity: 0.75 }));
  const mCeramic = reg('plug', new THREE.MeshStandardMaterial({ color: 0xece6d6, metalness: 0, roughness: 0.4 }));
  const mPlugMetal = reg('plug', steel({ roughness: 0.35 }));
  const mManIn = reg('manIn', bronze({ color: 0x8fb7c8, metalness: 0.7, roughness: 0.4 }));
  const mManEx = reg('manEx', new THREE.MeshStandardMaterial({ color: 0x5a4a42, metalness: 0.7, roughness: 0.55 }));
  const mBelt = reg('belt', new THREE.MeshStandardMaterial({ color: 0x1f2428, metalness: 0.1, roughness: 0.85 }));
  const mTooth = reg('belt', new THREE.MeshStandardMaterial({ color: 0x4a545b, metalness: 0.1, roughness: 0.8 }));
  const mPulley = reg('pulley', steel({ color: 0xa9b3ba, roughness: 0.4 }));
  const mPulleyDark = reg('pulley', new THREE.MeshStandardMaterial({ color: 0x242b30, metalness: 0.4, roughness: 0.6 }));
  const mFly = reg('flywheel', steel({ color: 0x8a949b, roughness: 0.45 }));
  const mFlyDark = reg('flywheel', new THREE.MeshStandardMaterial({ color: 0x2b3238, metalness: 0.6, roughness: 0.5 }));

  const gasMats: THREE.MeshBasicMaterial[] = [];

  // ---------- explode groups
  interface Ex {
    g: THREE.Group;
    off: THREE.Vector3;
  }
  const exs: Ex[] = [];
  const mkEx = (name: string, ox = 0, oy = 0, oz = 0): THREE.Group => {
    const g = new THREE.Group();
    g.name = name;
    root.add(g);
    exs.push({ g, off: new THREE.Vector3(ox, oy, oz) });
    return g;
  };
  const gBlock = mkEx('block');
  const gHead = mkEx('head', 0, 0.22, 0);
  const gCrank = mkEx('crank', 0, -0.3, 0);
  const gFly = mkEx('flywheel', 0.17, -0.02, 0);
  const gPiston = mkEx('pistons', 0, 0.12, 0);
  const gRod = mkEx('rods', 0, -0.1, 0);
  const gValve = mkEx('valves', 0, 0.36, 0);
  const gSpring = mkEx('springs', 0, 0.3, 0);
  const gCamIn = mkEx('camIn', 0, 0.58, -0.09);
  const gCamEx = mkEx('camEx', 0, 0.58, 0.09);
  const gPlug = mkEx('plugs', 0, 0.5, 0);
  const gManIn = mkEx('manIn', 0, 0.24, -0.14);
  const gManEx = mkEx('manEx', 0, 0.1, 0.14);
  const gDrive = mkEx('drive', -0.22, 0, 0);

  // ---------- load GLB parts (all with procedural fallbacks)
  const fbPiston = (): THREE.BufferGeometry => {
    const g = new THREE.CylinderGeometry(BORE_R - 0.0005, BORE_R - 0.0005, 0.06, 28);
    g.translate(0, 0.005, 0);
    return g;
  };
  const fbRod = (): THREE.Object3D => {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(cylX(0.03, 0.022, 0)), new THREE.Mesh(cylX(0.016, 0.022, 0, ROD_MESH_L)));
    const shank = new THREE.Mesh(new THREE.BoxGeometry(0.022, ROD_MESH_L - 0.03, 0.016));
    shank.position.y = ROD_MESH_L / 2;
    g.add(shank);
    return g;
  };
  const fbCrank = (): THREE.Object3D => {
    const g = new THREE.Group();
    for (let i = 0; i < 5; i++) g.add(new THREE.Mesh(cylX(0.025, 0.04, -0.0455 + PITCH * i)));
    for (let c = 0; c < 4; c++) {
      const ph = PHASE[c];
      const y = CRANK_R * Math.cos(ph);
      const z = CRANK_R * Math.sin(ph);
      g.add(new THREE.Mesh(cylX(0.024, 0.04, c * PITCH, y, z)));
      for (const sx of [-0.026, 0.026]) {
        // crank web: short arm out to the pin + counterweight on the OPPOSITE side (180 deg from the pin)
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.012, CRANK_R + 0.03, 0.05));
        arm.position.set(sx, (CRANK_R + 0.03) / 2 - 0.03, 0);
        const cw = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.045, 0.07));
        cw.position.set(sx, -0.052, 0);
        const web = new THREE.Group();
        web.add(arm, cw);
        web.position.x = c * PITCH;
        web.rotation.x = ph;
        g.add(web);
      }
    }
    return g;
  };
  const fbBlock = (): THREE.BufferGeometry => extrudeToY(boreShape(-0.0575, 0.3305, 0.075), DECK_Y + 0.09, -0.09);
  const fbCam = (phis: readonly number[]) => (): THREE.Object3D => {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(cylX(0.011, 0.39, 0.13)));
    for (let c = 0; c < 4; c++)
      for (const dx of [-VALVE_DX, VALVE_DX]) {
        const a = phis[c] * DEG;
        g.add(new THREE.Mesh(cylX(0.0165, 0.012, c * PITCH + dx, Math.cos(a) * 0.0045, Math.sin(a) * 0.0045)));
      }
    return g;
  };
  const fbValve = (): THREE.Object3D => {
    const g = new THREE.Group();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.1, 8));
    stem.position.y = 0.05;
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.002, 20));
    head.position.y = 0.001;
    g.add(stem, head);
    return g;
  };

  const [block, crank, camInM, camExM, ...rest] = await Promise.all([
    loadPart('cylinder_block', fbBlock),
    loadPart('crankshaft', fbCrank),
    loadPart('camshaft_intake', fbCam(CAM_PHI_IN)),
    loadPart('camshaft_exhaust', fbCam(CAM_PHI_EX)),
    ...Array.from({ length: 4 }, () => loadPart('piston', fbPiston)),
    ...Array.from({ length: 4 }, () => loadPart('conrod', fbRod)),
    ...Array.from({ length: 16 }, () => loadPart('valve', fbValve)),
  ]);
  const pistonObjs = rest.slice(0, 4);
  const rodObjs = rest.slice(4, 8);
  const valveObjs = rest.slice(8, 24);

  // ---------- block & head
  gBlock.add(skin(block, 'block', mBlock));

  const collar = mesh(extrudeToY(boreShape(-0.0575, 0.3305, 0.075), CEIL_Y - DECK_Y, DECK_Y), 'head', mHead);
  const headTop = mesh(new THREE.BoxGeometry(0.388, 0.0425, 0.15), 'head', mHead);
  headTop.position.set((0.3305 - 0.0575) / 2, CEIL_Y + 0.0425 / 2, 0);
  gHead.add(collar, headTop);
  // cam bearing towers (visual only, part of the head)
  for (const z of [-CAM_Z, CAM_Z])
    for (let i = 0; i < 5; i++) {
      const y0 = CEIL_Y + 0.0425;
      const y1 = CAM_Y + 0.0155 + 0.006;
      const t = mesh(new THREE.BoxGeometry(0.012, y1 - y0, 0.034), 'head', mHead);
      t.position.set(-0.0455 + PITCH * i, (y0 + y1) / 2, z);
      gHead.add(t);
    }

  // ---------- crank, flywheel, rods, pistons
  gCrank.add(skin(crank, 'crankshaft', mCrank));
  const crankHolder = crank; // rotates about X

  const fly = new THREE.Group();
  fly.position.x = 0.358;
  fly.add(mesh(cylX(0.12, 0.022, 0, 0, 0, 48), 'flywheel', mFly));
  fly.add(mesh(cylX(0.132, 0.02, 0, 0, 0, 56), 'flywheel', mFlyDark)); // ring gear
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const b = mesh(cylX(0.012, 0.026, 0, Math.cos(a) * 0.07, Math.sin(a) * 0.07, 12), 'flywheel', mFlyDark);
    fly.add(b);
  }
  fly.add(mesh(cylX(0.028, 0.03, 0, 0, 0, 20), 'flywheel', mFlyDark));
  gFly.add(fly);

  for (let c = 0; c < 4; c++) {
    gPiston.add(skin(pistonObjs[c], 'piston', mPiston));
    rodObjs[c].scale.y = ROD_L / ROD_MESH_L;
    gRod.add(skin(rodObjs[c], 'conrod', mRod));
  }

  // ---------- camshafts (+ rotating group at cam axis)
  const camIn = new THREE.Group();
  camIn.position.set(0, CAM_Y, -CAM_Z);
  camIn.add(skin(camInM, 'camIn', mCamIn));
  gCamIn.add(camIn);
  const camEx = new THREE.Group();
  camEx.position.set(0, CAM_Y, CAM_Z);
  camEx.add(skin(camExM, 'camEx', mCamEx));
  gCamEx.add(camEx);

  // ---------- valves, springs, tappet caps
  interface ValveRig {
    vm: THREE.Group;
    spring: THREE.Mesh;
    cyl: number;
    exhaust: boolean;
  }
  const valves: ValveRig[] = [];
  const springGeo = new THREE.TubeGeometry(new Helix(0.0085, 0.043, 7), 120, 0.0012, 5, false);
  const capGeo = new THREE.CylinderGeometry(0.013, 0.013, 0.006, 20);
  const retGeo = new THREE.CylinderGeometry(0.0105, 0.0105, 0.003, 14);
  let vi = 0;
  for (let c = 0; c < 4; c++)
    for (const exhaust of [false, true])
      for (const sx of [-1, 1]) {
        const vObj = valveObjs[vi++];
        const x = c * PITCH + sx * VALVE_DX;
        const z = (exhaust ? 1 : -1) * VALVE_Z;
        const rotX = (exhaust ? 1 : -1) * VALVE_TILT;
        const pivot = new THREE.Group();
        pivot.position.set(x, CEIL_Y, z);
        pivot.rotation.x = rotX;
        const vm = new THREE.Group();
        const vid = exhaust ? 'valveEx' : 'valveIn';
        vm.add(skin(vObj, vid, exhaust ? mValveEx : mValveIn));
        const cap = mesh(capGeo, vid, exhaust ? mValveEx : mValveIn);
        cap.position.y = 0.103;
        const ret = mesh(retGeo, 'spring', mSpring);
        ret.position.y = 0.0915;
        vm.add(cap, ret);
        pivot.add(vm);
        gValve.add(pivot);

        const sp = new THREE.Group();
        sp.position.copy(pivot.position);
        sp.rotation.x = rotX;
        const spring = mesh(springGeo, 'spring', mSpring);
        spring.position.y = 0.047;
        sp.add(spring);
        gSpring.add(sp);
        valves.push({ vm, spring, cyl: c, exhaust });
      }

  // ---------- spark plugs
  const plugGeos = {
    ceramic: new THREE.CylinderGeometry(0.0072, 0.0085, 0.07, 14),
    hex: new THREE.CylinderGeometry(0.0105, 0.0105, 0.012, 6),
    thread: new THREE.CylinderGeometry(0.0055, 0.0055, 0.05, 12),
    term: new THREE.CylinderGeometry(0.0035, 0.0035, 0.016, 8),
    elec: new THREE.BoxGeometry(0.0012, 0.006, 0.0012),
  };
  const flashGeo = new THREE.SphereGeometry(1, 12, 8);
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xfff1b0, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const flashes: THREE.Mesh[] = [];
  const glowTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const g = cv.getContext('2d');
    if (g) {
      const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.25, 'rgba(255,230,160,0.8)');
      gr.addColorStop(1, 'rgba(255,140,40,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 64, 64);
    }
    return new THREE.CanvasTexture(cv);
  })();
  const glowMat = new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const glows: THREE.Sprite[] = [];
  const bolts: THREE.Line[] = [];
  const blooms: THREE.Sprite[] = [];
  const bloomMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xff7a22, transparent: true, opacity: 0.62, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const boltMat = new THREE.LineBasicMaterial({ color: 0xcfe6ff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthTest: false, toneMapped: false });
  const BOLT_N = 7;
  // ---------- diesel injectors (swap-in for the plugs) + ignition spots
  const injGeos = {
    body: new THREE.CylinderGeometry(0.0078, 0.0078, 0.075, 18),
    holder: new THREE.CylinderGeometry(0.0052, 0.0062, 0.04, 14),
    cap: new THREE.CylinderGeometry(0.0046, 0.0046, 0.03, 12),
    fit: new THREE.BoxGeometry(0.016, 0.006, 0.006),
    tip: new THREE.ConeGeometry(0.0032, 0.008, 12),
  };
  injGeos.tip.rotateX(Math.PI);
  const mInjBody = reg('plug', steel({ color: 0x56636d, roughness: 0.35 }));
  const mInjTip = reg('plug', new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 0.8, roughness: 0.3 }));
  const plugGroups: THREE.Group[] = [];
  const injGroups: THREE.Group[] = [];
  const SPOTS = 7;
  const spotSeed = new Float32Array(4 * SPOTS * 4);
  for (let i = 0; i < spotSeed.length; i++) spotSeed[i] = Math.random();
  const spots: THREE.Sprite[] = [];
  const spotMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xffd27a, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, toneMapped: false });
  for (let c = 0; c < 4; c++) {
    const ig = new THREE.Group();
    ig.position.set(c * PITCH, CEIL_Y, 0);
    const tip = mesh(injGeos.tip, 'plug', mInjTip);
    tip.position.y = -0.002;
    const hold = mesh(injGeos.holder, 'plug', mInjBody);
    hold.position.y = 0.022;
    const bod = mesh(injGeos.body, 'plug', mInjBody);
    bod.position.y = 0.0795;
    const cp = mesh(injGeos.cap, 'plug', mInjTip);
    cp.position.y = 0.13;
    const ft = mesh(injGeos.fit, 'plug', mInjTip);
    ft.position.set(0.008, 0.108, 0);
    ig.add(tip, hold, bod, cp, ft);
    ig.visible = false;
    gPlug.add(ig);
    injGroups.push(ig);
    for (let k = 0; k < SPOTS; k++) {
      const sp = new THREE.Sprite(spotMat);
      sp.visible = false;
      sp.renderOrder = 5;
      sp.userData.noPick = true;
      root.add(sp);
      spots.push(sp);
    }
  }
  for (let c = 0; c < 4; c++) {
    const pg = new THREE.Group();
    pg.position.set(c * PITCH, CEIL_Y, 0);
    const th = mesh(plugGeos.thread, 'plug', mPlugMetal);
    th.position.y = 0.025 - 0.003;
    const hex = mesh(plugGeos.hex, 'plug', mPlugMetal);
    hex.position.y = 0.05;
    const cer = mesh(plugGeos.ceramic, 'plug', mCeramic);
    cer.position.y = 0.092;
    const term = mesh(plugGeos.term, 'plug', mPlugMetal);
    term.position.y = 0.135;
    const el = mesh(plugGeos.elec, 'plug', mPlugMetal);
    el.position.set(0.0035, -0.004, 0);
    pg.add(th, hex, cer, term, el);
    gPlug.add(pg);
    plugGroups.push(pg);
    const fl = new THREE.Mesh(flashGeo, flashMat);
    fl.position.set(c * PITCH, CEIL_Y - 0.006, 0);
    fl.visible = false;
    fl.userData.noPick = true;
    root.add(fl);
    flashes.push(fl);
    const sp = new THREE.Sprite(glowMat);
    sp.position.set(c * PITCH, CEIL_Y - 0.008, 0);
    sp.visible = false;
    sp.renderOrder = 5;
    sp.userData.noPick = true;
    root.add(sp);
    glows.push(sp);
    const bm = new THREE.Sprite(bloomMat);
    bm.visible = false;
    bm.renderOrder = 3;
    bm.userData.noPick = true;
    bm.position.set(c * PITCH, CEIL_Y - 0.02, 0.03);
    root.add(bm);
    blooms.push(bm);
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(BOLT_N * 3), 3));
    const bl = new THREE.Line(bg, boltMat);
    bl.frustumCulled = false;
    bl.visible = false;
    bl.renderOrder = 6;
    bl.userData.noPick = true;
    root.add(bl);
    bolts.push(bl);
  }

  // ---------- manifolds
  const tubeAt = (pts: THREE.Vector3[], r: number, id: string, m: THREE.Material): THREE.Mesh =>
    mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, r, 14, false), id, m);
  const plenum = mesh(cylX(0.032, 0.34, 0.1365, 0.32, -0.2, 28), 'manIn', mManIn);
  gManIn.add(plenum);
  gManIn.add(mesh(cylX(0.022, 0.07, -0.08 - 0.005, 0.32, -0.2, 20), 'manIn', mManIn));
  gManIn.add(mesh(cylX(0.026, 0.012, -0.117, 0.32, -0.2, 20), 'manIn', mManIn));
  for (let c = 0; c < 4; c++) {
    const x = c * PITCH;
    gManIn.add(
      tubeAt([new THREE.Vector3(x, 0.262, -0.07), new THREE.Vector3(x, 0.275, -0.115), new THREE.Vector3(x, 0.298, -0.16), new THREE.Vector3(x, 0.315, -0.196)], 0.0135, 'manIn', mManIn),
    );
    const flange = mesh(new THREE.BoxGeometry(0.05, 0.036, 0.008), 'manIn', mManIn);
    flange.position.set(x, 0.262, -0.077);
    gManIn.add(flange);
  }
  gManEx.add(mesh(cylX(0.022, 0.37, 0.175, 0.226, 0.13, 22), 'manEx', mManEx));
  gManEx.add(mesh(cylX(0.019, 0.2, 0.46, 0.226, 0.13, 20), 'manEx', mManEx));
  for (let c = 0; c < 4; c++) {
    const x = c * PITCH;
    gManEx.add(
      tubeAt([new THREE.Vector3(x, 0.262, 0.07), new THREE.Vector3(x, 0.25, 0.1), new THREE.Vector3(x, 0.232, 0.122), new THREE.Vector3(x, 0.226, 0.13)], 0.0125, 'manEx', mManEx),
    );
    const flange = mesh(new THREE.BoxGeometry(0.05, 0.036, 0.008), 'manEx', mManEx);
    flange.position.set(x, 0.262, 0.077);
    gManEx.add(flange);
  }

  // ---------- timing drive: pulleys + belt
  const cams: ReadonlyArray<readonly [number, number, number]> = [
    [0, 0, R_CRANK_PULLEY],
    [CAM_Y, -CAM_Z, R_CAM_PULLEY],
    [CAM_Y, CAM_Z, R_CAM_PULLEY],
  ];
  const mkPulley = (r: number, y: number, z: number, spokes: number): THREE.Group => {
    const g = new THREE.Group();
    g.position.set(DRIVE_X, y, z);
    g.add(mesh(cylX(r, 0.012, 0, 0, 0, 40), 'pulley', mPulley));
    g.add(mesh(cylX(r + 0.004, 0.0025, 0.0072, 0, 0, 40), 'pulley', mPulley));
    g.add(mesh(cylX(r + 0.004, 0.0025, -0.0072, 0, 0, 40), 'pulley', mPulley));
    g.add(mesh(cylX(0.016, 0.05, 0.02, 0, 0, 16), 'pulley', mPulley)); // hub towards the shaft
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * TAU;
      g.add(mesh(cylX(r * 0.2, 0.014, 0, Math.cos(a) * r * 0.6, Math.sin(a) * r * 0.6, 14), 'pulley', mPulleyDark));
    }
    return g;
  };
  const pulleyCrank = mkPulley(R_CRANK_PULLEY, 0, 0, 3);
  pulleyCrank.add(mesh(cylX(0.012, 0.03, 0.016, 0, 0, 16), 'pulley', mPulley));
  const pulleyIn = mkPulley(R_CAM_PULLEY, CAM_Y, -CAM_Z, 6);
  const pulleyEx = mkPulley(R_CAM_PULLEY, CAM_Y, CAM_Z, 6);
  gDrive.add(pulleyCrank, pulleyIn, pulleyEx);

  const beltOuter = hullOfCircles(cams, 0.0065);
  const beltInner = hullOfCircles(cams, 0.0015);
  const bs = new THREE.Shape();
  for (let i = 0; i < beltOuter.length; i += 2) (i === 0 ? bs.moveTo : bs.lineTo).call(bs, beltOuter[i], beltOuter[i + 1]);
  bs.closePath();
  const hole = new THREE.Path();
  for (let i = 0; i < beltInner.length; i += 2) (i === 0 ? hole.moveTo : hole.lineTo).call(hole, beltInner[i], beltInner[i + 1]);
  hole.closePath();
  bs.holes.push(hole);
  const beltGeo = new THREE.ExtrudeGeometry(bs, { depth: 0.014, bevelEnabled: false });
  beltGeo.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)));
  beltGeo.translate(DRIVE_X - 0.007, 0, 0);
  const beltMesh = mesh(beltGeo, 'belt', mBelt);
  gDrive.add(beltMesh);

  // belt teeth: instanced ticks sliding along the hull centre line
  const path = hullOfCircles(cams, 0.0035);
  const pn = path.length / 2;
  const cum = new Float32Array(pn + 1);
  for (let i = 0; i < pn; i++) {
    const j = (i + 1) % pn;
    cum[i + 1] = cum[i] + Math.hypot(path[j * 2] - path[i * 2], path[j * 2 + 1] - path[i * 2 + 1]);
  }
  const perim = cum[pn];
  const TEETH = Math.round(perim / 0.0128);
  const toothGeo = new THREE.BoxGeometry(0.0152, 0.004, 0.0066);
  const teeth = new THREE.InstancedMesh(toothGeo, mTooth, TEETH);
  teeth.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  teeth.frustumCulled = false;
  teeth.userData.partId = 'belt';
  teeth.raycast = () => undefined;
  gDrive.add(teeth);
  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3(1, 1, 1);
  const tmpM = new THREE.Matrix4();
  const AX = new THREE.Vector3(1, 0, 0);
  const updateTeeth = (phase: number): void => {
    const pitch = perim / TEETH;
    let seg = 0;
    const off = ((phase % perim) + perim) % perim;
    for (let k = 0; k < TEETH; k++) {
      let s = k * pitch + off;
      if (s >= perim) s -= perim;
      while (seg < pn - 1 && cum[seg + 1] <= s) seg++;
      while (seg > 0 && cum[seg] > s) seg--;
      const j = (seg + 1) % pn;
      const f = (s - cum[seg]) / (cum[seg + 1] - cum[seg] || 1);
      const u = path[seg * 2] + (path[j * 2] - path[seg * 2]) * f;
      const v = path[seg * 2 + 1] + (path[j * 2 + 1] - path[seg * 2 + 1]) * f;
      const tu = path[j * 2] - path[seg * 2];
      const tv = path[j * 2 + 1] - path[seg * 2 + 1];
      tmpQuat.setFromAxisAngle(AX, Math.atan2(tv, tu));
      tmpPos.set(DRIVE_X, u, v);
      tmpM.compose(tmpPos, tmpQuat, tmpScale);
      teeth.setMatrixAt(k, tmpM);
    }
    teeth.instanceMatrix.needsUpdate = true;
  };

  // ---------- cylinder charge (gas) meshes + lights + particles
  const gasGroup = new THREE.Group();
  root.add(gasGroup);
  const gasGeo = new THREE.CylinderGeometry(BORE_R - 0.0015, BORE_R - 0.0015, 1, 28, 1, false);
  gasGeo.translate(0, 0.5, 0);
  const gasMeshes: THREE.Mesh[] = [];
  const lights: THREE.PointLight[] = [];
  for (let c = 0; c < 4; c++) {
    const gm = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    gasMats.push(gm);
    const m = new THREE.Mesh(gasGeo, gm);
    m.position.x = c * PITCH;
    m.renderOrder = 2;
    gasGroup.add(m);
    gasMeshes.push(m);
    const l = new THREE.PointLight(0xff7a2a, 0, 0.4, 2);
    l.position.set(c * PITCH, CEIL_Y - 0.012, 0);
    gasGroup.add(l);
    lights.push(l);
  }

  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffa033, transparent: true, opacity: 0, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const ringGeo = new THREE.TorusGeometry(BORE_R + 0.002, 0.0013, 8, 64);
  ringGeo.rotateX(Math.PI / 2);
  const ringTop = new THREE.Mesh(ringGeo, ringMat);
  ringTop.position.set(0, DECK_Y + 0.004, 0);
  const ringBot = new THREE.Mesh(ringGeo, ringMat);
  ringBot.position.set(0, DECK_Y - 0.075, 0);
  for (const r of [ringTop, ringBot]) {
    r.renderOrder = 4;
    r.userData.noPick = true;
    r.visible = false;
    gasGroup.add(r);
  }
  let focusT = 0;

  const IN_PER = 36;
  const EX_PER = 36;
  const inFlow = new FlowSystem({ count: 4 * IN_PER, size: 0.0028, blending: 'additive', opacity: 0.9, detail: 6 });
  const exFlow = new FlowSystem({ count: 4 * EX_PER, size: 0.0036, blending: 'normal', opacity: 0.8, detail: 6 });
  const SPRAY_N = 90;
  const sprayFlow = new FlowSystem({ count: 4 * SPRAY_N, size: 0.0016, blending: 'normal', opacity: 1, detail: 5 });
  sprayFlow.mesh.visible = false;
  (sprayFlow.mesh.material as THREE.MeshBasicMaterial).depthTest = false; // keep the (tiny) spray readable through valves
  sprayFlow.mesh.renderOrder = 5;
  root.add(inFlow.mesh, exFlow.mesh, sprayFlow.mesh);
  const seed = (n: number) => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = Math.random();
    return a;
  };
  const sSpray = { t: seed(4 * SPRAY_N), az: seed(4 * SPRAY_N), rr: seed(4 * SPRAY_N), sp: seed(4 * SPRAY_N) };
  const sIn = { rr: seed(4 * IN_PER), ph: seed(4 * IN_PER), fh: seed(4 * IN_PER), vs: seed(4 * IN_PER), jx: seed(4 * IN_PER), jz: seed(4 * IN_PER), b: new Float32Array(4 * IN_PER) };
  const sEx = { rr: seed(4 * EX_PER), ph: seed(4 * EX_PER), fh: seed(4 * EX_PER), vs: seed(4 * EX_PER), jx: seed(4 * EX_PER), jz: seed(4 * EX_PER), b: new Float32Array(4 * EX_PER) };
  for (let i = 0; i < 4 * IN_PER; i++) sIn.b[i] = 345 + 125 * (((i % IN_PER) + Math.random() * 0.9) / IN_PER);
  for (let i = 0; i < 4 * EX_PER; i++) sEx.b[i] = 172 + 130 * (((i % EX_PER) + Math.random() * 0.9) / EX_PER);
  const FLOW_DEG = 90;
  const wp = new Float32Array(8 * 3);
  let px = 0;
  let py = 0;
  let pz = 0;
  const pathAt = (n: number, u: number): void => {
    const s = clamp(u, 0, 1) * (n - 1);
    const i = Math.min(Math.floor(s), n - 2);
    const f = s - i;
    const a = i * 3;
    const b = a + 3;
    px = wp[a] + (wp[b] - wp[a]) * f;
    py = wp[a + 1] + (wp[b + 1] - wp[a + 1]) * f;
    pz = wp[a + 2] + (wp[b + 2] - wp[a + 2]) * f;
  };
  const setWp = (i: number, x: number, y: number, z: number): void => {
    wp[i * 3] = x;
    wp[i * 3 + 1] = y;
    wp[i * 3 + 2] = z;
  };

  // ---------- state
  const alpha = new Float32Array(4);
  const stroke = new Int8Array(4);
  const disp = new Float32Array(4);
  const crownTop = new Float32Array(4);
  let explode = 0;
  let explodeTarget = 0;
  let lastTheta = -1;
  let beltPhase = 0;
  let diesel = false;

  const updateSpray = (): void => {
    for (let i = 0; i < 4 * SPRAY_N; i++) {
      const c = (i / SPRAY_N) | 0;
      const a = alpha[c];
      const as = a > 600 ? a - 720 : a;
      const born = -13 + sSpray.t[i] * 19;
      const u = (as - born) / 11;
      if (u <= 0 || u >= 1 || a > 180 && a < 600) {
        sprayFlow.hide(i);
        continue;
      }
      const hgt = Math.max(0.001, CEIL_Y - crownTop[c] - 0.007);
      const reach = Math.min(0.03, hgt * 0.97);
      const raw = u * 0.034 * (0.75 + 0.5 * sSpray.sp[i]);
      const cone = 0.2 + 0.35 * sSpray.rr[i]; // radial spread per unit of travel (cone ~ 25 deg half angle)
      const dist = Math.min(reach, raw);
      // spray that hits the piston crown spreads sideways along it
      const rad = Math.min(BORE_R - 0.003, dist * cone * (0.5 + 0.5 * u) + (raw - dist) * 0.8);
      const ang = sSpray.az[i] * TAU;
      const b = (1 - u * 0.7) * Math.min(1, u * 6);
      sprayFlow.setParticleXYZ(i, c * PITCH + rad * Math.cos(ang), CEIL_Y - 0.007 - dist, rad * Math.sin(ang), 1.0, 0.42 + 0.2 * (1 - b), 0.05, 1);
    }
    sprayFlow.commit();
  };

  const updateFlows = (): void => {
    const hide = explode > 0.04;
    inFlow.mesh.visible = !hide;
    exFlow.mesh.visible = !hide;
    sprayFlow.mesh.visible = !hide && diesel;
    if (!hide && diesel) updateSpray();
    if (hide) return;
    for (let i = 0; i < 4 * IN_PER; i++) {
      const c = (i / IN_PER) | 0;
      const a = alpha[c];
      const u = (a - sIn.b[i]) / FLOW_DEG;
      if (u <= 0 || a >= 714) {
        inFlow.hide(i);
        continue;
      }
      const xc = c * PITCH;
      const xv = xc + (sIn.vs[i] < 0.5 ? -VALVE_DX : VALVE_DX);
      const ct = crownTop[c];
      const rr = 0.035 * Math.sqrt(sIn.rr[i]);
      const ang = sIn.ph[i] * TAU;
      const wob = u >= 1 ? 0.0018 * Math.sin(a * 0.12 + sIn.ph[i] * 40) : 0;
      setWp(0, xc + (sIn.jx[i] - 0.5) * 0.05, 0.315, -0.2 + (sIn.jz[i] - 0.5) * 0.016);
      setWp(1, xc + (xv - xc) * 0.3, 0.3, -0.155);
      setWp(2, xv, 0.262, -0.075);
      setWp(3, xv, CEIL_Y + 0.002, -VALVE_Z);
      setWp(4, xc + rr * Math.cos(ang) + wob, ct + sIn.fh[i] * (CEIL_Y - ct) * 0.9 + 0.002 + wob, rr * Math.sin(ang) + wob);
      pathAt(5, u);
      const sc = Math.min(1, u * 8) * (a > 700 ? (714 - a) / 14 : 1);
      inFlow.setParticleXYZ(i, px, py, pz, 0.3, 0.8, 1.0, sc);
    }
    for (let i = 0; i < 4 * EX_PER; i++) {
      const c = (i / EX_PER) | 0;
      const a = alpha[c];
      const b = sEx.b[i];
      const u = (a - b) / FLOW_DEG;
      if (a < 14 || u >= 1) {
        exFlow.hide(i);
        continue;
      }
      const xc = c * PITCH;
      const xv = xc + (sEx.vs[i] < 0.5 ? -VALVE_DX : VALVE_DX);
      const ct = crownTop[c];
      const rr = 0.035 * Math.sqrt(sEx.rr[i]);
      const ang = sEx.ph[i] * TAU;
      const wob = u < 0 ? 0.0018 * Math.sin(a * 0.1 + sEx.ph[i] * 40) : 0;
      setWp(0, xc + rr * Math.cos(ang) + wob, ct + sEx.fh[i] * (CEIL_Y - ct) * 0.9 + 0.002 + wob, rr * Math.sin(ang) + wob);
      setWp(1, xv, CEIL_Y + 0.002, VALVE_Z);
      setWp(2, xv, 0.262, 0.075);
      setWp(3, xc, 0.235, 0.115);
      setWp(4, xc + (sEx.jx[i] - 0.5) * 0.01, 0.226 + (sEx.jz[i] - 0.5) * 0.012, 0.13);
      setWp(5, xc + 0.22, 0.226 + (sEx.jz[i] - 0.5) * 0.012, 0.13);
      pathAt(6, u);
      const fadeIn = Math.min(1, (a - 14) / 18);
      const fadeOut = u > 0.8 ? (1 - u) / 0.2 : 1;
      exFlow.setParticleXYZ(i, px, py, pz, 0.6, 0.52, 0.45, fadeIn * fadeOut);
    }
    inFlow.commit();
    exFlow.commit();
  };

  // ---------- main update
  const update = (thetaDeg: number, dt: number): void => {
    // belt phase accumulates the unwrapped crank motion
    if (lastTheta < 0) lastTheta = thetaDeg;
    let d = thetaDeg - lastTheta;
    if (d < -360) d += 720;
    else if (d > 360) d -= 720;
    beltPhase += d * DEG * R_CRANK_PULLEY;
    lastTheta = thetaDeg;

    explode = damp(explode, explodeTarget, 5, dt);
    if (Math.abs(explode - explodeTarget) < 0.0005) explode = explodeTarget;
    for (const e of exs) e.g.position.copy(e.off).multiplyScalar(explode);
    // pulleys follow their own shaft's y/z offset (x offset comes from gDrive); belt can't stretch, so hide it
    pulleyCrank.position.set(DRIVE_X, gCrank.position.y, gCrank.position.z);
    pulleyIn.position.set(DRIVE_X, CAM_Y + gCamIn.position.y, -CAM_Z + gCamIn.position.z);
    pulleyEx.position.set(DRIVE_X, CAM_Y + gCamEx.position.y, CAM_Z + gCamEx.position.z);
    const beltVis = explode <= 0.05;
    beltMesh.visible = beltVis;
    teeth.visible = beltVis;

    const th = thetaDeg * DEG;
    const camA = th / 2;
    crankHolder.rotation.x = th;
    fly.rotation.x = th;
    camIn.rotation.x = camA;
    camEx.rotation.x = camA;
    pulleyCrank.rotation.x = th;
    pulleyIn.rotation.x = camA;
    pulleyEx.rotation.x = camA;
    updateTeeth(beltPhase);

    for (let c = 0; c < 4; c++) {
      const x = c * PITCH;
      const psi = th + PHASE[c];
      const pinY = CRANK_R * Math.cos(psi);
      const pinZ = CRANK_R * Math.sin(psi);
      const root2 = Math.sqrt(ROD_L * ROD_L - pinZ * pinZ);
      const py2 = pinY + root2;
      pistonObjs[c].position.set(x, py2, 0);
      rodObjs[c].position.set(x, pinY, pinZ);
      rodObjs[c].rotation.x = Math.atan2(-pinZ, root2);
      crownTop[c] = py2 + PISTON_CROWN;
      disp[c] = clamp((CRANK_R + ROD_L - py2) / (2 * CRANK_R), 0, 1);

      let a = (thetaDeg - FIRE_OFFSET[c]) % 720;
      if (a < 0) a += 720;
      alpha[c] = a;
      stroke[c] = strokeOf(a);
    }

    for (const v of valves) {
      const a = alpha[v.cyl];
      const lift = valveLift(a, v.exhaust ? EX_CENTER : IN_CENTER);
      v.vm.position.y = -lift;
      v.spring.scale.y = (0.043 - lift) / 0.043;
    }

    // charge + lights + spark
    const showGas = explode < 0.04;
    gasGroup.visible = showGas;
    for (let c = 0; c < 4; c++) {
      const a = alpha[c];
      const ct = crownTop[c];
      const h = Math.max(0.0005, CEIL_Y - ct);
      gasMeshes[c].position.y = ct;
      gasMeshes[c].scale.set(1, h, 1);
      gasAt(a, diesel ? GAS_KEYS_D : GAS_KEYS);
      gasMats[c].color.setRGB(gas.r, gas.g, gas.b);
      gasMats[c].opacity = gas.a;
      const as = a > 600 ? a - 720 : a;
      const spark = !diesel && as > -17 && as < -3 ? 1 - Math.abs(as + 10) / 7 : 0; // ~10 deg BTDC
      const burn = diesel
        ? as > -14 && as < 180
          ? smoothstep(-3, 12, as) * Math.exp(-Math.max(as, 0) / 45)
          : 0
        : as > -9 && as < 180
          ? smoothstep(-9, 4, as) * Math.exp(-Math.max(as, 0) / 30)
          : 0;
      const hot = diesel ? a < 70 || a > 714 : a < 60 || a > 690;
      const ign = diesel ? smoothstep(-6, 2, as) * (1 - smoothstep(4, 16, as)) * (as > -14 && as < 40 ? 1 : 0) : 0;
      gasMats[c].blending = hot ? THREE.AdditiveBlending : THREE.NormalBlending;
      lights[c].intensity = showGas ? 0.25 * burn + 1.6 * Math.max(0, spark) + 1.3 * ign : 0;
      const sp = Math.max(0, spark);
      const fl = flashes[c];
      fl.visible = showGas && sp > 0.05;
      if (fl.visible) fl.scale.setScalar(0.005 + 0.009 * sp);
      const gl = glows[c];
      gl.visible = showGas && sp > 0.02;
      if (gl.visible) {
        gl.scale.setScalar(0.03 + 0.07 * sp);
        gl.position.y = CEIL_Y - 0.008;
      }
      const bmm = blooms[c];
      bmm.visible = showGas && burn > 0.05;
      if (bmm.visible) {
        bmm.scale.setScalar(0.06 + 0.05 * burn);
        bmm.position.y = Math.max(ct + 0.015, CEIL_Y - 0.03);
      }
      for (let k = 0; k < SPOTS; k++) {
        const spt = spots[c * SPOTS + k];
        const sd = (c * SPOTS + k) * 4;
        const tI = -6 + k * 1.5 + spotSeed[sd] * 1.2;
        const g = clamp((as - tI) / 7, 0, 1);
        const fade = 1 - smoothstep(tI + 9, tI + 22, as);
        spt.visible = showGas && diesel && as > -14 && as < 40 && g > 0 && fade > 0.02;
        if (!spt.visible) continue;
        const hh = Math.max(0.001, CEIL_Y - ct - 0.007);
        const dd = Math.min(0.02, hh * 0.95) * (0.2 + 0.8 * spotSeed[sd + 1]);
        const rr = (0.002 + dd * 0.35) * spotSeed[sd + 2];
        const an = spotSeed[sd + 3] * TAU;
        spt.position.set(c * PITCH + rr * Math.cos(an), CEIL_Y - 0.007 - dd, rr * Math.sin(an));
        spt.scale.setScalar((0.006 + 0.02 * g + 0.012 * g * g * (1 + 3 * spotSeed[sd + 1])) * fade);
      }
      const bl = bolts[c];
      bl.visible = showGas && sp > 0.12 && Math.random() < 0.8;
      if (bl.visible) {
        const arr = (bl.geometry.getAttribute('position') as THREE.BufferAttribute);
        const x0 = c * PITCH + 0.0035;
        const y0 = CEIL_Y - 0.004;
        const x1 = c * PITCH + (Math.random() - 0.5) * 0.012;
        const y1 = CEIL_Y - 0.026 - Math.random() * 0.01;
        for (let k = 0; k < BOLT_N; k++) {
          const t = k / (BOLT_N - 1);
          const j = k === 0 || k === BOLT_N - 1 ? 0 : 0.006;
          arr.setXYZ(k, x0 + (x1 - x0) * t + (Math.random() - 0.5) * j, y0 + (y1 - y0) * t, (Math.random() - 0.5) * j * 2);
        }
        arr.needsUpdate = true;
      }
    }
    // cylinder-1 focus ring
    focusT = Math.max(0, focusT - dt);
    const fo = focusT > 0 ? Math.min(1, focusT / 0.5) * (0.65 + 0.35 * Math.sin(focusT * 12)) : 0;
    ringMat.opacity = fo;
    ringTop.visible = ringBot.visible = showGas && fo > 0.01;

    updateFlows();
    arrangeLabels(dt);
    for (const [id, mats] of partMats) {
      const cur = hlCur.get(id) ?? 0;
      const tgt = hlTarget.get(id) ?? 0;
      const nv = damp(cur, tgt, 14, dt);
      hlCur.set(id, nv);
      for (const m of mats) m.emissiveIntensity = nv < 0.002 ? 0 : nv;
    }
  };

  // ---------- highlight, clip, x-ray
  const hlTarget = new Map<string, number>();
  const setHighlight = (hover: string | null, selected: string | null): void => {
    hlTarget.clear();
    if (selected) hlTarget.set(selected, 0.55);
    if (hover && hover !== selected) hlTarget.set(hover, 0.32);
  };

  const applyClip = (): void => {
    for (const m of [mBlock, mHead]) {
      m.clippingPlanes = cutaway ? clipArr : null;
      m.transparent = xray;
      m.opacity = xray ? 0.2 : 1;
      m.depthWrite = !xray;
      m.needsUpdate = true;
    }
    for (const m of gasMats) {
      m.clippingPlanes = cutaway ? clipArr : null;
      m.needsUpdate = true;
    }
    // camera-side exhaust manifold: ghosted in cutaway so the cut face stays visible
    mManEx.transparent = cutaway;
    mManEx.opacity = cutaway ? 0.1 : 1;
    mManEx.depthWrite = !cutaway;
    mManEx.needsUpdate = true;
  };

  // ---------- picking
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pickRoots = exs.map((e) => e.g);
  const pickPart = (clientX: number, clientY: number): string | null => {
    const rect = viewer.renderer.domElement.getBoundingClientRect();
    if (rect.width < 1) return null;
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, viewer.camera);
    const hits = raycaster.intersectObjects(pickRoots, true);
    let shell: string | null = null;
    for (const hit of hits) {
      const id = hit.object.userData.partId as string | undefined;
      if (!id) continue;
      let o: THREE.Object3D | null = hit.object;
      let vis = true;
      while (o) {
        if (!o.visible) {
          vis = false;
          break;
        }
        o = o.parent;
      }
      if (!vis) continue;
      const isShell = id === 'block' || id === 'head';
      if (isShell && cutaway && hit.point.z > 0) continue;
      if (isShell && xray) {
        shell ??= id;
        continue;
      }
      return id;
    }
    return shell;
  };

  // ---------- labels
  const labels: LabelSpec[] = [];
  let labelClick: ((id: string) => void) | null = null;
  const clickHandlers: Array<[HTMLElement, () => void]> = [];
  const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
  let labelMode: 'core' | 'all' | 'off' = 'core';
  const CORE = new Set(['piston', 'conrod', 'crankshaft', 'valveIn', 'valveEx', 'plug', 'camIn']);
  const addL = (id: string, text: string, target: THREE.Object3D, off: THREE.Vector3, dx: number, dy: number): void => {
    const lb = addLabel(target, labels.length + 1, text, off, { leader: { dx, dy } });
    const fn = (): void => labelClick?.(id);
    lb.element.querySelector('.cl-tag')?.addEventListener('click', fn);
    clickHandlers.push([lb.element, fn]);
    labels.push({
      id,
      label: lb,
      core: CORE.has(id),
      dx,
      dy,
      nudge: 0,
      line: lb.element.querySelector('.cl-line'),
      tag: lb.element.querySelector('.cl-tag'),
      w: 0,
    });
  };
  addL('piston', '피스톤', pistonObjs[1], V(0.03, 0.02, 0.0), 54, -62);
  addL('conrod', '커넥팅 로드', rodObjs[2], V(0, 0.07, 0.0), 70, 56);
  addL('crankshaft', '크랭크축', gCrank, V(PITCH * 2.5 - 0.0455, -0.045, 0.05), 90, 14);
  addL('block', '실린더 블록', gBlock, V(0.32, 0.1, 0.075), 60, 8);
  addL('head', '실린더 헤드', gHead, V(0.31, 0.26, 0.075), 62, -34);
  addL('camIn', '흡기 캠축', gCamIn, V(0.2, CAM_Y + 0.02, -CAM_Z), -52, -46);
  addL('camEx', '배기 캠축', gCamEx, V(0.15, CAM_Y + 0.02, CAM_Z), 40, -64);
  addL('valveIn', '흡기 밸브', valves[0].vm, V(0, 0.07, 0), -60, -34);
  addL('valveEx', '배기 밸브', valves[2].vm, V(0, 0.07, 0), -90, 52);
  addL('plug', '점화 플러그', gPlug, V(PITCH * 3, 0.15, 0), 40, -50);
  addL('manIn', '흡기 매니폴드', gManIn, V(0.31, 0.32, -0.2), 40, -40);
  addL('manEx', '배기 매니폴드', gManEx, V(0.42, 0.226, 0.13), 60, 36);
  addL('belt', '타이밍 벨트', gDrive, V(DRIVE_X, 0.2, 0.08), -64, -30);
  addL('flywheel', '플라이휠', fly, V(0.011, 0.105, 0.06), 56, -50);

  // screen-space overlap avoidance: nudge leader ends vertically so tag boxes don't collide
  const lp = new THREE.Vector3();
  const TAG_H = 24;
  const GAP_Y = 6; // minimum vertical gap between tag boxes
  const arrangeLabels = (dt: number): void => {
    if (labelMode === 'off') return;
    const w = viewer.renderer.domElement.clientWidth;
    const hh = viewer.renderer.domElement.clientHeight;
    if (w < 2) return;
    const placed: Array<[number, number, number, number]> = [];
    // core labels claim space first so they never get pushed by secondary ones
    const order = [...labels].sort((a, b) => Number(b.core) - Number(a.core));
    for (const l of order) {
      if (labelMode === 'core' && !l.core) continue;
      if (!l.tag || !l.line) continue;
      if (l.w === 0) l.w = l.tag.offsetWidth;
      const tw = l.w || 90;
      l.label.object.getWorldPosition(lp);
      lp.project(viewer.camera);
      const ax = (lp.x * 0.5 + 0.5) * w;
      const ay = (-lp.y * 0.5 + 0.5) * hh;
      const x0 = l.dx >= 0 ? ax + l.dx : ax + l.dx - tw;
      const overlaps = (cy: number): boolean => {
        if (cy - TAG_H / 2 < 4 || cy + TAG_H / 2 > hh - 4) return true; // never nudge a tag off-canvas
        for (const p of placed) if (x0 < p[2] + 4 && x0 + tw + 4 > p[0] && cy - TAG_H / 2 < p[3] + GAP_Y && cy + TAG_H / 2 + GAP_Y > p[1]) return true;
        return false;
      };
      let best = 0;
      const base = ay + l.dy;
      if (overlaps(base)) {
        for (let k = 1; k <= 8; k++) {
          const s = k * (TAG_H + GAP_Y) * (l.dy >= 0 ? 1 : -1);
          if (!overlaps(base + s)) {
            best = s;
            break;
          }
          if (!overlaps(base - s)) {
            best = -s;
            break;
          }
        }
      }
      l.nudge = damp(l.nudge, best, 12, dt);
      const cy = base + l.nudge;
      placed.push([x0, cy - TAG_H / 2, x0 + tw, cy + TAG_H / 2]);
      const dy = l.dy + l.nudge;
      // hide callouts whose anchor or tag would be clipped by the canvas edge (phones / narrow stages)
      const M = 4;
      const clipped = ax < M || ax > w - M || ay < M || ay > hh - M || x0 < M || x0 + tw > w - M || cy - TAG_H / 2 < M || cy + TAG_H / 2 > hh - M || lp.z > 1;
      l.label.element.style.visibility = clipped ? 'hidden' : '';
      const len = Math.hypot(l.dx, dy);
      l.line.style.width = `${len}px`;
      l.line.style.transform = `rotate(${Math.atan2(dy, l.dx)}rad)`;
      l.tag.style.top = `${dy}px`;
    }
  };

  const setLabelsActive = (id: string | null): void => {
    for (const l of labels) l.label.setActive(l.id === id);
  };

  for (const l of labels) l.label.setVisible(l.core);
  applyClip();
  update(0, 0);

  return {
    group: root,
    alpha,
    stroke,
    disp,
    update,
    pickPart,
    setHighlight,
    setCutaway(on) {
      cutaway = on;
      applyClip();
    },
    setXray(on) {
      xray = on;
      applyClip();
    },
    setExploded(on) {
      explodeTarget = on ? 1 : 0;
    },
    get explode() {
      return explode;
    },
    setLabelsActive,
    setLabelMode(mode) {
      labelMode = mode;
      for (const l of labels) l.label.setVisible(mode === 'all' || (mode === 'core' && l.core));
    },
    setDiesel(on) {
      diesel = on;
      for (const g of plugGroups) g.visible = !on;
      for (const g of injGroups) g.visible = on;
      const pl = labels.find((l) => l.id === 'plug');
      if (pl) {
        pl.label.setText(on ? '인젝터' : '점화 플러그');
        pl.w = 0;
      }
    },
    pulseCyl1() {
      focusT = 2.2;
    },
    onLabelClick(fn) {
      labelClick = fn;
    },
    dispose() {
      for (const [el, fn] of clickHandlers) el.querySelector('.cl-tag')?.removeEventListener('click', fn);
      for (const l of labels) l.label.dispose();
      labels.length = 0;
      inFlow.dispose();
      exFlow.dispose();
      sprayFlow.dispose();
      spotMat.dispose();
      for (const g of Object.values(injGeos)) g.dispose();
      for (const m of gasMats) m.dispose();
      gasGeo.dispose();
      flashGeo.dispose();
      flashMat.dispose();
      glowMat.dispose();
      bloomMat.dispose();
      glowTex.dispose();
      boltMat.dispose();
      for (const b of bolts) b.geometry.dispose();
      ringMat.dispose();
      ringGeo.dispose();
      for (const g of Object.values(plugGeos)) g.dispose();
      springGeo.dispose();
      capGeo.dispose();
      retGeo.dispose();
      toothGeo.dispose();
      teeth.dispose();
      for (const ms of partMats.values()) for (const m of ms) m.dispose();
      disposeObject3D(root);
      root.removeFromParent();
    },
  };
}
