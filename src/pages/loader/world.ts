import * as THREE from 'three';
import { darkPaint, steel, glass } from '../../core/materials';

/**
 * Dump truck, soil/gravel particles, dust and sky dome (copied from the excavator page and adapted).
 * Scene frames: forward = -Z, up = +Y, right = +X.
 */

export function addMesh(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, shadow = true): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = shadow;
  parent.add(m);
  return m;
}
export const box = (p: THREE.Object3D, w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh =>
  addMesh(p, new THREE.BoxGeometry(w, h, d), mat, x, y, z);

/** Cylinder whose axis is X. */
export const cylX = (p: THREE.Object3D, r: number, len: number, mat: THREE.Material, x = 0, y = 0, z = 0, seg = 20): THREE.Mesh =>
  addMesh(p, new THREE.CylinderGeometry(r, r, len, seg).rotateZ(Math.PI / 2), mat, x, y, z);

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
  private readonly wsBuf = new Float32Array(3 * 256);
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
    const ws = this.wsBuf;
    let n = 0;
    let wsum = 0;
    for (let k = Math.max(0, Math.floor(lz - R)); k <= Math.min(NZ, Math.ceil(lz + R)); k++) {
      for (let i = Math.max(0, Math.floor(lx - R)); i <= Math.min(NX, Math.ceil(lx + R)); i++) {
        const d2 = (((i - lx) * 2.6) / NX) ** 2 + ((k - lz) * C) ** 2;
        const w = Math.exp(-d2 / 0.12);
        ws[n * 3] = i;
        ws[n * 3 + 1] = k;
        ws[n * 3 + 2] = w;
        n++;
        wsum += w;
      }
    }
    if (wsum <= 0) return;
    const area = (2.6 / NX) * C;
    for (let q = 0; q < n; q++) this.hf[ws[q * 3 + 1] * (NX + 1) + ws[q * 3]] += (vol * (ws[q * 3 + 2] / wsum)) / area;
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
      // grey gravel, lighter on top
      Cc[q * 3] = (0.2 + 0.08 * t) * noise;
      Cc[q * 3 + 1] = (0.19 + 0.075 * t) * noise;
      Cc[q * 3 + 2] = (0.175 + 0.07 * t) * noise;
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
    const geo = new THREE.DodecahedronGeometry(0.17, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x8a8379, roughness: 1, flatShading: true });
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
      const m = new THREE.SpriteMaterial({ map: tex, color: 0x9a948a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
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

