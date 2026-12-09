import * as THREE from 'three';
import { yellowPaint, darkPaint, steel, glass, castIron } from '../../core/materials';
import { addMesh, box, cylX } from './world';
import { GEO, LIFT_STROKE, TILT_STROKE, STEER_STROKE, type Pose } from './kinematics';

/**
 * Procedural articulated wheel loader.
 *
 * Scene frames: forward = -Z, up = +Y, right = +X. `root` is the REAR frame (origin on the ground below the rear axle).
 * The FRONT frame hangs off the centre hinge pin (rotation.y = hinge angle) and carries the lift arms, Z-bar and bucket.
 * Planar linkage parts live in the front frame with (f, y) -> (z = -f, y) and rotation.x = CCW angle in (f, y).
 */

/** Extrude a (f, y) outline across X by `width` (f maps to -Z). */
function outline(pts: Array<[number, number]>, width: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  pts.forEach(([f, y], i) => (i === 0 ? s.moveTo(f, y) : s.lineTo(f, y)));
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: width, bevelEnabled: false });
  g.translate(0, 0, -width / 2);
  g.rotateY(Math.PI / 2);
  return g;
}

/** Thin bar between two points of the (f, y) plane of its parent (z = -f). */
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

/** Hydraulic cylinder: barrel + rod, barrel fixed at the base pin, rod end follows the rod pin. Built along local +Z. */
class CylVisual {
  readonly group = new THREE.Group();
  private readonly rod: THREE.Mesh;
  private readonly rodEye: THREE.Mesh;
  private readonly lr: number;
  constructor(parent: THREE.Object3D, x: number, rBarrel: number, rRod: number, lmin: number, lmax: number, barrelMat: THREE.Material, rodMat: THREE.Material, eyeMat: THREE.Material) {
    const lb = lmin - 0.1;
    this.lr = lmax - lmin + 0.25;
    const g = this.group;
    g.position.x = x;
    parent.add(g);
    const rz = (geo: THREE.BufferGeometry, z: number): THREE.BufferGeometry => geo.rotateX(Math.PI / 2).translate(0, 0, z);
    addMesh(g, rz(new THREE.CylinderGeometry(rBarrel, rBarrel, lb, 24), lb / 2), barrelMat);
    addMesh(g, rz(new THREE.CylinderGeometry(rBarrel * 1.2, rBarrel * 1.2, 0.06, 24), lb), barrelMat); // gland
    addMesh(g, rz(new THREE.CylinderGeometry(rBarrel * 1.1, rBarrel * 1.1, 0.12, 24), 0.06), barrelMat); // cap
    this.rod = addMesh(g, rz(new THREE.CylinderGeometry(rRod, rRod, this.lr, 16), 0), rodMat);
    cylX(g, rBarrel * 0.85, rBarrel * 2.2, eyeMat, 0, 0, 0, 16); // base eye
    this.rodEye = cylX(g, rRod * 1.4, rRod * 3.2, eyeMat, 0, 0, 0, 16);
  }
  /** Base and rod pins in the (f, y) plane of the parent (z = -f). */
  updatePlanar(bf: number, by: number, rf: number, ry: number): void {
    const df = rf - bf;
    const dy = ry - by;
    const len = Math.hypot(df, dy);
    const g = this.group;
    g.position.y = by;
    g.position.z = -bf;
    g.rotation.set(Math.atan2(-dy, -df), 0, 0);
    this.rod.position.z = len - this.lr / 2;
    this.rodEye.position.z = len;
  }
  /** Base and rod pins in the horizontal (x, z) plane of the parent at constant height. */
  updateHoriz(bx: number, bz: number, rx: number, rz: number): void {
    const dx = rx - bx;
    const dz = rz - bz;
    const len = Math.hypot(dx, dz);
    const g = this.group;
    g.position.x = bx;
    g.position.z = bz;
    g.rotation.set(0, Math.atan2(dx, dz), 0);
    this.rod.position.z = len - this.lr / 2;
    this.rodEye.position.z = len;
  }
}

// ---------------------------------------------------------------- tyre
const LUGS = 22;
class Wheel {
  readonly group = new THREE.Group();
  readonly spin = new THREE.Group();
  constructor(x: number, z: number, mats: { rubber: THREE.Material; rim: THREE.Material; hub: THREE.Material }, lugGeo: THREE.BufferGeometry) {
    const R = GEO.wheelR;
    const W = GEO.tireW;
    this.group.position.set(x, R, z);
    this.group.add(this.spin);
    addMesh(this.spin, new THREE.CylinderGeometry(R - 0.02, R - 0.02, W, 40).rotateZ(Math.PI / 2), mats.rubber);
    // rounded shoulders
    for (const sx of [-1, 1]) addMesh(this.spin, new THREE.TorusGeometry(R - 0.1, 0.1, 10, 40).rotateY(Math.PI / 2).translate(sx * (W / 2 - 0.05), 0, 0), mats.rubber);
    // chevron tread lugs
    const inst = new THREE.InstancedMesh(lugGeo, mats.rubber, LUGS * 2);
    const d = new THREE.Object3D();
    let n = 0;
    for (let i = 0; i < LUGS; i++) {
      for (const sx of [-1, 1]) {
        const a = ((i + (sx > 0 ? 0.5 : 0)) / LUGS) * Math.PI * 2;
        d.position.set(sx * 0.14, (R + 0.015) * Math.cos(a), (R + 0.015) * Math.sin(a));
        d.rotation.set(a, -sx * 0.55, 0, 'XYZ');
        d.updateMatrix();
        inst.setMatrixAt(n++, d.matrix);
      }
    }
    inst.castShadow = true;
    inst.receiveShadow = true;
    inst.frustumCulled = false;
    this.spin.add(inst);
    // rim + hub (rotates with the tyre so wheel nuts show the spin)
    cylX(this.spin, R * 0.55, W + 0.02, mats.rim, 0, 0, 0, 28);
    cylX(this.spin, R * 0.22, W + 0.12, mats.hub, 0, 0, 0, 16);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const nut = addMesh(this.spin, new THREE.CylinderGeometry(0.035, 0.035, 0.05, 8).rotateZ(Math.PI / 2), mats.hub, (W + 0.02) / 2 + 0.02, Math.cos(a) * R * 0.36, Math.sin(a) * R * 0.36);
      nut.castShadow = false;
    }
  }
}

export class LoaderModel {
  /** Rear frame (world placed). */
  readonly root = new THREE.Group();
  /** Front frame (child of root, rotates about the hinge pin). */
  readonly front = new THREE.Group();
  readonly tipC = new THREE.Object3D();
  readonly tipL = new THREE.Object3D();
  readonly tipR = new THREE.Object3D();
  readonly heel = new THREE.Object3D();
  readonly pinK = new THREE.Object3D();
  /** Where bucket material leaves the bucket (above the cutting edge). */
  readonly spill = new THREE.Object3D();
  readonly eyeAnchor = new THREE.Object3D();
  readonly eyeTarget = new THREE.Object3D();
  readonly wheelsRear: Wheel[] = [];
  readonly wheelsFront: Wheel[] = [];

  private readonly cabShell = new THREE.Group();
  private readonly cabInterior = new THREE.Group();
  private readonly armGroup = new THREE.Group();
  private readonly bucket = new THREE.Group();
  private readonly bell = new THREE.Group();
  private readonly linkBar: Bar;
  private readonly liftCyl: CylVisual[] = [];
  private readonly tiltCyl: CylVisual;
  private readonly steerCyl: CylVisual[] = [];
  private readonly pins: Record<'C' | 'K' | 'D' | 'E' | 'G' | 'Q', THREE.Mesh>;
  private readonly soil: THREE.Mesh;
  private lastSoil = -1;
  private readonly beacon: THREE.Mesh;

  constructor() {
    const root = this.root;
    const front = this.front;
    root.add(front);
    front.position.set(0, 0, -GEO.Lr);

    const yellow = yellowPaint();
    const dark = darkPaint();
    const chrome = steel({ color: 0xdfe6ea, roughness: 0.22 });
    const pinMat = steel({ color: 0x59636a, roughness: 0.4 });
    const barrelMat = castIron({ color: 0x6b757c, metalness: 0.7, roughness: 0.45 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x15191c, roughness: 0.95, metalness: 0 });
    const rim = yellowPaint({ color: 0xd9a400 });
    const hubMat = steel({ color: 0x8f989e });
    const glassMat = glass({ opacity: 0.42 });

    // ------------------------------------------------------------ rear frame
    box(root, 1.5, 0.5, 2.9, dark, 0, 0.95, -0.05); // chassis (ends 0.2 m behind the hinge so the front frame can swing +-40 deg)
    cylX(root, 0.13, 2.2, hubMat, 0, GEO.wheelR, 0); // rear axle
    box(root, 0.9, 0.42, 0.7, dark, 0, 0.72, 0); // axle housing
    // fork around the hinge: upper & lower plates
    for (const y of [0.55, 1.45]) box(root, 1.1, 0.12, 0.73, yellow, 0, y, -1.365);
    // engine hood + counterweight
    box(root, 1.9, 1.05, 1.75, yellow, 0, 1.95, 1.45);
    box(root, 1.5, 0.12, 1.2, dark, 0, 2.52, 1.5); // vent grille
    box(root, 2.1, 1.05, 0.62, dark, 0, 1.45, 2.55); // counterweight
    box(root, 2.12, 0.12, 0.64, yellow, 0, 2.02, 2.55);
    const stack = addMesh(root, new THREE.CylinderGeometry(0.07, 0.08, 0.9, 12), dark, 0.62, 3.1, 0.75);
    stack.castShadow = true;
    // fenders over the rear tyres
    for (const sx of [-1, 1]) box(root, 0.7, 0.07, 1.9, dark, sx * 1.1, 1.72, 0);
    this.beacon = addMesh(root, new THREE.CylinderGeometry(0.1, 0.12, 0.16, 14), new THREE.MeshStandardMaterial({ color: 0xff7a1a, emissive: 0xff5a00, emissiveIntensity: 0.9 }), 0, 3.5, -0.2, false);

    // cab (shell hides in the cab view)
    const cab = this.cabShell;
    root.add(cab);
    const cz = -0.3;
    box(cab, 1.9, 0.12, 1.75, dark, 0, 1.5, cz); // floor
    box(cab, 1.9, 0.12, 1.75, yellow, 0, 3.22, cz); // roof
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) box(cab, 0.1, 1.72, 0.1, yellow, sx * 0.92, 2.36, cz + sz * 0.83); // pillars
    }
    box(cab, 1.74, 1.55, 0.05, glassMat, 0, 2.38, cz - 0.86); // windscreen
    box(cab, 0.05, 1.5, 1.6, glassMat, 0.93, 2.38, cz);
    box(cab, 0.05, 1.5, 1.6, glassMat, -0.93, 2.38, cz);
    box(cab, 1.74, 1.55, 0.05, glassMat, 0, 2.38, cz + 0.86);
    box(cab, 1.4, 0.06, 0.1, dark, 0, 3.12, cz - 0.9); // sun visor
    // interior (shown in the cab view)
    const ci = this.cabInterior;
    root.add(ci);
    ci.visible = false;
    box(ci, 0.55, 0.5, 0.55, dark, 0, 1.85, cz + 0.45); // seat base
    box(ci, 0.55, 0.75, 0.12, dark, 0, 2.3, cz + 0.72); // seat back
    box(ci, 0.9, 0.55, 0.45, dark, 0, 1.9, cz - 0.6); // dash
    const sw = addMesh(ci, new THREE.TorusGeometry(0.17, 0.025, 8, 24), dark, 0, 2.28, cz - 0.38);
    sw.rotation.x = -0.9;

    // rear tyres
    const lugGeo = new THREE.BoxGeometry(0.3, 0.07, 0.11);
    const wm = { rubber, rim, hub: hubMat };
    for (const sx of [-1, 1]) {
      const w = new Wheel(sx * (GEO.track / 2), 0, wm, lugGeo);
      root.add(w.group);
      this.wheelsRear.push(w);
    }

    // ------------------------------------------------------------ front frame (origin = hinge pin, ground level)
    const hingePin = addMesh(front, new THREE.CylinderGeometry(0.13, 0.13, 1.15, 16), pinMat, 0, 0.99, 0);
    hingePin.castShadow = true;
    box(front, 1.3, 0.78, 1.7, yellow, 0, 1.0, -1.3); // frame body (starts 0.45 m ahead of the hinge)
    box(front, 0.9, 0.5, 0.8, dark, 0, 1.0, -0.8);
    cylX(front, 0.13, 2.2, hubMat, 0, GEO.wheelR, -GEO.Lf); // front axle
    box(front, 0.9, 0.42, 0.7, dark, 0, 0.72, -GEO.Lf);
    for (const sx of [-1, 1]) box(front, 0.7, 0.07, 1.9, dark, sx * 1.1, 1.72, -GEO.Lf); // fenders
    for (const sx of [-1, 1]) {
      const w = new Wheel(sx * (GEO.track / 2), -GEO.Lf, wm, lugGeo);
      front.add(w.group);
      this.wheelsFront.push(w);
    }
    // loader tower: arm pivot brackets + tilt cylinder post
    const A = GEO.A;
    for (const sx of [-1, 1]) {
      box(front, 0.18, 1.15, 0.7, yellow, sx * 0.9, 1.85, -A[0]);
      box(front, 0.18, 0.5, 0.5, yellow, sx * 0.9, 1.35, -A[0] + 0.05);
    }
    box(front, 1.98, 0.3, 0.55, yellow, 0, 1.55, -A[0] - 0.05);
    box(front, 0.3, 0.7, 0.3, yellow, 0, 1.55, -GEO.T[0] - 0.06);
    box(front, 0.45, 0.28, 0.3, yellow, 0, 1.38, -GEO.S[0] - 0.04);
    for (const sx of [-1, 1]) {
      box(front, 0.14, 0.4, 0.3, yellow, sx * 0.62, 1.2, -GEO.S[0] - 0.06);
    }
    cylX(front, 0.1, 2.15, pinMat, 0, A[1], -A[0], 16); // arm pivot pin
    cylX(front, 0.07, 0.4, pinMat, 0, GEO.T[1], -GEO.T[0], 12);

    // lift arms
    front.add(this.armGroup);
    this.armGroup.position.set(0, A[1], -A[0]);
    const armPts: Array<[number, number]> = [
      [-0.25, 0.3], [1.0, 0.5], [2.0, 0.42], [3.5, 0.22], [3.58, -0.2], [2.6, -0.26], [1.5, -0.5], [0.6, -0.36], [-0.25, -0.3],
    ];
    for (const sx of [-1, 1]) {
      const arm = addMesh(this.armGroup, outline(armPts, 0.17), yellow, sx * 1.0, 0, 0);
      arm.castShadow = true;
    }
    // cross tube between the arms
    cylX(this.armGroup, 0.14, 1.85, yellow, 0, 0.02, -1.3, 16);
    cylX(this.armGroup, 0.12, 1.85, yellow, 0, 0.0, -2.9, 16);

    // lift cylinders (x = +-0.62)
    const mkCyl = (x: number, rb: number, rr: number, lmin: number, lmax: number): CylVisual => new CylVisual(front, x, rb, rr, lmin, lmax, barrelMat, chrome, pinMat);
    for (const sx of [-1, 1]) this.liftCyl.push(mkCyl(sx * 0.62, 0.09, 0.055, LIFT_STROKE.min, LIFT_STROKE.max));
    this.tiltCyl = mkCyl(0, 0.085, 0.05, TILT_STROKE.min, TILT_STROKE.max);

    // bellcrank (Z-bar) + tilt link
    front.add(this.bell);
    const dd = GEO.d;
    const ee = GEO.e;
    const bellPts: Array<[number, number]> = [
      [dd[0] - 0.08, dd[1]], [dd[0] + 0.08, dd[1]], [0.19, 0.0], [ee[0] + 0.08, ee[1]], [ee[0] - 0.08, ee[1]], [-0.19, 0.0],
    ];
    addMesh(this.bell, outline(bellPts, 0.22), dark, 0, 0, 0);
    this.linkBar = new Bar(front, 0.2, 0.11, chrome, 0);
    for (let i = 0; i < 2; i++) this.steerCyl.push(new CylVisual(root, 0, 0.075, 0.045, STEER_STROKE.min, STEER_STROKE.max, barrelMat, chrome, pinMat));
    // steering lugs on the rear frame (brackets)
    for (const sx of [-1, 1]) {
      box(root, 0.2, 0.3, 0.3, yellow, sx * GEO.steerR[0], 0.96, -GEO.Lr + GEO.steerR[1]);
      box(front, 0.18, 0.28, 0.25, yellow, sx * GEO.steerF[0], 0.96, GEO.steerF[1]);
    }

    // pins that move with the linkage
    const mkPin = (r: number, len: number): THREE.Mesh => {
      const m = cylX(front, r, len, pinMat, 0, 0, 0, 14);
      return m;
    };
    this.pins = { C: mkPin(0.1, 1.2), K: mkPin(0.11, 3.0), D: mkPin(0.07, 0.34), E: mkPin(0.07, 0.34), G: mkPin(0.08, 0.38), Q: mkPin(0.07, 1.5) };
    cylX(front, 0.07, 1.5, pinMat, 0, GEO.S[1], -GEO.S[0], 12);

    // ------------------------------------------------------------ bucket (local origin = bucket pin K)
    front.add(this.bucket);
    const bk = this.bucket;
    const steelBucket = steel({ color: 0x7c868c, metalness: 0.85, roughness: 0.42 });
    const wear = steel({ color: 0xc9d1d6, metalness: 1, roughness: 0.25 });
    const H = GEO.heel;
    const Tp = GEO.tip;
    const Tt = GEO.top;
    const bw = GEO.width - 0.1;
    const side: Array<[number, number]> = [[H[0], H[1]], [Tp[0], Tp[1]], [Tt[0], Tt[1]], [-0.22, 0.82]];
    for (const sx of [-1, 1]) addMesh(bk, outline(side, 0.08), steelBucket, sx * (bw / 2), 0, 0);
    // floor
    const floorLen = Tp[0] - H[0];
    box(bk, bw, 0.08, floorLen, steelBucket, 0, H[1] + 0.04, -(H[0] + Tp[0]) / 2);
    // back wall
    const bwBar = new Bar(bk, bw, 0.08, steelBucket, 0);
    bwBar.set(H[0] + 0.02, H[1] + 0.02, Tt[0], Tt[1]);
    box(bk, bw, 0.1, 0.16, steelBucket, 0, Tt[1], -Tt[0]); // top beam
    // cutting edge + teeth
    box(bk, GEO.width, 0.06, 0.22, wear, 0, Tp[1] + 0.02, -Tp[0] + 0.1);
    for (let i = -3; i <= 3; i++) {
      const t = addMesh(bk, new THREE.BoxGeometry(0.15, 0.08, 0.28), wear, i * 0.44, Tp[1] + 0.03, -Tp[0] - 0.08);
      t.rotation.x = 0.12;
    }
    // pin + lug
    cylX(bk, 0.11, GEO.width - 0.1, pinMat, 0, 0, 0, 14);
    box(bk, 0.26, 0.4, 0.34, steelBucket, 0, GEO.g[1] - 0.04, -GEO.g[0] + 0.02);
    // anchors
    bk.add(this.tipC, this.tipL, this.tipR, this.heel, this.spill);
    this.tipC.position.set(0, Tp[1], -Tp[0]);
    this.tipL.position.set(-GEO.width / 2 + 0.1, Tp[1], -Tp[0]);
    this.tipR.position.set(GEO.width / 2 - 0.1, Tp[1], -Tp[0]);
    this.heel.position.set(0, H[1], -H[0]);
    this.spill.position.set(0, -0.2, -(Tp[0] - 0.15));
    // pin anchor sits on the bucket origin
    bk.add(this.pinK);

    // gravel in the bucket
    const sg = new THREE.SphereGeometry(1, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2);
    const sp = sg.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < sp.count; i++) {
      const x = sp.getX(i);
      const y = sp.getY(i);
      const z = sp.getZ(i);
      const n = 1 + 0.07 * Math.sin(x * 9 + z * 7) * Math.cos(z * 11 - y * 5);
      sp.setXYZ(i, x * n, y * n, z * n);
    }
    sg.computeVertexNormals();
    this.soil = new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ color: 0x8c857a, roughness: 1, flatShading: true }));
    this.soil.castShadow = true;
    this.soil.visible = false;
    bk.add(this.soil);

    // cab eye
    root.add(this.eyeAnchor, this.eyeTarget);
    this.eyeAnchor.position.set(0, 2.95, -0.1);
    this.eyeTarget.position.set(0, 2.45, -9);
  }

  /** Apply the solved linkage + hinge angle `gamma` (rad, + = left). */
  applyPose(p: Pose, gamma: number): void {
    this.front.rotation.y = gamma;
    this.armGroup.rotation.x = p.th;
    this.bucket.position.set(0, p.Ky, -p.Kf);
    this.bucket.rotation.x = p.ab;
    this.bell.position.set(0, p.Cy, -p.Cf);
    this.bell.rotation.x = p.phi;
    this.linkBar.set(p.Ef, p.Ey, p.Gf, p.Gy);
    for (const c of this.liftCyl) c.updatePlanar(GEO.S[0], GEO.S[1], p.Qf, p.Qy);
    this.tiltCyl.updatePlanar(GEO.T[0], GEO.T[1], p.Df, p.Dy);
    const pn = this.pins;
    pn.C.position.set(0, p.Cy, -p.Cf);
    pn.K.position.set(0, p.Ky, -p.Kf);
    pn.D.position.set(0, p.Dy, -p.Df);
    pn.E.position.set(0, p.Ey, -p.Ef);
    pn.G.position.set(0, p.Gy, -p.Gf);
    pn.Q.position.set(0, p.Qy, -p.Qf);
    // steering cylinders (rear-frame coordinates, horizontal)
    const c = Math.cos(gamma);
    const s = Math.sin(gamma);
    const hz = -GEO.Lr;
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const fx = side * GEO.steerF[0];
      const fz = GEO.steerF[1];
      const x = fx * c + fz * s;
      const z = -fx * s + fz * c + hz;
      const cyl = this.steerCyl[i];
      cyl.group.position.y = 0.96;
      cyl.updateHoriz(side * GEO.steerR[0], hz + GEO.steerR[1], x, z);
    }
  }

  setSoil(load: number): void {
    if (Math.abs(load - this.lastSoil) < 1e-4) return;
    this.lastSoil = load;
    if (load < 0.01) {
      this.soil.visible = false;
      return;
    }
    this.soil.visible = true;
    const k = Math.min(1.25, load / 3.0);
    const kk = Math.cbrt(k);
    this.soil.position.set(0, GEO.heel[1] + 0.02, -0.62);
    this.soil.scale.set(1.38, 0.18 + 0.62 * kk, 0.38 + 0.52 * kk);
  }

  setCabView(on: boolean): void {
    this.cabShell.visible = !on;
    this.cabInterior.visible = on;
  }

  /** Roll all wheels by travelled distances (m) of the rear / front axle. */
  spinWheels(rear: number, frontD: number): void {
    const r = GEO.wheelR;
    for (const w of this.wheelsRear) w.spin.rotation.x -= rear / r;
    for (const w of this.wheelsFront) w.spin.rotation.x -= frontD / r;
  }

  /** Beacon pulse (call per frame). */
  setBeacon(t: number): void {
    (this.beacon.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.4 + 0.8 * (0.5 + 0.5 * Math.sin(t * 6));
  }
}

