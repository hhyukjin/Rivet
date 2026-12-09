import * as THREE from 'three';
import { yellowPaint, darkPaint, steel, glass, castIron } from '../../core/materials';
import { loadPart, setPartMaterial } from '../../core/parts';
import { GEO, LIM, STROKE, type Pose } from './hydraulics';

/**
 * Procedural excavator + dump truck + soil particles.
 *
 * Scene frames: forward = -Z, up = +Y, right = +X. The swing frame "U" (upper structure) uses
 * (f = -z, y); every hydraulic cylinder / link is a child of U so pins can be written in U coordinates.
 */

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- helpers
function addMesh(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, shadow = true): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = shadow;
  parent.add(m);
  return m;
}
const box = (p: THREE.Object3D, w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh =>
  addMesh(p, new THREE.BoxGeometry(w, h, d), mat, x, y, z);

/** Cylinder whose axis is X. */
const cylX = (p: THREE.Object3D, r: number, len: number, mat: THREE.Material, x = 0, y = 0, z = 0, seg = 20): THREE.Mesh =>
  addMesh(p, new THREE.CylinderGeometry(r, r, len, seg).rotateZ(Math.PI / 2), mat, x, y, z);

/** Extrude a (f, y) profile across X by `width`; f maps to -Z. */
function profile(pts: Array<[number, number]>, width: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  pts.forEach(([f, y], i) => (i === 0 ? s.moveTo(f, y) : s.lineTo(f, y)));
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: width, bevelEnabled: false });
  g.translate(0, 0, -width / 2);
  g.rotateY(Math.PI / 2);
  return g;
}

function hazardTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 32;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f2b705';
  g.fillRect(0, 0, 128, 32);
  g.fillStyle = '#22272b';
  for (let i = -2; i < 10; i++) {
    g.beginPath();
    g.moveTo(i * 16, 32);
    g.lineTo(i * 16 + 16, 0);
    g.lineTo(i * 16 + 32, 0);
    g.lineTo(i * 16 + 16, 32);
    g.closePath();
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Thin bar between two points of the (f, y) plane of its parent (z = -f). Unit length along +Z. */
class Bar {
  readonly mesh: THREE.Mesh;
  constructor(parent: THREE.Object3D, thickX: number, thickY: number, mat: THREE.Material, x: number) {
    const g = new THREE.BoxGeometry(thickX, thickY, 1);
    g.translate(0, 0, 0.5);
    this.mesh = addMesh(parent, g, mat, x, 0, 0);
  }
  set(f0: number, y0: number, f1: number, y1: number): void {
    const df = f1 - f0;
    const dy = y1 - y0;
    this.mesh.position.y = y0;
    this.mesh.position.z = -f0;
    this.mesh.rotation.x = Math.atan2(-dy, -df);
    this.mesh.scale.z = Math.hypot(df, dy);
  }
}

// Pressure tint ramp (pf = bar / relief): black -> cyan -> orange -> red (pulsing at >= 0.97).
const P_STOPS = [0, 0.5, 0.85, 0.97];
const P_COLS = [new THREE.Color(0x000000), new THREE.Color(0x4fc3f7), new THREE.Color(0xff7a1a), new THREE.Color(0xff3b30)];
function pressureTint(pf: number, out: THREE.Color): void {
  const f = pf < 0 ? 0 : pf > 1 ? 1 : pf;
  let i = 0;
  while (i < P_STOPS.length - 2 && f > P_STOPS[i + 1]) i++;
  const k = Math.min(1, Math.max(0, (f - P_STOPS[i]) / (P_STOPS[i + 1] - P_STOPS[i])));
  out.copy(P_COLS[i]).lerp(P_COLS[i + 1], k);
}

/** Hydraulic cylinder: barrel + rod; barrel fixed at base pin, rod end follows the rod pin. */
class CylVisual {
  readonly group = new THREE.Group();
  private readonly rod: THREE.Mesh;
  private readonly rodEye: THREE.Mesh;
  private readonly lr: number;
  private readonly barrelMat: THREE.MeshStandardMaterial;
  private readonly rodMat: THREE.MeshStandardMaterial;
  constructor(parent: THREE.Object3D, x: number, rBarrel: number, rRod: number, lmin: number, lmax: number, barrelMat0: THREE.Material, rodMat0: THREE.Material, eyeMat: THREE.Material) {
    const barrelMat = (barrelMat0 as THREE.MeshStandardMaterial).clone();
    const rodMat = (rodMat0 as THREE.MeshStandardMaterial).clone();
    this.barrelMat = barrelMat;
    this.rodMat = rodMat;
    const lb = lmin * 0.96;
    this.lr = lmax - lb + 0.12;
    const g = this.group;
    g.position.x = x;
    parent.add(g);
    const rz = (geo: THREE.BufferGeometry, z: number): THREE.BufferGeometry => geo.rotateX(Math.PI / 2).translate(0, 0, z);
    addMesh(g, rz(new THREE.CylinderGeometry(rBarrel, rBarrel, lb, 24), lb / 2), barrelMat);
    addMesh(g, rz(new THREE.CylinderGeometry(rBarrel * 1.22, rBarrel * 1.22, 0.06, 24), lb), barrelMat); // gland
    addMesh(g, rz(new THREE.CylinderGeometry(rBarrel * 1.1, rBarrel * 1.1, 0.12, 24), 0.06), barrelMat); // cap
    this.rod = addMesh(g, rz(new THREE.CylinderGeometry(rRod, rRod, this.lr, 16), 0), rodMat);
    cylX(g, rBarrel * 0.85, rBarrel * 2.2, eyeMat, 0, 0, 0, 16); // base eye
    this.rodEye = cylX(g, rRod * 1.3, rRod * 3, eyeMat, 0, 0, 0, 16);
  }
  /**
   * Tint by pressure fraction pf (0..1 of relief). Head-side pressure glows the barrel;
   * rod-side pressure glows the barrel and the rod too. `t` = seconds (3 Hz pulse near relief).
   */
  setPressure(pf: number, rodSide: boolean, t: number, on = true): void {
    const b = this.barrelMat;
    const r = this.rodMat;
    if (!on) {
      b.emissive.setRGB(0, 0, 0);
      b.emissiveIntensity = 1;
      r.emissive.setRGB(0, 0, 0);
      r.emissiveIntensity = 1;
      return;
    }
    pressureTint(pf, b.emissive);
    const pulse = pf >= 0.97 ? 0.7 + 0.3 * Math.sin(t * Math.PI * 6) : 1;
    b.emissiveIntensity = (0.15 + 0.55 * pf) * pulse * 2.5;
    if (rodSide) {
      r.emissive.copy(b.emissive);
      r.emissiveIntensity = b.emissiveIntensity;
    } else {
      r.emissive.setRGB(0, 0, 0);
    }
  }
  update(bf: number, by: number, rf: number, ry: number): void {
    const df = rf - bf;
    const dy = ry - by;
    const len = Math.hypot(df, dy);
    const g = this.group;
    g.position.y = by;
    g.position.z = -bf;
    g.rotation.x = Math.atan2(-dy, -df);
    this.rod.position.z = len - this.lr / 2;
    this.rodEye.position.z = len;
  }
}

// ---------------------------------------------------------------- track
const SHOES = 42;
const TR_D = 3.0; // distance between wheel centres
const TR_R = 0.44; // wheel (path) radius
const TR_CY = TR_R + 0.027;
const TR_LP = 2 * TR_D + TAU * (TR_R / 2) * 2; // 2D + 2*pi*R
const TR_PITCH = TR_LP / SHOES;

class Track {
  readonly group = new THREE.Group();
  offset = 0;
  private applied = NaN;
  private shoes: THREE.InstancedMesh | null = null;
  private readonly spinners: Array<{ m: THREE.Object3D; r: number }> = [];
  private static readonly m4 = new THREE.Matrix4();

  constructor(x: number, mats: { dark: THREE.Material; steel: THREE.Material; iron: THREE.Material }) {
    const g = this.group;
    g.position.x = x;
    box(g, 0.34, 0.46, 3.3, mats.dark, 0, 0.62, 0);
    box(g, 0.1, 0.16, 3.1, mats.dark, 0.2, 0.93, 0); // track guard
    const addWheel = (r: number, z: number, y: number, seg: number, mat: THREE.Material, w: number): void => {
      const m = cylX(g, r, w, mat, 0, y, z, seg);
      this.spinners.push({ m, r });
      cylX(g, r * 0.45, w + 0.1, mats.steel, 0, y, z, 12); // hub
    };
    addWheel(0.41, TR_D / 2, TR_CY, 14, mats.iron, 0.3); // sprocket (rear)
    addWheel(0.4, -TR_D / 2, TR_CY, 28, mats.iron, 0.3); // idler (front)
    for (let i = 0; i < 5; i++) addWheel(0.16, -1.2 + i * 0.6, 0.24 + 0.027, 20, mats.iron, 0.32); // bottom rollers
    for (const z of [-0.5, 0.5]) addWheel(0.09, z, TR_CY + TR_R + 0.06 - 0.09, 14, mats.iron, 0.2); // carrier rollers
  }

  attachShoes(geo: THREE.BufferGeometry, mat: THREE.Material): void {
    this.shoes = new THREE.InstancedMesh(geo, mat, SHOES);
    this.shoes.castShadow = true;
    this.shoes.receiveShadow = true;
    this.shoes.frustumCulled = false;
    this.group.add(this.shoes);
    this.applied = NaN;
    this.refresh();
  }

  /** Advance the loop by `dist` metres of machine travel (forward positive). */
  advance(dist: number): void {
    this.offset += dist;
    if (this.offset > TR_LP) this.offset -= TR_LP;
    else if (this.offset < 0) this.offset += TR_LP;
  }

  refresh(): void {
    if (this.offset === this.applied) return;
    this.applied = this.offset;
    for (const s of this.spinners) s.m.rotation.x = -this.offset / s.r;
    const sh = this.shoes;
    if (!sh) return;
    const m = Track.m4;
    const D = TR_D;
    const R = TR_R;
    const arc = Math.PI * R;
    for (let i = 0; i < SHOES; i++) {
      let s = (this.offset + i * TR_PITCH) % TR_LP;
      if (s < 0) s += TR_LP;
      let y: number;
      let z: number;
      let rho: number;
      if (s < D) {
        z = -D / 2 + s; y = TR_CY - R; rho = 0;
      } else if (s < D + arc) {
        const b = (s - D) / R;
        z = D / 2 + R * Math.sin(b); y = TR_CY - R * Math.cos(b); rho = -b;
      } else if (s < 2 * D + arc) {
        z = D / 2 - (s - D - arc); y = TR_CY + R; rho = Math.PI;
      } else {
        const b = (s - 2 * D - arc) / R;
        z = -D / 2 - R * Math.sin(b); y = TR_CY + R * Math.cos(b); rho = Math.PI - b;
      }
      m.makeRotationX(rho);
      m.setPosition(0, y, z);
      sh.setMatrixAt(i, m);
    }
    sh.instanceMatrix.needsUpdate = true;
  }
}

// ---------------------------------------------------------------- excavator
export class ExcavatorModel {
  readonly root = new THREE.Group();
  readonly upper = new THREE.Group();
  readonly boomG = new THREE.Group();
  readonly armG = new THREE.Group();
  readonly bucketG = new THREE.Group();
  /** Cutting-edge anchor and soil-centre anchor (in the bucket frame). */
  readonly tipAnchor = new THREE.Object3D();
  readonly mouthAnchor = new THREE.Object3D();
  readonly eyeAnchor = new THREE.Object3D();
  readonly eyeTarget = new THREE.Object3D();
  readonly trackL: Track;
  readonly trackR: Track;
  readonly ready: Promise<void>;
  private readonly cabShell = new THREE.Group();
  private readonly cabInterior = new THREE.Group();
  private readonly soil: THREE.Mesh;
  private readonly boomCyls: CylVisual[] = [];
  private readonly armCyl: CylVisual;
  private readonly bktCyl: CylVisual;
  private readonly link1: Bar[] = [];
  private readonly link2: Bar[] = [];
  private lastSoil = -1;

  constructor() {
    const yellow = yellowPaint();
    const dark = darkPaint();
    const iron = castIron({ color: 0x3b444a });
    const st = steel();
    const rodMat = steel({ color: 0xdde3e7, roughness: 0.18 });
    const gl = glass();
    const hz = hazardTexture();
    const hazard = new THREE.MeshStandardMaterial({ map: hz, roughness: 0.6, metalness: 0.2 });
    const root = this.root;
    root.rotation.order = 'YXZ';

    // ---- undercarriage
    box(root, 1.5, 0.62, 2.7, dark, 0, 0.6, 0);
    addMesh(root, new THREE.CylinderGeometry(0.88, 0.95, 0.16, 36), iron, 0, 0.98, 0);
    this.trackL = new Track(-1.0, { dark, steel: st, iron });
    this.trackR = new Track(1.0, { dark, steel: st, iron });
    root.add(this.trackL.group, this.trackR.group);
    // dozer blade stub at front (decor)
    box(root, 2.4, 0.5, 0.12, yellow, 0, 0.45, -1.95);
    box(root, 0.14, 0.14, 0.6, dark, -0.9, 0.5, -1.65);
    box(root, 0.14, 0.14, 0.6, dark, 0.9, 0.5, -1.65);

    // ---- upper structure (swing frame U), origin on swing axis at top of slew ring
    const U = this.upper;
    U.position.y = 1.06;
    root.add(U);
    box(U, 2.5, 0.22, 4.2, dark, 0, 0.11, 0.1); // deck
    box(U, 2.52, 1.25, 0.85, yellow, 0, 0.845, 1.775); // counterweight
    box(U, 2.54, 0.14, 0.06, hazard, 0, 1.3, 2.22); // hazard band, rear
    box(U, 2.4, 0.95, 2.0, yellow, 0, 0.695, 0.35); // engine hood
    box(U, 2.42, 0.08, 2.02, dark, 0, 1.2, 0.35); // hood top plate
    box(U, 0.04, 0.55, 1.3, dark, 1.21, 0.75, 0.3); // intake grille
    box(U, 0.04, 0.55, 1.3, dark, -1.21, 0.75, 0.3);
    addMesh(U, new THREE.CylinderGeometry(0.06, 0.07, 0.65, 12), dark, 0.85, 1.55, 1.0);
    box(U, 0.8, 0.7, 0.95, yellow, 0.85, 0.57, -1.125); // fuel / hydraulic tank
    box(U, 0.82, 0.05, 0.97, dark, 0.85, 0.94, -1.125);
    box(U, 2.5, 0.025, 0.16, hazard, 0, 0.235, -1.98); // front edge band
    // boom foot brackets
    for (const sx of [-0.31, 0.31]) box(U, 0.08, 0.98, 0.6, dark, sx, 0.71, -1.05);
    cylX(U, 0.1, 0.8, dark, 0, GEO.boomFoot[1], -GEO.boomFoot[0], 16);
    for (const sx of [-0.42, 0.42]) {
      box(U, 0.1, 0.26, 0.3, dark, sx, 0.32, -GEO.boomCylBase[0]);
      cylX(U, 0.07, 0.14, st, sx, GEO.boomCylBase[1], -GEO.boomCylBase[0], 12);
    }

    // ---- cab (left / -X)
    const cab = new THREE.Group();
    cab.position.set(-0.775, 0, -1.3);
    U.add(cab);
    box(cab, 0.95, 0.25, 1.3, dark, 0, 0.345, 0);
    const shell = this.cabShell;
    cab.add(shell);
    box(shell, 0.9, 1.35, 1.22, gl, 0, 1.145, 0).castShadow = false;
    box(shell, 1.08, 0.1, 1.5, yellow, 0, 1.87, -0.04);
    for (const sx of [-0.45, 0.45]) for (const sz of [-0.6, 0.6]) box(shell, 0.07, 1.35, 0.07, dark, sx, 1.145, sz);
    box(shell, 0.95, 0.06, 0.06, dark, 0, 1.82, -0.62);
    // seat + levers (always visible)
    box(cab, 0.42, 0.1, 0.42, dark, 0, 0.67, 0.2);
    box(cab, 0.42, 0.55, 0.08, dark, 0, 0.95, 0.43);
    for (const sx of [-0.28, 0.28]) addMesh(cab, new THREE.CylinderGeometry(0.015, 0.02, 0.35, 8), dark, sx, 0.85, -0.05);
    box(cab, 0.8, 0.2, 0.3, dark, 0, 0.57, -0.45); // console
    // first-person frame (A-pillars, header, dash)
    const inter = this.cabInterior;
    cab.add(inter);
    for (const sx of [-0.45, 0.45]) box(inter, 0.045, 1.4, 0.045, dark, sx, 1.145, -0.6);
    box(inter, 0.95, 0.07, 0.05, dark, 0, 1.84, -0.6);
    box(inter, 0.95, 0.2, 0.3, dark, 0, 0.68, -0.5);
    inter.visible = false;
    this.eyeAnchor.position.set(-0.775, 1.43, -1.1);
    this.eyeTarget.position.set(-0.3, 0.9, -13);
    U.add(this.eyeAnchor, this.eyeTarget);

    // ---- work equipment hierarchy
    const bf = GEO.boomFoot;
    this.boomG.position.set(0, bf[1], -bf[0]);
    U.add(this.boomG);
    this.armG.position.set(0, GEO.elbow[1], -GEO.elbow[0]);
    this.boomG.add(this.armG);
    this.bucketG.position.set(0, 0, -GEO.armLen);
    this.armG.add(this.bucketG);

    // boom (banana profile)
    addMesh(this.boomG, profile([[-0.25, -0.5], [-0.25, 0.5], [2.9, 1.28], [5.95, 0.3], [5.95, -0.28], [2.9, 0.42]], 0.5), yellow);
    addMesh(this.boomG, profile([[1.1, -0.2], [2.7, 0.3], [2.2, -0.62], [1.7, -0.74]], 0.5), yellow); // cylinder foot gusset
    addMesh(this.boomG, profile([[2.7, 1.2], [3.3, 1.24], [3.17, 1.5]], 0.3), dark); // arm cylinder bracket
    cylX(this.boomG, 0.05, 1.0, st, 0, GEO.boomCylRod[1], -GEO.boomCylRod[0], 12);
    cylX(this.boomG, 0.045, 0.5, st, 0, GEO.armCylBase[1], -GEO.armCylBase[0], 12);
    cylX(this.boomG, 0.14, 0.62, dark, 0, 0, 0, 20); // foot pivot boss
    cylX(this.boomG, 0.13, 0.62, dark, 0, GEO.elbow[1], -GEO.elbow[0], 20); // elbow boss

    // arm
    addMesh(
      this.armG,
      profile([[-0.85, 0.15], [-0.8, 0.42], [-0.3, 0.47], [1.0, 0.38], [2.6, 0.28], [3.1, 0.12], [3.1, -0.15], [2.6, -0.25], [1.0, -0.3], [-0.3, -0.34], [-0.55, -0.2]], 0.34),
      yellow,
    );
    addMesh(this.armG, profile([[0.9, 0.34], [1.5, 0.36], [1.16, 0.64]], 0.3), dark); // bucket cylinder bracket
    cylX(this.armG, 0.045, 0.45, st, 0, GEO.armCylRod[1], -GEO.armCylRod[0], 12);
    cylX(this.armG, 0.045, 0.45, st, 0, GEO.bktCylBase[1], -GEO.bktCylBase[0], 12);
    cylX(this.armG, 0.06, 0.55, st, 0, GEO.bktH[1], -GEO.bktH[0], 12);
    cylX(this.bucketG, 0.1, 0.62, dark, 0, 0, 0, 16); // bucket pin boss

    // bucket lugs (static in bucket frame) + soil
    const lug = new Bar(this.bucketG, 0.04, 0.09, dark, 0.17);
    lug.set(0, 0, GEO.bktLug[0], GEO.bktLug[1]);
    const lug2 = new Bar(this.bucketG, 0.04, 0.09, dark, -0.17);
    lug2.set(0, 0, GEO.bktLug[0], GEO.bktLug[1]);
    cylX(this.bucketG, 0.045, 0.45, st, 0, GEO.bktLug[1], -GEO.bktLug[0], 12);
    this.tipAnchor.position.set(0, GEO.tip[1], -GEO.tip[0]);
    this.mouthAnchor.position.set(0, GEO.soil[1], -GEO.soil[0]);
    this.bucketG.add(this.tipAnchor, this.mouthAnchor);

    const sg = new THREE.IcosahedronGeometry(1, 3);
    const sp = sg.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < sp.count; i++) {
      const x = sp.getX(i), y = sp.getY(i), z = sp.getZ(i);
      const n = 1 + 0.13 * Math.sin(x * 7.1 + y * 3.3) * Math.cos(z * 6.2 + x * 2.1);
      sp.setXYZ(i, x * n, y * n * (y > 0 ? 0.9 : 1.15), z * n); // heap bulges toward the mouth (-y local)
    }
    sg.computeVertexNormals();
    // soil sits inside the scoop cavity: centre measured from the GLB profile (between shell and rim), bucket-local (f, y)
    this.soil = addMesh(this.bucketG, sg, new THREE.MeshStandardMaterial({ color: 0x6e4d2f, roughness: 1 }), 0, -0.1, -0.5, false);
    this.soil.visible = false;

    // ---- cylinders and links (children of U; pins in U coordinates)
    const mkCyl = (x: number, rb: number, rr: number, s: { min: number; max: number }): CylVisual =>
      new CylVisual(U, x, rb, rr, s.min, s.max, dark, rodMat, st);
    this.boomCyls.push(mkCyl(-0.42, 0.075, 0.042, STROKE.boom), mkCyl(0.42, 0.075, 0.042, STROKE.boom));
    this.armCyl = mkCyl(0, 0.085, 0.048, STROKE.arm);
    this.bktCyl = mkCyl(0, 0.072, 0.04, STROKE.bucket);
    for (const sx of [-0.2, 0.2]) {
      this.link1.push(new Bar(U, 0.045, 0.1, dark, sx));
      this.link2.push(new Bar(U, 0.045, 0.1, dark, sx));
    }

    this.ready = this.loadParts(yellow);
  }

  private async loadParts(_yellow: THREE.Material): Promise<void> {
    const [bucket, shoe] = await Promise.all([
      loadPart('bucket', () => fallbackBucket()),
      loadPart('track_shoe', () => new THREE.BoxGeometry(0.6, 0.03, 0.2)),
    ]);
    // bucket: GLB is a face-shovel scoop; reflect it about the pin->tip axis so the mouth faces the machine when curled.
    const axis = new THREE.Vector3(0, GEO.tip[1], -GEO.tip[0]).normalize();
    const wrap = new THREE.Group();
    wrap.quaternion.setFromAxisAngle(axis, Math.PI);
    setPartMaterial(bucket, steel({ color: 0x9aa4ab, metalness: 0.85, roughness: 0.42, side: THREE.DoubleSide }), true);
    wrap.add(bucket);
    this.bucketG.add(wrap);

    // track shoes: take the first mesh geometry
    let geo: THREE.BufferGeometry | null = null;
    shoe.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!geo && m.isMesh) geo = m.geometry;
    });
    const sMat = castIron({ color: 0x2c343a, roughness: 0.7 });
    this.trackL.attachShoes(geo ?? new THREE.BoxGeometry(0.6, 0.03, 0.2), sMat);
    this.trackR.attachShoes(geo ?? new THREE.BoxGeometry(0.6, 0.03, 0.2), sMat);
  }

  /** Tint boom/arm/bucket cylinders by pressure fraction (0..1 of relief). */
  setPressures(pBoom: number, pArm: number, pBucket: number, rodBoom: boolean, rodArm: boolean, rodBucket: boolean, t: number, on: boolean): void {
    this.boomCyls[0].setPressure(pBoom, rodBoom, t, on);
    this.boomCyls[1].setPressure(pBoom, rodBoom, t, on);
    this.armCyl.setPressure(pArm, rodArm, t, on);
    this.bktCyl.setPressure(pBucket, rodBucket, t, on);
  }

  /** Apply joint angles and align cylinders / linkage. `pose` must already be solved. */
  applyPose(p: Pose, swing: number): void {
    this.upper.rotation.y = swing;
    this.boomG.rotation.x = p.th;
    this.armG.rotation.x = p.ta;
    this.bucketG.rotation.x = p.tk;
    this.boomCyls[0].update(p.bcBf, p.bcBy, p.bcRf, p.bcRy);
    this.boomCyls[1].update(p.bcBf, p.bcBy, p.bcRf, p.bcRy);
    this.armCyl.update(p.acBf, p.acBy, p.acRf, p.acRy);
    this.bktCyl.update(p.kcBf, p.kcBy, p.Jf, p.Jy);
    for (let i = 0; i < 2; i++) {
      this.link1[i].set(p.Hf, p.Hy, p.Jf, p.Jy);
      this.link2[i].set(p.Jf, p.Jy, p.Bkf, p.Bky);
    }
  }

  setSoil(load: number): void {
    if (Math.abs(load - this.lastSoil) < 1e-4) return;
    this.lastSoil = load;
    if (load < 0.004) {
      this.soil.visible = false;
      return;
    }
    this.soil.visible = true;
    const k = Math.cbrt(load / 0.8);
    this.soil.scale.set(0.36 * (0.4 + 0.6 * k), 0.17 * (0.3 + 0.7 * k), 0.4 * (0.4 + 0.6 * k));
  }

  setCabView(on: boolean): void {
    this.cabShell.visible = !on;
    this.cabInterior.visible = on;
  }

  advanceTracks(dl: number, dr: number): void {
    this.trackL.advance(dl);
    this.trackR.advance(dr);
    this.trackL.refresh();
    this.trackR.refresh();
  }
}

function fallbackBucket(): THREE.Object3D {
  const g = new THREE.Group();
  const m = new THREE.MeshStandardMaterial({ color: 0x9aa4ab });
  const floor = new THREE.Mesh(new THREE.BoxGeometry(1, 0.03, 0.95), m);
  floor.position.set(0, -0.5, -0.65);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(1, 0.7, 0.03), m);
  wall.position.set(0, -0.15, 0.05);
  g.add(floor, wall);
  for (const sx of [-0.49, 0.49]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.6, 1.0), m);
    side.position.set(sx, -0.25, -0.5);
    g.add(side);
  }
  return g;
}

// ---------------------------------------------------------------- dump truck
export class DumpTruck {
  readonly group = new THREE.Group();
  /** World AABB of the bed interior. */
  readonly bed = { x0: 0, x1: 0, z0: 0, z1: 0, floorY: 1.35, wallY: 2.65 };
  /** World AABB of the whole truck (collision / spill). */
  readonly body = { x0: 0, x1: 0, z0: 0, z1: 0 };
  readonly wheels: THREE.Mesh[] = [];
  private readonly baseX: number;
  private readonly baseZ: number;
  private readonly hf: Float32Array;
  private readonly heap: THREE.Mesh;
  private readonly heapPos: THREE.BufferAttribute;
  private readonly heapCol: THREE.BufferAttribute;
  private heapDirty = false;
  private heapVol = 0;
  private readonly baseY = 1.355;
  private readonly maxH: number;
  private static readonly NX = 13;
  private static readonly NZ = 25;
  private static readonly CELL = 0.2;
  private ox = 0;
  private oz = 0;
  private readonly guideDash = new THREE.Group();
  private readonly guideSolid = new THREE.Group();
  private readonly guideMats: THREE.Material[] = [];
  private readonly guideFill: THREE.Mesh;
  private readonly guideCone: THREE.Mesh;

  constructor(x: number, z: number) {
    const g = this.group;
    g.position.set(x, 0, z);
    this.baseX = x;
    this.baseZ = z;
    const orange = new THREE.MeshStandardMaterial({ color: 0xd9690f, roughness: 0.55, metalness: 0.3 });
    const dark = darkPaint();
    const rub = new THREE.MeshStandardMaterial({ color: 0x15191c, roughness: 0.9 });
    const hub = steel({ color: 0x8f989e });
    box(g, 2.2, 0.35, 8.4, dark, 0, 0.95, -0.4); // chassis
    // cab
    box(g, 2.4, 1.5, 1.7, orange, 0, 1.9, -4.5);
    box(g, 2.2, 0.08, 1.4, dark, 0, 2.7, -4.45);
    box(g, 2.3, 0.65, 0.04, glass({ opacity: 0.45 }), 0, 2.25, -5.36);
    box(g, 0.04, 0.55, 1.1, glass({ opacity: 0.45 }), 1.21, 2.25, -4.55);
    box(g, 0.04, 0.55, 1.1, glass({ opacity: 0.45 }), -1.21, 2.25, -4.55);
    box(g, 2.4, 0.3, 0.2, dark, 0, 0.75, -5.4); // bumper
    // bed
    const bx = 1.3;
    const bz0 = -2.7;
    const bz1 = 2.3;
    const bl = bz1 - bz0;
    const bcz = (bz0 + bz1) / 2;
    box(g, 2.7, 0.15, bl + 0.2, orange, 0, 1.275, bcz);
    box(g, 0.14, 1.3, bl + 0.2, orange, -bx - 0.07, 1.9, bcz);
    box(g, 0.14, 1.3, bl + 0.2, orange, bx + 0.07, 1.9, bcz);
    box(g, 2.7, 1.7, 0.14, orange, 0, 2.1, bz0 - 0.07);
    box(g, 2.7, 1.1, 0.12, orange, 0, 1.85, bz1 + 0.06);
    box(g, 2.82, 0.1, 0.2, dark, 0, 2.55, bz0 - 0.07);
    for (const sx of [-1, 1]) box(g, 0.1, 0.1, bl + 0.3, dark, sx * 1.36, 2.55, bcz);
    // wheels
    for (const wz of [-3.4, 0.7, 2.0]) {
      for (const sx of [-1, 1]) {
        const w = cylX(g, 0.58, 0.4, rub, sx * 1.15, 0.58, wz, 24);
        box(w, 0.46, 0.1, 0.96, hub, 0, 0, 0); // visible rotation marker
        cylX(w, 0.3, 0.42, hub, 0, 0, 0, 16);
        this.wheels.push(w);
      }
    }

    // soil heap: heightfield over the bed floor (vertex heights, vertex colours)
    const NX = DumpTruck.NX;
    const NZ = DumpTruck.NZ;
    const C = DumpTruck.CELL;
    this.hf = new Float32Array((NX + 1) * (NZ + 1));
    this.maxH = 2.6 - 1.35 - 0.15;
    const pos = new Float32Array((NX + 1) * (NZ + 1) * 3);
    const col = new Float32Array((NX + 1) * (NZ + 1) * 3);
    const idx: number[] = [];
    for (let k = 0; k <= NZ; k++) {
      for (let i = 0; i <= NX; i++) {
        const p = (k * (NX + 1) + i) * 3;
        pos[p] = -bx + (i / NX) * bx * 2;
        pos[p + 1] = this.baseY;
        pos[p + 2] = bz0 + k * C;
      }
    }
    for (let k = 0; k < NZ; k++) {
      for (let i = 0; i < NX; i++) {
        const a = k * (NX + 1) + i;
        const b = a + 1;
        const c = a + NX + 1;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    this.heapPos = new THREE.BufferAttribute(pos, 3);
    this.heapPos.setUsage(THREE.DynamicDrawUsage);
    this.heapCol = new THREE.BufferAttribute(col, 3);
    this.heapCol.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.heapPos);
    geo.setAttribute('color', this.heapCol);
    geo.setIndex(idx);
    this.heap = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: false }));
    this.heap.receiveShadow = true;
    this.heap.castShadow = true;
    this.heap.frustumCulled = false;
    this.heap.visible = false;
    g.add(this.heap);

    // drop-zone guide: dashed accent ring on the bed rim; solid green when the bucket is over the bed.
    // Three concentric loops (0.04 m apart) so the 1 px GL lines read as a ~3 px stroke.
    const dashMat = new THREE.LineDashedMaterial({ color: 0x4fc3f7, dashSize: 0.35, gapSize: 0.2, transparent: true, depthWrite: false });
    const solidMat = new THREE.LineBasicMaterial({ color: 0x7bd389, transparent: true, depthWrite: false });
    this.guideMats.push(dashMat, solidMat);
    for (let n = 0; n < 3; n++) {
      const ins = n * 0.04;
      const pts = [
        new THREE.Vector3(-bx + ins, 2.82, bz0 + ins), new THREE.Vector3(bx - ins, 2.82, bz0 + ins),
        new THREE.Vector3(bx - ins, 2.82, bz1 - ins), new THREE.Vector3(-bx + ins, 2.82, bz1 - ins),
      ];
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const d = new THREE.LineLoop(geo, dashMat);
      d.computeLineDistances();
      d.renderOrder = 5;
      this.guideDash.add(d);
      const sl = new THREE.LineLoop(geo, solidMat);
      sl.renderOrder = 5;
      this.guideSolid.add(sl);
    }
    // faint tinted lid so the zone reads against the orange bed from the default camera
    this.guideFill = new THREE.Mesh(
      new THREE.PlaneGeometry(bx * 2, bz1 - bz0).rotateX(-Math.PI / 2).translate(0, 2.8, (bz0 + bz1) / 2),
      new THREE.MeshBasicMaterial({ color: 0x4fc3f7, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.guideFill.renderOrder = 4;
    this.guideFill.visible = false;
    g.add(this.guideFill);
    this.guideDash.visible = false;
    this.guideSolid.visible = false;
    g.add(this.guideDash, this.guideSolid);
    // downward cone marker 2.2 m above the bed centre, bobbing while the guide is shown
    this.guideCone = new THREE.Mesh(
      new THREE.ConeGeometry(0.35, 0.7).rotateX(Math.PI),
      new THREE.MeshBasicMaterial({ color: 0x4fc3f7, depthTest: false, transparent: true }),
    );
    this.guideCone.position.set(0, 2.7 + 2.2, (bz0 + bz1) / 2);
    this.guideCone.renderOrder = 6;
    this.guideCone.visible = false;
    g.add(this.guideCone);

    this.bed.x0 = x - bx;
    this.bed.x1 = x + bx;
    this.bed.z0 = z + bz0;
    this.bed.z1 = z + bz1;
    this.body.x0 = x - 1.5;
    this.body.x1 = x + 1.5;
    this.body.z0 = z - 5.6;
    this.body.z1 = z + 2.7;
    this.refreshColors();
  }

  /** Drop-zone marker: shown while the bucket carries >= 0.1 m3; solid green when the bucket tip is over the bed. */
  setGuide(load: number, tip: THREE.Vector3, t: number): void {
    const show = load >= 0.1;
    const b = this.bed;
    const over = show && tip.x > b.x0 && tip.x < b.x1 && tip.z > b.z0 && tip.z < b.z1;
    this.guideDash.visible = show && !over;
    this.guideSolid.visible = over;
    const op = 0.65 + 0.25 * Math.sin(t * Math.PI * 2 * 0.8); // 0.4..0.9 at 0.8 Hz
    for (const m of this.guideMats) m.opacity = op;
    this.guideFill.visible = show;
    const fm = this.guideFill.material as THREE.MeshBasicMaterial;
    fm.color.set(over ? 0x7bd389 : 0x4fc3f7);
    fm.opacity = op * 0.5;
    this.guideCone.visible = show;
    (this.guideCone.material as THREE.MeshBasicMaterial).color.set(over ? 0x7bd389 : 0x4fc3f7);
    this.guideCone.position.y = 2.7 + 2.2 + 0.25 * Math.sin(t * Math.PI * 2 * 1.2);
  }

  /** Move the whole truck by an offset from its parked spot (collision boxes follow). */
  setOffset(dx: number, dz: number, yaw = 0): void {
    this.group.position.set(this.baseX + dx, 0, this.baseZ + dz);
    this.group.rotation.y = yaw;
    const sx = dx - this.ox;
    const sz = dz - this.oz;
    this.ox = dx;
    this.oz = dz;
    this.bed.x0 += sx; this.bed.x1 += sx; this.bed.z0 += sz; this.bed.z1 += sz;
    this.body.x0 += sx; this.body.x1 += sx; this.body.z0 += sz; this.body.z1 += sz;
  }

  spinWheels(dist: number): void {
    for (const w of this.wheels) w.rotation.x -= dist / 0.58;
  }

  private cell(i: number, k: number): number {
    return this.hf[k * (DumpTruck.NX + 1) + i];
  }

  /** Height of the soil surface (world Y) at world x,z; bed floor level where empty. */
  heapY(x: number, z: number): number {
    const NX = DumpTruck.NX;
    const NZ = DumpTruck.NZ;
    const C = DumpTruck.CELL;
    const lx = clamp01((x - this.bed.x0) / (2.6 / NX), NX);
    const lz = clamp01((z - this.bed.z0) / C, NZ);
    const i = Math.min(NX - 1, Math.floor(lx));
    const k = Math.min(NZ - 1, Math.floor(lz));
    const fx = lx - i;
    const fz = lz - k;
    const h = (this.cell(i, k) * (1 - fx) + this.cell(i + 1, k) * fx) * (1 - fz) + (this.cell(i, k + 1) * (1 - fx) + this.cell(i + 1, k + 1) * fx) * fz;
    return this.baseY + h;
  }

  /** Add soil volume (m3) at world x,z; spread over a small radius, then relaxed to an angle of repose. */
  deposit(x: number, z: number, vol: number): void {
    const NX = DumpTruck.NX;
    const NZ = DumpTruck.NZ;
    const C = DumpTruck.CELL;
    const lx = (x - this.bed.x0) / (2.6 / NX);
    const lz = (z - this.bed.z0) / C;
    const R = 2.2;
    let wsum = 0;
    const ws: Array<[number, number, number]> = [];
    for (let k = Math.max(0, Math.floor(lz - R)); k <= Math.min(NZ, Math.ceil(lz + R)); k++) {
      for (let i = Math.max(0, Math.floor(lx - R)); i <= Math.min(NX, Math.ceil(lx + R)); i++) {
        const d2 = (((i - lx) * 2.6) / NX) ** 2 + ((k - lz) * C) ** 2;
        const w = Math.exp(-d2 / 0.12);
        ws.push([i, k, w]);
        wsum += w;
      }
    }
    if (wsum <= 0) return;
    const area = (2.6 / NX) * C;
    for (const [i, k, w] of ws) this.hf[k * (NX + 1) + i] += (vol * (w / wsum)) / area;
    this.heapVol += vol;
    this.heapDirty = true;
    this.heap.visible = true;
  }

  /** Relax + upload (call once per frame). */
  update(): void {
    if (!this.heapDirty) return;
    const NX = DumpTruck.NX;
    const NZ = DumpTruck.NZ;
    const hf = this.hf;
    const dxm = 2.6 / NX;
    const maxDx = dxm * 0.62; // ~32 deg repose
    const maxDz = DumpTruck.CELL * 0.62;
    let moved = 0;
    for (let pass = 0; pass < 3; pass++) {
      for (let k = 0; k <= NZ; k++) {
        for (let i = 0; i <= NX; i++) {
          const a = k * (NX + 1) + i;
          if (i < NX) moved += this.relax(a, a + 1, maxDx);
          if (k < NZ) moved += this.relax(a, a + NX + 1, maxDz);
        }
      }
    }
    // cap at the bed wall height (excess is shared out by relaxation next frames)
    for (let n = 0; n < hf.length; n++) if (hf[n] > this.maxH) hf[n] = this.maxH;
    this.heapDirty = moved > 1e-4;
    this.refreshColors();
    this.heapPos.needsUpdate = true;
    const P = this.heapPos.array as Float32Array;
    for (let n = 0; n < hf.length; n++) P[n * 3 + 1] = this.baseY + hf[n];
    const geo = this.heap.geometry;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }

  private relax(a: number, b: number, maxD: number): number {
    const hf = this.hf;
    const d = hf[a] - hf[b];
    if (Math.abs(d) <= maxD) return 0;
    const m = (Math.abs(d) - maxD) * 0.25;
    if (d > 0) { hf[a] -= m; hf[b] += m; } else { hf[a] += m; hf[b] -= m; }
    return m;
  }

  private refreshColors(): void {
    const Cc = this.heapCol.array as Float32Array;
    const n = this.hf.length;
    for (let q = 0; q < n; q++) {
      const t = Math.min(1, this.hf[q] / 0.8);
      const noise = 0.9 + 0.2 * (Math.sin(q * 12.9898) * 43758.5453 % 1 + 1) * 0.5;
      // dug dirt: 0x8d6b46 base, a little darker low, lighter on top
      Cc[q * 3] = (0.2 + 0.07 * t) * noise;
      Cc[q * 3 + 1] = (0.105 + 0.045 * t) * noise;
      Cc[q * 3 + 2] = (0.052 + 0.03 * t) * noise;
    }
    this.heapCol.needsUpdate = true;
  }

  /** Average soil level (for the tip collision when it is not above the heap). */
  surfaceY(_load: number): number {
    return this.baseY;
  }

  setLoad(_load: number): void {
    /* heap is driven by deposit() */
  }

  clear(): void {
    this.hf.fill(0);
    this.heapVol = 0;
    this.heapDirty = false;
    this.heap.visible = false;
    const P = this.heapPos.array as Float32Array;
    for (let n = 0; n < this.hf.length; n++) P[n * 3 + 1] = this.baseY;
    this.heapPos.needsUpdate = true;
  }
}

const clamp01 = (v: number, max: number): number => (v < 0 ? 0 : v > max ? max : v);

/** Subtle sky dome: horizon -> zenith gradient that follows the camera. */
export class SkyDome {
  readonly mesh: THREE.Mesh;
  constructor(horizon: number, zenith: number) {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { uH: { value: new THREE.Color(horizon) }, uZ: { value: new THREE.Color(zenith) } },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader:
        'uniform vec3 uH; uniform vec3 uZ; varying vec3 vD; void main(){ float t = clamp(vD.y * 1.15, 0.0, 1.0); t = pow(t, 0.65); vec3 c = mix(uH, uZ, t); gl_FragColor = vec4(c, 1.0);\n#include <colorspace_fragment>\n}',
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(150, 32, 16), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }
  follow(p: THREE.Vector3): void {
    this.mesh.position.copy(p);
  }
}

// ---------------------------------------------------------------- particles
export class SoilParticles {
  readonly mesh: THREE.InstancedMesh;
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pz: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly vz: Float32Array;
  readonly active: Uint8Array;
  private readonly sc: Float32Array;
  private readonly rot: Float32Array;
  private next = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly pos = new THREE.Vector3();
  private readonly scl = new THREE.Vector3();
  readonly count: number;

  constructor(count = 220) {
    this.count = count;
    this.px = new Float32Array(count);
    this.py = new Float32Array(count);
    this.pz = new Float32Array(count);
    this.vx = new Float32Array(count);
    this.vy = new Float32Array(count);
    this.vz = new Float32Array(count);
    this.active = new Uint8Array(count);
    this.sc = new Float32Array(count);
    this.rot = new Float32Array(count);
    const geo = new THREE.DodecahedronGeometry(0.1, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x735130, roughness: 1, flatShading: true });
    this.mesh = new THREE.InstancedMesh(geo, mat, count);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.scl.set(0, 0, 0);
    this.m.compose(this.pos, this.q, this.scl);
    for (let i = 0; i < count; i++) this.mesh.setMatrixAt(i, this.m);
  }

  /** Returns slot index or -1 when the pool is exhausted. */
  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number): number {
    for (let k = 0; k < this.count; k++) {
      const i = (this.next + k) % this.count;
      if (!this.active[i]) {
        this.next = i + 1;
        this.active[i] = 1;
        this.px[i] = x; this.py[i] = y; this.pz[i] = z;
        this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
        this.sc[i] = 0.75 + Math.random() * 0.6;
        this.rot[i] = Math.random() * 6;
        return i;
      }
    }
    return -1;
  }

  kill(i: number): void {
    this.active[i] = 0;
    this.scl.set(0, 0, 0);
    this.m.compose(this.pos.set(0, -50, 0), this.q.identity(), this.scl);
    this.mesh.setMatrixAt(i, this.m);
    this.dirty = true;
  }

  dirty = false;

  /** Write instance matrices for active particles (call after integration). */
  writeMatrices(t: number): void {
    for (let i = 0; i < this.count; i++) {
      if (!this.active[i]) continue;
      this.e.set(this.rot[i] + t * 3, this.rot[i] * 1.7 + t * 2, 0);
      this.q.setFromEuler(this.e);
      const s = this.sc[i];
      this.scl.set(s, s, s);
      this.pos.set(this.px[i], this.py[i], this.pz[i]);
      this.m.compose(this.pos, this.q, this.scl);
      this.mesh.setMatrixAt(i, this.m);
      this.dirty = true;
    }
    if (this.dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.dirty = false;
    }
  }

  clear(): void {
    for (let i = 0; i < this.count; i++) if (this.active[i]) this.kill(i);
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

// ---------------------------------------------------------------- dust
/** Soft additive dust puffs (small sprite pool). */
export class DustPuffs {
  readonly group = new THREE.Group();
  private readonly sprites: THREE.Sprite[] = [];
  private readonly life: Float32Array;
  private readonly age: Float32Array;
  private readonly vel: Float32Array;
  private readonly size: Float32Array;
  private next = 0;
  constructor(readonly count = 36) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,0.9)');
    gr.addColorStop(0.45, 'rgba(255,255,255,0.35)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.life = new Float32Array(count);
    this.age = new Float32Array(count).fill(1);
    this.vel = new Float32Array(count * 3);
    this.size = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const m = new THREE.SpriteMaterial({ map: tex, color: 0x8a6d4a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const sp = new THREE.Sprite(m);
      sp.visible = false;
      this.sprites.push(sp);
      this.group.add(sp);
    }
  }
  spawn(x: number, y: number, z: number, size = 0.7, vx = 0, vy = 0.5, vz = 0): void {
    const i = this.next;
    this.next = (this.next + 1) % this.count;
    const sp = this.sprites[i];
    sp.position.set(x, y, z);
    sp.visible = true;
    this.life[i] = 0.9 + Math.random() * 0.5;
    this.age[i] = 0;
    this.size[i] = size * (0.8 + Math.random() * 0.5);
    this.vel[i * 3] = vx + (Math.random() - 0.5) * 0.5;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz + (Math.random() - 0.5) * 0.5;
  }
  update(dt: number): void {
    for (let i = 0; i < this.count; i++) {
      if (this.age[i] >= this.life[i]) continue;
      this.age[i] += dt;
      const sp = this.sprites[i];
      const k = this.age[i] / this.life[i];
      if (k >= 1) { sp.visible = false; continue; }
      sp.position.x += this.vel[i * 3] * dt;
      sp.position.y += this.vel[i * 3 + 1] * dt;
      sp.position.z += this.vel[i * 3 + 2] * dt;
      const s = this.size[i] * (0.5 + k * 1.4);
      sp.scale.set(s, s, 1);
      (sp.material as THREE.SpriteMaterial).opacity = 0.32 * (1 - k) * Math.min(1, k * 8);
    }
  }
  clear(): void {
    this.age.fill(1);
    for (const s of this.sprites) s.visible = false;
  }
}

export { LIM };
