import * as THREE from 'three';

export interface FlowOptions {
  /** Max number of particles (instances). */
  count: number;
  /** Base sphere radius in world units. */
  size?: number;
  /** 'additive' for glowing gas/fire, 'normal' for smoke. Default 'normal'. */
  blending?: 'normal' | 'additive';
  opacity?: number;
  /** Sphere tessellation (width segments); default 6 (cheap). */
  detail?: number;
}

/**
 * Generic particle system: one InstancedMesh of tiny spheres with per-instance colour.
 * Per frame: call `setParticle(i, ...)` for every live particle, then `commit()`. No allocations.
 */
export class FlowSystem {
  readonly mesh: THREE.InstancedMesh;
  readonly count: number;
  private readonly mat: THREE.MeshBasicMaterial;
  private readonly matArr: Float32Array;
  private readonly colArr: Float32Array;

  constructor(opts: FlowOptions) {
    this.count = opts.count;
    // Icosphere: a low-segment UV sphere reads as a hexagon up close; an icosphere keeps a round silhouette.
    const geo = new THREE.IcosahedronGeometry(opts.size ?? 0.01, (opts.detail ?? 6) > 8 ? 2 : 1);
    this.mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: opts.blending === 'additive' || (opts.opacity ?? 1) < 1,
      opacity: opts.opacity ?? 1,
      blending: opts.blending === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
      depthWrite: opts.blending !== 'additive' && (opts.opacity ?? 1) >= 1,
      toneMapped: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, opts.count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1)); // allocate instanceColor
    const ic = this.mesh.instanceColor as THREE.InstancedBufferAttribute;
    ic.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.matArr = this.mesh.instanceMatrix.array as Float32Array;
    this.colArr = ic.array as Float32Array;
    for (let i = 0; i < opts.count; i++) this.hide(i);
    this.commit();
  }

  /** Set particle `i` position, colour and uniform scale (relative to base size). */
  setParticle(i: number, pos: THREE.Vector3, color: THREE.Color, scale = 1): void {
    this.setParticleXYZ(i, pos.x, pos.y, pos.z, color.r, color.g, color.b, scale);
  }

  /** Allocation-free variant with raw numbers. */
  setParticleXYZ(i: number, x: number, y: number, z: number, r: number, g: number, b: number, scale = 1): void {
    const m = this.matArr;
    const o = i * 16;
    m[o] = scale; m[o + 1] = 0; m[o + 2] = 0; m[o + 3] = 0;
    m[o + 4] = 0; m[o + 5] = scale; m[o + 6] = 0; m[o + 7] = 0;
    m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = scale; m[o + 11] = 0;
    m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    const c = i * 3;
    this.colArr[c] = r; this.colArr[c + 1] = g; this.colArr[c + 2] = b;
  }

  /** Collapse particle `i` to zero scale (invisible). */
  hide(i: number): void {
    this.setParticleXYZ(i, 0, 0, 0, 0, 0, 0, 0);
  }

  /** Upload changes to the GPU. Call once per frame after setting particles. */
  commit(): void {
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /** Only render the first `n` instances. */
  setActiveCount(n: number): void {
    this.mesh.count = Math.max(0, Math.min(this.count, n | 0));
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.mesh.dispose();
  }
}
