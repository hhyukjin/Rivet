import * as THREE from 'three';
import { steel, bronze, titanium, castIron } from '../../core/materials';
import type { Label } from '../../core/labels';
import { disposeObject3D, type Viewer } from '../../core/Viewer';

export interface PartInfo {
  name: string;
  role: string;
  material?: string;
  spec: string;
  fact?: string;
}

export type LabelMode = 'key' | 'all' | 'off';

/** Everything a page section (A/B/C) exposes to index.ts. */
export interface Section {
  readonly id: 'ratio' | 'box' | 'diff';
  readonly group: THREE.Group;
  readonly cam: { pos: readonly [number, number, number]; target: readonly [number, number, number] };
  readonly gridY: number;
  /** rail content below the section switch */
  readonly panel: HTMLElement;
  /** control-bar items */
  readonly controls: HTMLElement[];
  readonly hl: Highlighter;
  readonly labels: Label[];
  /** optional: receives the viewer and a camera fly-to helper (section-local coordinates) after creation */
  bind?(ctx: SectionCtx): void;
  /** visual time scale is applied by the caller via dt */
  update(dt: number): void;
  /** info for the part card; null if unknown */
  info(id: string): PartInfo | null;
  /** rail label segment (key / all / off) */
  setLabelMode(mode: LabelMode): void;
  /** called on enter (true) / leave (false) */
  setActive(active: boolean): void;
  dispose(): void;
}

export interface SectionCtx {
  viewer: Viewer;
  flyTo(pos: readonly [number, number, number], target: readonly [number, number, number], seconds?: number): void;
}

export interface Mats {
  steel: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  bronze: THREE.MeshStandardMaterial;
  ti: THREE.MeshStandardMaterial;
  iron: THREE.MeshStandardMaterial;
  active: THREE.MeshStandardMaterial;
  hover: THREE.MeshStandardMaterial;
  rubber: THREE.MeshStandardMaterial;
  dispose(): void;
}

export function makeMats(): Mats {
  const list: THREE.Material[] = [];
  const reg = <T extends THREE.Material>(m: T): T => {
    list.push(m);
    return m;
  };
  return {
    steel: reg(steel({ color: 0xaab4ba, roughness: 0.38 })),
    dark: reg(steel({ color: 0x6b757c, roughness: 0.5 })),
    bronze: reg(bronze()),
    ti: reg(titanium()),
    iron: reg(castIron({ color: 0x6a747b })),
    active: reg(
      new THREE.MeshStandardMaterial({ color: 0xe0a070, metalness: 0.7, roughness: 0.35, emissive: new THREE.Color(0xff5a1a), emissiveIntensity: 0.75 }),
    ),
    hover: reg(
      new THREE.MeshStandardMaterial({ color: 0xf0e0b8, metalness: 0.6, roughness: 0.35, emissive: new THREE.Color(0xffc21a), emissiveIntensity: 0.4 }),
    ),
    rubber: reg(new THREE.MeshStandardMaterial({ color: 0x353c42, metalness: 0.0, roughness: 0.8 })),
    dispose: () => list.forEach((m) => m.dispose()),
  };
}

/** id -> meshes registry with hover / selected / active highlight by material swap. */
export class Highlighter {
  readonly byId = new Map<string, THREE.Mesh[]>();
  readonly all: THREE.Mesh[] = [];
  private hov: string | null = null;
  private sel: string | null = null;
  private act = new Set<string>();
  constructor(private readonly mats: Mats) {}

  /** Tag all meshes under `obj` with `id`. `base` overrides their material (omit to keep as is). */
  add(obj: THREE.Object3D, id: string, base?: THREE.Material): void {
    obj.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.userData.id = id;
      m.userData.base = base ?? m.material;
      if (base) m.material = base;
      let arr = this.byId.get(id);
      if (!arr) this.byId.set(id, (arr = []));
      arr.push(m);
      this.all.push(m);
    });
  }
  private paint(id: string): void {
    const arr = this.byId.get(id);
    if (!arr) return;
    const hot = id === this.hov || id === this.sel;
    const on = hot || this.act.has(id);
    for (const mesh of arr) {
      // meshes may carry clipped variants of the highlight materials (userData.hoverMat / activeMat)
      const m = hot ? (mesh.userData.hoverMat ?? this.mats.hover) : on ? (mesh.userData.activeMat ?? this.mats.active) : null;
      mesh.material = m ?? (mesh.userData.base as THREE.Material);
    }
  }
  /** Repaint every id (after base / activeMat userData changed). */
  refresh(): void {
    for (const id of this.byId.keys()) this.paint(id);
  }
  setHover(id: string | null): void {
    if (id === this.hov) return;
    const old = this.hov;
    this.hov = id;
    if (old) this.paint(old);
    if (id) this.paint(id);
  }
  setSelected(id: string | null): void {
    if (id === this.sel) return;
    const old = this.sel;
    this.sel = id;
    if (old) this.paint(old);
    if (id) this.paint(id);
  }
  /** Replace the set of "power path" ids glowing orange. */
  setActive(ids: Iterable<string>): void {
    const old = this.act;
    this.act = new Set(ids);
    for (const id of old) this.paint(id);
    for (const id of this.act) this.paint(id);
  }
  idOf(o: THREE.Object3D | null): string | null {
    return (o?.userData?.id as string | undefined) ?? null;
  }
}

export function disposeGroup(g: THREE.Object3D): void {
  // GLB part geometries are cached globally and re-uploaded automatically if disposed.
  disposeObject3D(g);
}

export const RPM_TO_RAD = (Math.PI * 2) / 60;

/** Add label to target with a standard look. */
export type { Label };
