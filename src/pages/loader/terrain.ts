import * as THREE from 'three';

/**
 * 60 x 60 m heightmap terrain with vertex colours (copied from the excavator page and adapted: gravel pile).
 * Digging lowers the surface; deposited material raises it (with simple angle-of-repose relaxation).
 * Only the dirty rectangle of normals / colours is recomputed each frame.
 */
export const TERRAIN_SIZE = 60;
const N = 256; // segments per side
const W = N + 1;
const CS = TERRAIN_SIZE / N;
const HALF = TERRAIN_SIZE / 2;
const MAX_SLOPE = 0.72; // tan(~36 deg)

const hash = (x: number, y: number): number => {
  let n = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
};
const sm = (t: number): number => t * t * (3 - 2 * t);
function vnoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = sm(x - xi);
  const fy = sm(y - yi);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export class Terrain {
  readonly mesh: THREE.Mesh;
  readonly heights = new Float32Array(W * W);
  private readonly base = new Float32Array(W * W);
  private readonly dirt = new Float32Array(W * W);
  private readonly dirt0 = new Float32Array(W * W);
  private readonly grav = new Float32Array(W * W);
  private readonly grav0 = new Float32Array(W * W);
  private readonly shade = new Float32Array(W * W);
  private readonly fade = new Float32Array(W * W);
  private readonly pos: THREE.BufferAttribute;
  private readonly nor: THREE.BufferAttribute;
  private readonly col: THREE.BufferAttribute;
  private attrs: THREE.BufferAttribute[] = [];
  private readonly scratch = new Float32Array(256);
  private di0 = 1e9;
  private di1 = -1;
  private dj0 = 1e9;
  private dj1 = -1;

  private readonly cGrass = new THREE.Color(0x5f7d3b);
  private readonly cGrass2 = new THREE.Color(0x4d6a30);
  private readonly cDirt = new THREE.Color(0x8d6b46);
  private readonly cGravel = new THREE.Color(0x6e675e);
  private readonly cBg = new THREE.Color(0x2a3540);

  constructor() {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(W * W * 3);
    const nor = new Float32Array(W * W * 3);
    const col = new Float32Array(W * W * 3);
    const idx = new Uint32Array(N * N * 6);
    let k = 0;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = j * W + i;
        const b = a + 1;
        const c = a + W;
        const d = c + 1;
        idx[k++] = a; idx[k++] = c; idx[k++] = b;
        idx[k++] = b; idx[k++] = c; idx[k++] = d;
      }
    }
    for (let j = 0; j < W; j++) {
      for (let i = 0; i < W; i++) {
        const p = (j * W + i) * 3;
        pos[p] = -HALF + i * CS;
        pos[p + 2] = -HALF + j * CS;
      }
    }
    this.pos = new THREE.BufferAttribute(pos, 3);
    this.nor = new THREE.BufferAttribute(nor, 3);
    this.col = new THREE.BufferAttribute(col, 3);
    this.attrs = [this.pos, this.nor, this.col];
    this.pos.setUsage(THREE.DynamicDrawUsage);
    this.nor.setUsage(THREE.DynamicDrawUsage);
    this.col.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.pos);
    g.setAttribute('normal', this.nor);
    g.setAttribute('color', this.col);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), TERRAIN_SIZE);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-HALF, -6, -HALF), new THREE.Vector3(HALF, 8, HALF));

    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;

    this.generate();
    this.markAll();
    this.flush(true);
  }

  private generate(): void {
    for (let j = 0; j < W; j++) {
      for (let i = 0; i < W; i++) {
        const x = -HALF + i * CS;
        const z = -HALF + j * CS;
        const r = Math.hypot(x, z);
        const flat = smooth(17, 8, r);
        let h = (vnoise(x / 11 + 40, z / 11 + 7) - 0.5) * 1.5 + (vnoise(x / 3.2 + 3, z / 3.2 + 90) - 0.5) * 0.25;
        h += smooth(22, 40, r) * 0.9; // gentle bowl rim
        h *= 1 - flat;
        h += (vnoise(x * 1.7, z * 1.7) - 0.5) * 0.02 * flat;
        // gravel pile (ahead of the machine, -Z) + a low berm
        const rp = Math.hypot(x + 0.5, z + 14.5);
        h += 2.2 * smooth(5.8, 0.8, rp) * (0.92 + 0.16 * vnoise(x * 1.3, z * 1.3));
        h += 0.8 * smooth(3.2, 0.4, Math.hypot(x + 11, z + 4));
        const idx = j * W + i;
        this.heights[idx] = h;
        this.base[idx] = h;
        const dn = vnoise(x / 4 + 11, z / 4 + 5);
        const rp2 = Math.hypot(x + 0.5, z + 14.5);
        const d = Math.max(smooth(19 + dn * 4, 11 + dn * 3, r), smooth(8.5 + dn * 1.5, 5.5, rp2));
        this.dirt[idx] = d;
        this.dirt0[idx] = d;
        // gravel colour only on / right around the pile
        const gv = smooth(7.2 + dn * 1.2, 4.4 + dn * 0.8, rp2);
        this.grav[idx] = gv;
        this.grav0[idx] = gv;
        this.shade[idx] = 0.88 + 0.24 * vnoise(x * 2.3 + 5, z * 2.3 + 1);
        const e = Math.max(Math.abs(x), Math.abs(z));
        this.fade[idx] = smooth(HALF - 9, HALF - 0.5, e) * 0.97;
      }
    }
  }

  /** Restore the initial terrain (mission restart). */
  reset(): void {
    this.heights.set(this.base);
    this.dirt.set(this.dirt0);
    this.grav.set(this.grav0);
    this.markAll();
    this.flush(true);
  }

  private markAll(): void {
    this.di0 = 0; this.di1 = N; this.dj0 = 0; this.dj1 = N;
  }
  private mark(i0: number, i1: number, j0: number, j1: number): void {
    if (i0 < this.di0) this.di0 = i0;
    if (i1 > this.di1) this.di1 = i1;
    if (j0 < this.dj0) this.dj0 = j0;
    if (j1 > this.dj1) this.dj1 = j1;
  }

  /** Bilinear surface height at world (x, z). */
  heightAt(x: number, z: number): number {
    let fx = (x + HALF) / CS;
    let fz = (z + HALF) / CS;
    if (fx < 0) fx = 0; else if (fx > N - 1e-4) fx = N - 1e-4;
    if (fz < 0) fz = 0; else if (fz > N - 1e-4) fz = N - 1e-4;
    const i = fx | 0;
    const j = fz | 0;
    const tx = fx - i;
    const tz = fz - j;
    const h = this.heights;
    const a = h[j * W + i];
    const b = h[j * W + i + 1];
    const c = h[(j + 1) * W + i];
    const d = h[(j + 1) * W + i + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }

  /** Gravel weight (0..1) at world (x, z): 1 on / around the pile and where gravel was deposited. */
  gravelAt(x: number, z: number): number {
    const i = Math.min(N, Math.max(0, Math.round((x + HALF) / CS)));
    const j = Math.min(N, Math.max(0, Math.round((z + HALF) / CS)));
    return this.grav[j * W + i];
  }

  /**
   * Lower terrain around (x, z) down towards `tipY`. Returns removed volume (m3) <= maxVol.
   * `maxDrop` bounds the per-call lowering of a single vertex (m).
   */
  dig(x: number, tipY: number, z: number, radius: number, maxVol: number, maxDrop: number): number {
    const ci = (x + HALF) / CS;
    const cj = (z + HALF) / CS;
    const rc = radius / CS;
    const i0 = Math.max(1, Math.floor(ci - rc));
    const i1 = Math.min(N - 1, Math.ceil(ci + rc));
    const j0 = Math.max(1, Math.floor(cj - rc));
    const j1 = Math.min(N - 1, Math.ceil(cj + rc));
    const h = this.heights;
    const sc = this.scratch;
    let sum = 0;
    let n = 0;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(i - ci, j - cj) / rc;
        let drop = 0;
        if (d < 1) {
          drop = h[j * W + i] - tipY;
          if (drop < 0) drop = 0;
          else if (drop > maxDrop) drop = maxDrop;
          drop *= 1 - d * 0.6;
        }
        sc[n++] = drop;
        sum += drop;
      }
    }
    const vol = sum * CS * CS;
    if (vol < 1e-6) return 0;
    const k = vol > maxVol ? maxVol / vol : 1;
    n = 0;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dr = sc[n++] * k;
        if (dr > 0) {
          h[j * W + i] -= dr;
          this.dirt[j * W + i] = 1;
        }
      }
    }
    this.relax(Math.round(ci), Math.round(cj), 3);
    this.mark(i0 - 4, i1 + 4, j0 - 4, j1 + 4);
    return vol * k;
  }

  /**
   * Wide bucket cut: three overlapping stamps across the bucket width (lateral direction rx, rz, unit).
   * Returns the total removed volume (m3) <= maxVol.
   */
  digWide(x: number, z: number, rx: number, rz: number, tipY: number, maxVol: number, maxDrop: number): number {
    const part = maxVol / 3;
    let v = 0;
    for (let q = -1; q <= 1; q++) {
      v += this.dig(x + rx * q * 0.95, tipY, z + rz * q * 0.95, 0.85, part, maxDrop);
    }
    return v;
  }

  /** Pile `vol` m3 of soil around (x, z). */
  deposit(x: number, z: number, vol: number): void {
    const ci = (x + HALF) / CS;
    const cj = (z + HALF) / CS;
    const rc = 0.5 / CS;
    const i0 = Math.max(1, Math.floor(ci - rc));
    const i1 = Math.min(N - 1, Math.ceil(ci + rc));
    const j0 = Math.max(1, Math.floor(cj - rc));
    const j1 = Math.min(N - 1, Math.ceil(cj + rc));
    let wsum = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(i - ci, j - cj) / rc;
      if (d < 1) wsum += 1 - d;
    }
    if (wsum <= 0) return;
    const per = vol / (wsum * CS * CS);
    const h = this.heights;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(i - ci, j - cj) / rc;
      if (d < 1) {
        h[j * W + i] += per * (1 - d);
        this.dirt[j * W + i] = 1;
        this.grav[j * W + i] = 1;
      }
    }
    this.relax(Math.round(ci), Math.round(cj), 4);
    this.mark(i0 - 5, i1 + 5, j0 - 5, j1 + 5);
  }

  /** Thermal relaxation towards the angle of repose (volume conserving). */
  private relax(ci: number, cj: number, r: number): void {
    const i0 = Math.max(1, ci - r);
    const i1 = Math.min(N - 2, ci + r);
    const j0 = Math.max(1, cj - r);
    const j1 = Math.min(N - 2, cj + r);
    const h = this.heights;
    const lim = MAX_SLOPE * CS;
    for (let it = 0; it < 3; it++) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const a = j * W + i;
          for (let q = 0; q < 2; q++) {
            const b = q === 0 ? a + 1 : a + W;
            const diff = h[a] - h[b];
            if (diff > lim) {
              const m = (diff - lim) * 0.35;
              h[a] -= m; h[b] += m;
              this.dirt[a] = 1; this.dirt[b] = 1;
            } else if (-diff > lim) {
              const m = (-diff - lim) * 0.35;
              h[b] -= m; h[a] += m;
              this.dirt[a] = 1; this.dirt[b] = 1;
            }
          }
        }
      }
    }
  }

  /** Recompute positions / normals / colours of the dirty region and upload only that slice. */
  flush(full = false): void {
    if (this.di1 < this.di0) return;
    const i0 = Math.max(0, this.di0 - 1);
    const i1 = Math.min(N, this.di1 + 1);
    const j0 = Math.max(0, this.dj0 - 1);
    const j1 = Math.min(N, this.dj1 + 1);
    const h = this.heights;
    const P = this.pos.array as Float32Array;
    const Nn = this.nor.array as Float32Array;
    const C = this.col.array as Float32Array;
    const inv = 1 / (2 * CS);
    const g = this.cGrass;
    const g2 = this.cGrass2;
    const dc = this.cDirt;
    const bg = this.cBg;
    const gl = this.cGravel;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const idx = j * W + i;
        const p = idx * 3;
        const hc = h[idx];
        P[p + 1] = hc;
        const hl = h[j * W + (i > 0 ? i - 1 : i)];
        const hr = h[j * W + (i < N ? i + 1 : i)];
        const hu = h[(j > 0 ? j - 1 : j) * W + i];
        const hd = h[(j < N ? j + 1 : j) * W + i];
        const nx = (hl - hr) * inv;
        const nz = (hu - hd) * inv;
        const il = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
        Nn[p] = nx * il; Nn[p + 1] = il; Nn[p + 2] = nz * il;
        // colour
        const d = this.dirt[idx];
        const sh = this.shade[idx];
        const depth = hc - this.base[idx];
        let dark = 1 + (depth < 0 ? Math.max(-0.4, depth * 0.2) : Math.min(0.12, depth * 0.1));
        if (dark < 0.55) dark = 0.55;
        const gm = 0.5 + 0.5 * (sh - 0.88) / 0.24; // grass tone mix
        const gr = g.r + (g2.r - g.r) * gm;
        const gg = g.g + (g2.g - g.g) * gm;
        const gb = g.b + (g2.b - g.b) * gm;
        const gv = this.grav[idx];
        const sr = gr + (dc.r - gr) * d;
        const sg = gg + (dc.g - gg) * d;
        const sb = gb + (dc.b - gb) * d;
        // gravel: per-vertex hash noise (+-10 %) and darker on steep slopes (0.85x)
        let hs = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
        hs -= Math.floor(hs);
        const slope = Math.min(1, Math.max(0, (0.93 - il) / 0.1));
        const gmod = 1 + gv * ((hs - 0.5) * 0.2 - 0.15 * slope);
        const k = sh * dark * gmod;
        let r = (sr + (gl.r - sr) * gv) * k;
        let gC = (sg + (gl.g - sg) * gv) * k;
        let b = (sb + (gl.b - sb) * gv) * k;
        const f = this.fade[idx];
        r += (bg.r - r) * f; gC += (bg.g - gC) * f; b += (bg.b - b) * f;
        C[p] = r; C[p + 1] = gC; C[p + 2] = b;
      }
    }
    const start = (j0 * W + i0) * 3;
    const count = ((j1 * W + i1) - (j0 * W + i0) + 1) * 3;
    const at = this.attrs;
    for (let q = 0; q < 3; q++) {
      const a = at[q];
      a.clearUpdateRanges();
      if (!full) a.addUpdateRange(start, count);
      a.needsUpdate = true;
    }
    this.di0 = 1e9; this.di1 = -1; this.dj0 = 1e9; this.dj1 = -1;
  }

  get hasDirty(): boolean {
    return this.di1 >= this.di0;
  }
}
