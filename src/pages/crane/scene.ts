import * as THREE from 'three';
import { yellowPaint, darkPaint, steel, glass, castIron } from '../../core/materials';
import { disposeObject3D } from '../../core/Viewer';
import { addLabel, type Label } from '../../core/labels';
import {
  BUILDING, ZONE, MAST_H, R_MIN, R_MAX, HOOK_MASS, ratedLoad, TROLLEY_Y, JIB_LEN, COUNTER_LEN, HOOK_SEAT, RING_UP, LOAD_SPECS,
  CraneSim, Load, type LoadSpec,
} from './sim';

const ROPE_SEGS = 8;
export const SKY_HORIZON = 0x2a3540;
export const SKY_ZENITH = 0x0d1013;

// ---------------------------------------------------------------- truss builder
/** Collects thin members and bakes them into one InstancedMesh (unit cylinder scaled per member). */
class Truss {
  private readonly data: number[] = [];
  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number): void {
    this.data.push(ax, ay, az, bx, by, bz, r);
  }
  build(mat: THREE.Material): THREE.InstancedMesh {
    const n = this.data.length / 7;
    const geo = new THREE.CylinderGeometry(1, 1, 1, 5, 1);
    const mesh = new THREE.InstancedMesh(geo, mat, n);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < n; i++) {
      const o = i * 7;
      a.set(this.data[o], this.data[o + 1], this.data[o + 2]);
      b.set(this.data[o + 3], this.data[o + 4], this.data[o + 5]);
      dir.subVectors(b, a);
      const len = dir.length();
      dir.multiplyScalar(1 / (len || 1));
      q.setFromUnitVectors(up, dir);
      a.add(b).multiplyScalar(0.5);
      const r = this.data[o + 6];
      s.set(r, len, r);
      m.compose(a, q, s);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
}

function addMast(t: Truss, y0: number, y1: number, w: number): void {
  const hw = w / 2;
  const cs: Array<[number, number]> = [[-hw, -hw], [hw, -hw], [hw, hw], [-hw, hw]];
  for (const [x, z] of cs) t.add(x, y0, z, x, y1, z, 0.1);
  const bays = Math.round((y1 - y0) / w);
  const bh = (y1 - y0) / bays;
  for (let k = 0; k <= bays; k++) {
    const y = y0 + k * bh;
    for (let c = 0; c < 4; c++) {
      const [x1, z1] = cs[c];
      const [x2, z2] = cs[(c + 1) % 4];
      t.add(x1, y, z1, x2, y, z2, 0.05);
      if (k < bays) {
        t.add(x1, y, z1, x2, y + bh, z2, 0.045);
        t.add(x2, y, z2, x1, y + bh, z1, 0.045);
      }
    }
  }
}

/** Triangular-section horizontal truss along X. */
function addBoom(t: Truss, x0: number, x1: number, yb: number, yt: number, hw: number, bay: number): void {
  t.add(x0, yb, -hw, x1, yb, -hw, 0.1);
  t.add(x0, yb, hw, x1, yb, hw, 0.1);
  t.add(x0, yt, 0, x1, yt, 0, 0.1);
  const n = Math.max(1, Math.round((x1 - x0) / bay));
  const dx = (x1 - x0) / n;
  for (let i = 0; i <= n; i++) {
    const x = x0 + i * dx;
    t.add(x, yb, -hw, x, yb, hw, 0.045);
    t.add(x, yb, -hw, x, yt, 0, 0.045);
    t.add(x, yb, hw, x, yt, 0, 0.045);
    if (i < n) {
      const xn = x + dx;
      const flip = i % 2 === 0;
      for (const z of [-hw, hw]) {
        if (flip) t.add(x, yb, z, xn, yt, 0, 0.04);
        else t.add(x, yt, 0, xn, yb, z, 0.04);
      }
      if (flip) t.add(x, yb, -hw, xn, yb, hw, 0.035);
      else t.add(x, yb, hw, xn, yb, -hw, 0.035);
    }
  }
}

function addApex(t: Truss, h: number, hw: number): void {
  const cs: Array<[number, number]> = [[-hw, -hw], [hw, -hw], [hw, hw], [-hw, hw]];
  for (const [x, z] of cs) t.add(x, 0, z, 0, h, 0, 0.1);
  const levels = 4;
  for (let k = 0; k < levels; k++) {
    const y0 = (h * k) / levels;
    const y1 = (h * (k + 1)) / levels;
    const s0 = 1 - y0 / h;
    const s1 = 1 - y1 / h;
    for (let c = 0; c < 4; c++) {
      const [ax, az] = cs[c];
      const [bx, bz] = cs[(c + 1) % 4];
      if (k > 0) t.add(ax * s0, y0, az * s0, bx * s0, y0, bz * s0, 0.045);
      if (k < levels - 1) {
        t.add(ax * s0, y0, az * s0, bx * s1, y1, bz * s1, 0.04);
        t.add(bx * s0, y0, bz * s0, ax * s1, y1, az * s1, 0.04);
      }
    }
  }
}

// ---------------------------------------------------------------- helpers
function box(w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0, shadow = true): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = true;
  return m;
}
function cyl(rt: number, rb: number, h: number, mat: THREE.Material, x = 0, y = 0, z = 0, seg = 16): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}
const std = (color: number, rough = 0.85, metal = 0.05, o: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...o });

const UP = new THREE.Vector3(0, 1, 0);

// ---------------------------------------------------------------- crane model
/** Largest radius where load / ratedLoad(r) <= u (same rule as the LMI), clamped to the jib range. */
function radiusForUtil(load: number, u: number): number {
  if (ratedLoad(R_MAX) * u >= load) return R_MAX;
  if (ratedLoad(R_MIN) * u <= load) return R_MIN;
  let lo = R_MIN;
  let hi = R_MAX;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (ratedLoad(mid) * u >= load) lo = mid;
    else hi = mid;
  }
  return lo;
}

export class CraneScene {
  readonly root = new THREE.Group();
  readonly slew = new THREE.Group();
  readonly cab = new THREE.Group();
  readonly trolley = new THREE.Group();
  readonly hook = new THREE.Group();
  readonly loadGroups: THREE.Group[] = [];
  private readonly ringMats: THREE.MeshStandardMaterial[] = [];
  private readonly ropes: THREE.Mesh[][] = [];
  private readonly c = new THREE.Vector3();
  private readonly p0 = new THREE.Vector3();
  private readonly zoneMat: THREE.MeshBasicMaterial;
  private readonly zoneRim: THREE.MeshBasicMaterial;
  private readonly beacon: THREE.MeshStandardMaterial;
  private readonly ropeMat = std(0x14181b, 0.6, 0.6);
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly q2 = new THREE.Quaternion();
  private readonly allowGroup = new THREE.Group();
  private readonly allowFloor: THREE.Mesh;
  private readonly allowRoof: THREE.LineLoop;
  private readonly allowMat = new THREE.MeshBasicMaterial({ color: 0x7bd389, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide });
  private readonly allowLineMat = new THREE.LineDashedMaterial({ color: 0x7bd389, dashSize: 0.8, gapSize: 0.6, transparent: true, opacity: 0.8 });
  private readonly allowLabel: Label;
  private allowR = -1;
  private allowLevel = -1;
  private readonly ends = [new THREE.Vector3(), new THREE.Vector3()];

  constructor() {
    const yel = yellowPaint();
    const drk = darkPaint();
    const stl = steel();
    const iron = castIron();
    const concrete = std(0x8a8f92, 0.95, 0);
    const gl = glass();

    // ------------------------------------------------ ground & site
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(320, 320), std(0x1c2428, 1, 0));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    const grid = new THREE.GridHelper(320, 160, 0x2a3a42, 0x1f2a30);
    grid.position.y = 0.02;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.55;
    const pad = new THREE.Mesh(new THREE.CircleGeometry(11, 48), std(0x2c363b, 1, 0));
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.03;
    pad.receiveShadow = true;
    this.root.add(ground, grid, pad, this.buildSky());

    // ------------------------------------------------ foundation + mast
    const found = box(7, 1.2, 7, concrete, 0, 0.6, 0);
    this.root.add(found);
    for (const [x, z] of [[-3.1, -3.1], [3.1, -3.1], [3.1, 3.1], [-3.1, 3.1]]) this.root.add(box(1.2, 1.1, 1.2, std(0x777d80, 0.95, 0), x, 1.75, z));
    const mastT = new Truss();
    addMast(mastT, 1.2, MAST_H - 0.3, 2.4);
    const mast = mastT.build(yel);
    this.root.add(mast);
    // mast ladder + platforms
    const ladder = new Truss();
    ladder.add(1.3, 1.2, 0, 1.3, MAST_H - 0.3, 0, 0.03);
    ladder.add(1.5, 1.2, 0, 1.5, MAST_H - 0.3, 0, 0.03);
    this.root.add(ladder.build(iron));

    // ------------------------------------------------ slewing group
    this.slew.position.y = MAST_H;
    this.root.add(this.slew);
    this.slew.add(cyl(1.9, 2.0, 0.7, drk, 0, 0.05, 0, 28));
    this.slew.add(box(3.4, 0.3, 3.4, drk, 0, 0.4, 0));

    // jib, counter-jib, apex
    const jt = new Truss();
    addBoom(jt, 0.5, JIB_LEN, 1.0, 2.7, 0.85, 2.0);
    addBoom(jt, -COUNTER_LEN, -0.5, 1.0, 2.2, 0.85, 1.9);
    addApex(jt, 11, 0.95);
    const jibMesh = jt.build(yel);
    jibMesh.position.y = 0;
    this.slew.add(jibMesh);
    // walkway deck on counter-jib
    this.slew.add(box(COUNTER_LEN, 0.08, 1.6, drk, -COUNTER_LEN / 2, 1.06, 0));

    // pendants (steel tie lines)
    const pt = new Truss();
    pt.add(0, 10.8, 0, 22, 2.7, 0, 0.06);
    pt.add(0, 10.8, 0, 47, 2.7, 0, 0.06);
    pt.add(0, 10.8, 0, -12.5, 2.2, 0, 0.07);
    pt.add(0, 10.8, 0, -3, 2.2, 0, 0.05);
    this.slew.add(pt.build(iron));
    // apex cap + beacon
    this.slew.add(cyl(0.2, 0.3, 0.5, drk, 0, 11.1, 0, 12));
    this.beacon = new THREE.MeshStandardMaterial({ color: 0x401010, emissive: new THREE.Color(0xff2a1a), emissiveIntensity: 1.2, roughness: 0.4 });
    const bm = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 10), this.beacon);
    bm.position.set(0, 11.6, 0);
    this.slew.add(bm);

    // counterweight blocks + machinery house
    const cwMat = std(0x6f7679, 0.95, 0);
    for (let i = 0; i < 5; i++) this.slew.add(box(1.2, 1.5, 1.6, cwMat, -14.2 + i * 1.3, 0.2, 0));
    this.slew.add(box(1.1, 0.2, 1.7, drk, -14.9, 1.0, 0));
    const house = box(3.2, 1.7, 2.0, yel, -5.6, 1.95, 0);
    this.slew.add(house);
    this.slew.add(box(3.3, 0.15, 2.1, drk, -5.6, 2.85, 0));
    const drum = cyl(0.55, 0.55, 2.3, stl, -5.0, 1.95, 0, 16);
    drum.rotation.x = Math.PI / 2;
    this.slew.add(drum);

    // operator cab (beside the jib root)
    this.cab.position.set(1.8, 0.3, 2.35);
    this.cab.add(box(1.9, 2.0, 1.7, yel, 0, 0.7, 0));
    this.cab.add(box(0.06, 1.2, 1.4, gl, 0.96, 0.95, 0));
    this.cab.add(box(1.5, 1.2, 0.06, gl, 0, 0.95, 0.86));
    this.cab.add(box(1.5, 1.2, 0.06, gl, 0, 0.95, -0.86));
    this.cab.add(box(2.1, 0.12, 1.9, drk, 0, 1.75, 0));
    this.cab.add(box(2.1, 0.2, 1.9, drk, 0, -0.35, 0));
    this.slew.add(this.cab);
    this.slew.add(box(0.2, 0.2, 1.7, drk, 1.8, 0.3, 1.55));

    // trolley
    this.trolley.add(box(1.5, 0.5, 2.0, drk, 0, 0.6, 0));
    for (const z of [-0.95, 0.95]) {
      const w = cyl(0.28, 0.28, 0.12, stl, 0, 0.95, z, 14);
      w.rotation.x = Math.PI / 2;
      this.trolley.add(w);
    }
    for (const z of [-0.35, 0.35]) {
      const s = cyl(0.22, 0.22, 0.1, stl, 0, 0.35, z, 14);
      s.rotation.x = Math.PI / 2;
      this.trolley.add(s);
    }
    this.trolley.position.set(12, 0, 0);
    this.slew.add(this.trolley);

    // ------------------------------------------------ hook block + ropes
    this.hook.add(box(0.9, 0.55, 0.9, yel, 0, 0.05, 0));
    this.hook.add(box(0.95, 0.12, 0.95, drk, 0, 0.35, 0));
    for (const z of [-0.35, 0.35]) {
      const s = cyl(0.2, 0.2, 0.08, stl, 0, 0.0, z * 1.3, 14);
      s.rotation.x = Math.PI / 2;
      this.hook.add(s);
    }
    this.hook.add(cyl(0.07, 0.07, 0.32, stl, 0, -0.34, 0, 8));
    const hookGeo = new THREE.TorusGeometry(0.3, 0.075, 8, 22, Math.PI * 1.5);
    const hk = new THREE.Mesh(hookGeo, stl);
    hk.position.set(0, -0.55, 0);
    hk.rotation.z = Math.PI * 0.75 + Math.PI / 2;
    hk.castShadow = true;
    this.hook.add(hk);
    this.hook.add(box(0.1, 0.12, 0.1, drk, 0, -0.05, 0));
    const ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 6, 1);
    for (let i = 0; i < 2; i++) {
      const segs: THREE.Mesh[] = [];
      for (let k = 0; k < ROPE_SEGS; k++) {
        const r = new THREE.Mesh(ropeGeo, this.ropeMat);
        r.castShadow = true;
        r.frustumCulled = false;
        segs.push(r);
        this.root.add(r);
      }
      this.ropes.push(segs);
    }
    this.root.add(this.hook);

    // ------------------------------------------------ building
    this.root.add(this.buildBuilding(concrete));
    const zone = new THREE.Group();
    this.zoneMat = new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.5, depthWrite: false });
    const zp = new THREE.Mesh(new THREE.PlaneGeometry(ZONE.hx * 2, ZONE.hz * 2), this.zoneMat);
    zp.rotation.x = -Math.PI / 2;
    zone.add(zp);
    this.zoneRim = new THREE.MeshBasicMaterial({ color: 0xffa04f });
    const rimT = 0.18;
    zone.add(box(ZONE.hx * 2, 0.04, rimT, this.zoneRim, 0, 0.02, ZONE.hz, false));
    zone.add(box(ZONE.hx * 2, 0.04, rimT, this.zoneRim, 0, 0.02, -ZONE.hz, false));
    zone.add(box(rimT, 0.04, ZONE.hz * 2, this.zoneRim, ZONE.hx, 0.02, 0, false));
    zone.add(box(rimT, 0.04, ZONE.hz * 2, this.zoneRim, -ZONE.hx, 0.02, 0, false));
    zone.position.set(ZONE.cx, BUILDING.roof + 0.03, ZONE.cz);
    addLabel(zone, '', '옥상 목표 구역', new THREE.Vector3(0, 0.3, 0), { leader: { dx: 0, dy: -34 } });
    this.root.add(zone);

    // ------------------------------------------------ allowed-radius ring (shown only while a load is hooked)
    this.allowFloor = new THREE.Mesh(new THREE.BufferGeometry(), this.allowMat);
    this.allowFloor.rotation.x = -Math.PI / 2;
    this.allowFloor.position.y = 0.06;
    this.allowFloor.renderOrder = 2;
    this.allowRoof = new THREE.LineLoop(new THREE.BufferGeometry(), this.allowLineMat);
    this.allowRoof.position.y = BUILDING.roof + 0.05;
    this.allowGroup.add(this.allowFloor, this.allowRoof);
    this.allowGroup.visible = false;
    this.allowLabel = addLabel(this.allowGroup, '', '', new THREE.Vector3(0, 0.3, 0), { leader: { dx: 0, dy: -40 } });
    this.allowLabel.setVisible(false);
    this.root.add(this.allowGroup);

    // ------------------------------------------------ loads
    for (const spec of LOAD_SPECS) {
      const g = this.buildLoad(spec);
      this.loadGroups.push(g);
      addLabel(g, '', `${spec.name} · ${spec.mass.toFixed(1)} t`, new THREE.Vector3(0, spec.hy + RING_UP + 0.6, 0), { leader: { dx: 30, dy: -26 } });
      this.root.add(g);
    }

    this.buildSiteProps(concrete);
  }

  // ------------------------------------------------ building
  private buildBuilding(concrete: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    const B = BUILDING;
    const w = B.x1 - B.x0;
    const d = B.z1 - B.z0;
    const cx = (B.x0 + B.x1) / 2;
    const cz = (B.z0 + B.z1) / 2;
    const slabMat = std(0x9a9fa2, 0.95, 0);
    const floors = [4.5, 9, 13.5, B.roof];
    // slabs
    for (const y of floors) g.add(box(w, 0.4, d, slabMat, cx, y - 0.2, cz));
    // foundation
    g.add(box(w + 1, 0.3, d + 1, std(0x6d7376, 1, 0), cx, 0.15, cz));
    // columns (instanced)
    const cols: Array<[number, number]> = [];
    for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) cols.push([B.x0 + 0.6 + i * ((w - 1.2) / 4), B.z0 + 0.6 + j * ((d - 1.2) / 2)]);
    const colGeo = new THREE.BoxGeometry(0.6, 1, 0.6);
    const colMesh = new THREE.InstancedMesh(colGeo, concrete, cols.length * 4);
    const m = new THREE.Matrix4();
    let n = 0;
    const tops = [4.5 - 0.4, 9 - 0.4, 13.5 - 0.4, B.roof - 0.4];
    let yPrev = 0.3;
    for (const t of tops) {
      for (const [x, z] of cols) {
        m.compose(new THREE.Vector3(x, (yPrev + t) / 2, z), new THREE.Quaternion(), new THREE.Vector3(1, t - yPrev, 1));
        colMesh.setMatrixAt(n++, m);
      }
      yPrev = t + 0.4;
    }
    colMesh.castShadow = true;
    colMesh.receiveShadow = true;
    g.add(colMesh);
    // stair core
    g.add(box(3.2, B.roof - 0.4, 3.2, std(0x858b8e, 0.95, 0), B.x1 - 2, (B.roof - 0.4) / 2 + 0.3, B.z0 + 2));
    // rebar stubs on roof perimeter columns
    const rebar = new Truss();
    for (const [x, z] of cols) {
      const edge = x < B.x0 + 1 || x > B.x1 - 1 || z < B.z0 + 1 || z > B.z1 - 1;
      if (!edge) continue;
      for (const [ox, oz] of [[-0.18, -0.18], [0.18, -0.18], [0.18, 0.18], [-0.18, 0.18]]) rebar.add(x + ox, B.roof, z + oz, x + ox, B.roof + 1.6, z + oz, 0.025);
    }
    g.add(rebar.build(std(0x5a3a2a, 0.7, 0.5)));
    // roof edge railing
    const rail = new Truss();
    const rh = 1.1;
    const pts: Array<[number, number]> = [[B.x0 + 0.1, B.z0 + 0.1], [B.x1 - 0.1, B.z0 + 0.1], [B.x1 - 0.1, B.z1 - 0.1], [B.x0 + 0.1, B.z1 - 0.1]];
    for (let i = 0; i < 4; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[(i + 1) % 4];
      const len = Math.hypot(bx - ax, bz - az);
      const k = Math.round(len / 2);
      for (let s = 0; s <= k; s++) {
        const x = ax + ((bx - ax) * s) / k;
        const z = az + ((bz - az) * s) / k;
        rail.add(x, B.roof, z, x, B.roof + rh, z, 0.04);
      }
      rail.add(ax, B.roof + rh, az, bx, B.roof + rh, bz, 0.04);
      rail.add(ax, B.roof + rh * 0.55, az, bx, B.roof + rh * 0.55, bz, 0.035);
    }
    g.add(rail.build(std(0xff7a1a, 0.6, 0.2)));
    // safety net on lower floors (translucent)
    const net = box(w, 1.2, d, new THREE.MeshStandardMaterial({ color: 0x3a8a4a, transparent: true, opacity: 0.18, roughness: 1, depthWrite: false }), cx, 4.5 + 0.6, cz, false);
    g.add(net);
    // beacon pole at zone corner
    g.add(cyl(0.05, 0.05, 3, std(0xff7a1a), ZONE.cx + ZONE.hx, B.roof + 1.5, ZONE.cz + ZONE.hz, 6));
    return g;
  }

  // ------------------------------------------------ load meshes
  private buildLoad(spec: LoadSpec): THREE.Group {
    const g = new THREE.Group();
    const { hx, hy, hz } = spec;
    const ringMat = new THREE.MeshStandardMaterial({ color: 0xffc21a, roughness: 0.4, metalness: 0.6, emissive: new THREE.Color(0xff7a1a), emissiveIntensity: 0 });
    this.ringMats.push(ringMat);
    if (spec.id === 'beam') {
      const sMat = std(0xb9c2c8, 0.4, 0.8);
      const bw = 0.45;
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 2; j++) {
          const x0 = 0;
          const y = -hy + 0.225 + j * 0.45;
          const z = (i - 1) * 0.45;
          g.add(box(hx * 2, 0.05, bw - 0.02, sMat, x0, y - 0.19, z));
          g.add(box(hx * 2, 0.05, bw - 0.02, sMat, x0, y + 0.19, z));
          g.add(box(hx * 2, 0.34, 0.05, sMat, x0, y, z));
        }
      const strap = std(0xe0a000, 0.8, 0);
      for (const x of [-1.6, 1.6]) g.add(box(0.14, hy * 2 + 0.04, hz * 2 + 0.04, strap, x, 0, 0));
    } else if (spec.id === 'container') {
      const cMat = std(0x2f6d92, 0.55, 0.3);
      g.add(box(hx * 2, hy * 2, hz * 2, cMat, 0, 0, 0));
      const ribs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.1, hy * 2 - 0.3, 0.07), cMat, 2 * 28);
      const m = new THREE.Matrix4();
      let k = 0;
      for (const sd of [-1, 1])
        for (let i = 0; i < 28; i++) {
          m.makeTranslation(-hx + 0.3 + i * ((hx * 2 - 0.6) / 27), 0, sd * (hz + 0.03));
          ribs.setMatrixAt(k++, m);
        }
      ribs.castShadow = true;
      g.add(ribs);
      const frame = std(0x244f69, 0.5, 0.5);
      for (const x of [-hx, hx]) for (const z of [-hz, hz]) g.add(box(0.2, hy * 2 + 0.04, 0.2, frame, x, 0, z));
      g.add(box(hx * 2 + 0.04, 0.18, 0.2, frame, 0, hy, hz));
      g.add(box(hx * 2 + 0.04, 0.18, 0.2, frame, 0, hy, -hz));
      g.add(box(0.06, hy * 2 - 0.3, hz * 2 - 0.3, std(0x1f4259, 0.6, 0.3), hx + 0.03, 0, 0));
    } else {
      const frameMat = yellowPaint();
      const hop = cyl(hx, 0.3, hy * 2 - 0.3, std(0x8d9396, 0.95, 0), 0, -0.15, 0, 20);
      g.add(hop);
      g.add(cyl(hx + 0.06, hx + 0.06, 0.18, std(0x666c70, 0.7, 0.5), 0, hy - 0.2, 0, 20));
      g.add(cyl(0.34, 0.3, 0.25, frameMat, 0, -hy + 0.1, 0, 12));
      for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) g.add(box(0.07, 0.07, hx * 1.1, frameMat, Math.cos(a) * hx * 0.5, hy - 0.2, Math.sin(a) * hx * 0.5));
    }
    // lifting ring: pad plate + vertical torus
    g.add(box(0.5, 0.06, 0.5, std(0x2a2f33, 0.6, 0.6), 0, hy + 0.03, 0));
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.045, 8, 20), ringMat);
    ring.position.set(0, hy + RING_UP, 0);
    ring.castShadow = true;
    g.add(ring);
    g.add(cyl(0.04, 0.04, RING_UP - 0.1, ringMat, 0, hy + 0.1, 0, 6));
    return g;
  }

  // ------------------------------------------------ props, fences
  private buildSiteProps(concrete: THREE.Material): void {
    const R = 46;
    const step = 3.4;
    const m = new THREE.Matrix4();
    const posts: THREE.Vector3[] = [];
    const panels: Array<{ p: THREE.Vector3; ry: number }> = [];
    for (let s = -R; s < R; s += step) {
      panels.push({ p: new THREE.Vector3(s + step / 2, 0.9, -R), ry: 0 }, { p: new THREE.Vector3(s + step / 2, 0.9, R), ry: 0 });
      panels.push({ p: new THREE.Vector3(-R, 0.9, s + step / 2), ry: Math.PI / 2 }, { p: new THREE.Vector3(R, 0.9, s + step / 2), ry: Math.PI / 2 });
      posts.push(new THREE.Vector3(s, 1, -R), new THREE.Vector3(s, 1, R), new THREE.Vector3(-R, 1, s), new THREE.Vector3(R, 1, s));
    }
    const postMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.1, 2, 0.1), std(0x4a565d, 0.6, 0.6), posts.length);
    posts.forEach((p, i) => postMesh.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
    const panelMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(step - 0.1, 1.5, 0.04),
      new THREE.MeshStandardMaterial({ color: 0x3a4850, roughness: 0.7, metalness: 0.4, transparent: true, opacity: 0.6 }),
      panels.length,
    );
    const railMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(step - 0.1, 0.1, 0.07), std(0xff7a1a, 0.6, 0.2), panels.length);
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const pp = new THREE.Vector3();
    panels.forEach((s, i) => {
      q.setFromAxisAngle(UP, s.ry);
      m.compose(s.p, q, one);
      panelMesh.setMatrixAt(i, m);
      pp.copy(s.p);
      pp.y = 1.7;
      m.compose(pp, q, one);
      railMesh.setMatrixAt(i, m);
    });
    for (const mesh of [postMesh, panelMesh, railMesh]) {
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      this.root.add(mesh);
    }

    // site cabin
    const cabin = new THREE.Group();
    cabin.add(box(6, 2.6, 2.5, std(0xd8dde0, 0.7, 0.2), 0, 1.4, 0));
    cabin.add(box(6.1, 0.2, 2.6, std(0x30383d), 0, 2.8, 0));
    for (const x of [-1.8, 0, 1.8]) cabin.add(box(1.0, 0.8, 0.05, glass(), x, 1.7, 1.27));
    cabin.add(box(0.9, 1.9, 0.06, std(0x3a4850), 2.4, 1.1, 1.27));
    cabin.position.set(-34, 0, -8);
    this.root.add(cabin);

    // barrels
    const barrelMat = std(0xc0392b, 0.5, 0.4);
    const bar = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.3, 0.3, 0.9, 14), barrelMat, 5);
    [[0, 0], [0.7, 0.1], [0.3, 0.75], [-0.5, 0.6], [1.3, 0.8]].forEach(([x, z], i) => bar.setMatrixAt(i, m.makeTranslation(-12 + x, 0.45, -30 + z)));
    bar.castShadow = true;
    this.root.add(bar);

    // cones
    const cones = new THREE.InstancedMesh(new THREE.ConeGeometry(0.22, 0.6, 10), std(0xff7a1a, 0.6, 0), 9);
    for (let i = 0; i < 9; i++) cones.setMatrixAt(i, m.makeTranslation(-8 + i * 1.8, 0.3, 20 + Math.sin(i * 1.7) * 0.4));
    cones.castShadow = true;
    this.root.add(cones);

    // pallets of bricks
    for (let i = 0; i < 3; i++) {
      this.root.add(box(1.4, 0.15, 1.2, std(0x8a6a3f, 0.9, 0), 30 + i * 1.8, 0.075, 22));
      this.root.add(box(1.3, 1.0, 1.1, std(0xa04a32, 0.9, 0), 30 + i * 1.8, 0.65, 22));
    }
    // rebar rack + pipes
    for (let i = 0; i < 6; i++) {
      const p = cyl(0.12, 0.12, 6, std(0x6d7376, 0.5, 0.7), 0, 0, 0, 10);
      p.rotation.z = Math.PI / 2;
      p.position.set(-30, 0.15 + Math.floor(i / 3) * 0.24, 22 + (i % 3) * 0.26 - (Math.floor(i / 3) ? 0.13 : 0));
      this.root.add(p);
    }
    // light tower
    this.root.add(cyl(0.1, 0.14, 7, std(0x4a565d, 0.5, 0.6), 36, 3.5, 14, 8));
    const lamp = box(1.4, 0.5, 0.3, std(0x222222), 36, 7.1, 14);
    this.root.add(lamp);
    this.root.add(box(1.2, 0.35, 0.05, new THREE.MeshBasicMaterial({ color: 0xfff1c9 }), 36, 7.1, 14.17, false));
    // sand / gravel piles
    for (const [x, z, s] of [[-36, 26, 3], [38, -30, 2.4]] as const) {
      const pile = new THREE.Mesh(new THREE.ConeGeometry(s, s * 0.7, 16), std(0x7a6f5a, 1, 0));
      pile.position.set(x, s * 0.35, z);
      pile.castShadow = true;
      pile.receiveShadow = true;
      this.root.add(pile);
    }
    void concrete;
  }

  /** Gradient sky dome (horizon warm grey-blue to dark zenith) plus faint low-poly city silhouettes. */
  private buildSky(): THREE.Group {
    const g = new THREE.Group();
    const R = 600;
    const geo = new THREE.SphereGeometry(R, 32, 24);
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const hor = new THREE.Color(SKY_HORIZON);
    const mid = new THREE.Color(0x1a2128);
    const top = new THREE.Color(SKY_ZENITH);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const t = Math.max(0, pos.getY(i) / R);
      if (t < 0.45) c.copy(hor).lerp(mid, Math.pow(t / 0.45, 0.7));
      else c.copy(mid).lerp(top, Math.min(1, (t - 0.45) / 0.55));
      col.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const dome = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
    dome.renderOrder = -10;
    dome.frustumCulled = false;
    g.add(dome);
    // distant skyline: deterministic pseudo-random boxes on a ring
    const n = 90;
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const city = new THREE.InstancedMesh(boxGeo, new THREE.MeshBasicMaterial({ color: 0x222c35, fog: false }), n);
    const m = new THREE.Matrix4();
    let seed = 7;
    const rnd = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rnd() * 0.05;
      const rad = 380 + rnd() * 80;
      const w = 14 + rnd() * 26;
      const hh = 6 + Math.pow(rnd(), 2.2) * 40;
      m.compose(new THREE.Vector3(Math.cos(a) * rad, hh / 2 - 2, Math.sin(a) * rad), new THREE.Quaternion().setFromAxisAngle(UP, -a), new THREE.Vector3(w, hh, 8 + rnd() * 16));
      city.setMatrixAt(i, m);
    }
    city.frustumCulled = false;
    g.add(city);
    return g;
  }

  // ------------------------------------------------ per-frame
  private setCyl(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3): void {
    const d = this.dir.subVectors(b, a);
    const len = d.length();
    mesh.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    this.q.setFromUnitVectors(UP, d.multiplyScalar(1 / (len || 1)));
    mesh.quaternion.copy(this.q);
    mesh.scale.set(1, len, 1);
  }

  private updateAllowRing(sim: CraneSim): void {
    const att = sim.attachedLoad;
    const on = !!att;
    if (this.allowGroup.visible !== on) {
      this.allowGroup.visible = on;
      this.allowLabel.setVisible(on);
    }
    if (!att) return;
    const load = att.spec.mass + HOOK_MASS; // same mass the LMI uses (lmi.load)
    const rAllow = radiusForUtil(load, 1);
    const rWarn = radiusForUtil(load, 0.9);
    if (Math.abs(rAllow - this.allowR) > 0.005) {
      this.allowR = rAllow;
      this.allowFloor.geometry.dispose();
      this.allowFloor.geometry = new THREE.RingGeometry(Math.max(0.1, rAllow - 0.25), rAllow + 0.25, 128);
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 128; i++) {
        const a = (i / 128) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * rAllow, 0, Math.sin(a) * rAllow));
      }
      this.allowRoof.geometry.dispose();
      this.allowRoof.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      this.allowRoof.computeLineDistances();
      this.allowGroup.children.forEach((c) => { if ((c as { isCSS2DObject?: boolean }).isCSS2DObject) c.position.set(rAllow, 0.3, 0); });
      this.allowLabel.setText(`허용 반경 ${rAllow.toFixed(1)} m`);
    }
    const lv = sim.r < rWarn ? 0 : sim.r < rAllow ? 1 : 2;
    if (lv !== this.allowLevel) {
      this.allowLevel = lv;
      const col = lv === 0 ? 0x7bd389 : lv === 1 ? 0xffb547 : 0xff4d2e;
      this.allowMat.color.setHex(col);
      this.allowLineMat.color.setHex(col);
    }
  }

  update(sim: CraneSim, t: number, cabHidden: boolean, candidate: number): void {
    this.slew.rotation.y = sim.theta;
    this.trolley.position.x = sim.r;
    this.cab.visible = !cabHidden;
    // hook block: tilt toward trolley, yaw with jib
    this.hook.position.copy(sim.P);
    this.a.copy(sim.T).sub(sim.P).normalize();
    this.q.setFromUnitVectors(UP, this.a);
    this.q2.setFromAxisAngle(UP, sim.theta);
    this.hook.quaternion.copy(this.q).multiply(this.q2);
    this.hook.updateMatrix();
    this.hook.matrixWorld.copy(this.hook.matrix);
    const s = Math.sin(sim.theta);
    const c = Math.cos(sim.theta);
    for (let i = 0; i < 2; i++) {
      const z = i === 0 ? -0.35 : 0.35;
      // trolley end: perpendicular to jib is (sinθ, 0, cosθ)
      this.a.set(sim.T.x + s * z, sim.T.y - 0.05, sim.T.z + c * z);
      this.b.set(0, 0.32, z * 1.3).applyMatrix4(this.hook.matrixWorld);
      // slack rope (hook resting): bow sideways like a catenary, sag grows with sqrt(slack)
      const slack = sim.L - this.a.distanceTo(this.b);
      const sag = slack > 0.03 ? Math.min(1.4, 0.35 * Math.sqrt(slack * Math.max(1, sim.L)) * 0.5) : 0;
      const prev = this.p0.copy(this.a);
      for (let k = 1; k <= ROPE_SEGS; k++) {
        const u = k / ROPE_SEGS;
        this.c.lerpVectors(this.a, this.b, u);
        const bow = sag * 4 * u * (1 - u);
        // bow outward along the jib axis (cosθ, 0, -sinθ) and apart across it
        this.c.x += (c * 0.7 + s * z * 2.5) * bow;
        this.c.z += (-s * 0.7 + c * z * 2.5) * bow;
        this.setCyl(this.ropes[i][k - 1], prev, this.c);
        prev.copy(this.c);
      }
    }
    void this.ends;

    for (let i = 0; i < sim.loads.length; i++) {
      const l: Load = sim.loads[i];
      const g = this.loadGroups[i];
      g.position.set(l.pos.x + l.blend.x, l.pos.y + l.blend.y, l.pos.z + l.blend.z);
      const mat = this.ringMats[i];
      let e = 0;
      if (i === candidate) e = 1.4;
      else if (!l.attached) {
        const dx = l.ring.x - sim.P.x;
        const dz = l.ring.z - sim.P.z;
        const dy = l.ring.y - (sim.P.y - HOOK_SEAT);
        const dd = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dd < 5) e = 0.35 + 0.25 * Math.sin(t * 6);
      }
      mat.emissiveIntensity = e;
    }
    this.updateAllowRing(sim);
    this.zoneMat.opacity = 0.42 + 0.14 * Math.sin(t * 2.4);
    this.beacon.emissiveIntensity = 0.6 + 0.9 * (Math.sin(t * 4) > 0 ? 1 : 0);
  }

  dispose(): void {
    disposeObject3D(this.root);
  }
}

export { TROLLEY_Y };
