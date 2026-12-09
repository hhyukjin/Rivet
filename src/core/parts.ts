import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * brepkit part loader (spec §5). `loadPart` NEVER throws: if the GLB is not in
 * `models/manifest.json` or fails to load, the fallback procedural geometry is used.
 */

type Fallback = () => THREE.BufferGeometry | THREE.Object3D;

const base = (): string => (import.meta.env.BASE_URL ?? '/').replace(/\/?$/, '/') + 'models/';

let manifestPromise: Promise<Set<string>> | null = null;
const loader = new GLTFLoader();
const cache = new Map<string, Promise<THREE.Object3D | null>>();

/** Accepts several manifest shapes: string[], {parts:[...]}, {parts:{name:..}}, {name: ...}. */
function parseManifest(json: unknown): Set<string> {
  const names = new Set<string>();
  const strip = (s: string) => s.replace(/^.*\//, '').replace(/\.glb$/i, '');
  const visit = (v: unknown, depth: number): void => {
    if (depth > 3 || v == null) return;
    if (typeof v === 'string') names.add(strip(v));
    else if (Array.isArray(v)) v.forEach((x) => visit(x, depth + 1));
    else if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.name === 'string') names.add(strip(o.name));
      else if (typeof o.file === 'string') names.add(strip(o.file));
      else if (Array.isArray(o.parts) || Array.isArray(o.files)) visit(o.parts ?? o.files, depth + 1);
      else if (o.parts && typeof o.parts === 'object') Object.keys(o.parts).forEach((k) => names.add(strip(k)));
      else if (o.ok === undefined && depth === 0) {
        for (const [k, val] of Object.entries(o)) {
          if (val === false || val == null) continue;
          if (typeof val === 'object' && !Array.isArray(val) && k !== 'generated') names.add(strip(k));
          else if (Array.isArray(val) && (k === 'generated' || k === 'built')) visit(val, depth + 1);
        }
      }
    }
  };
  visit(json, 0);
  return names;
}

/** Fetch (once) and return the set of available GLB part names. */
export function getManifest(): Promise<Set<string>> {
  manifestPromise ??= fetch(base() + 'manifest.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => parseManifest(j))
    .catch(() => new Set<string>());
  return manifestPromise;
}

export async function hasPart(name: string): Promise<boolean> {
  return (await getManifest()).has(name);
}

function loadGlb(name: string): Promise<THREE.Object3D | null> {
  let p = cache.get(name);
  if (!p) {
    p = loader
      .loadAsync(base() + name + '.glb')
      .then((g) => g.scene as THREE.Object3D)
      .catch(() => null);
    cache.set(name, p);
  }
  return p;
}

function fromFallback(fallback: Fallback): THREE.Object3D {
  try {
    const r = fallback();
    if (r instanceof THREE.BufferGeometry) return new THREE.Mesh(r, new THREE.MeshStandardMaterial({ color: 0xb9c2c8 }));
    return r;
  } catch {
    return new THREE.Group();
  }
}

/**
 * Load a part by name. Returns a fresh Object3D each call (GLB scenes are cloned; geometry is shared
 * and re-uploaded automatically if a page disposed it). Materials in a GLB are placeholders —
 * override with `setPartMaterial`.
 */
export async function loadPart(name: string, fallback: Fallback): Promise<THREE.Object3D> {
  try {
    if (await hasPart(name)) {
      const scene = await loadGlb(name);
      if (scene) return scene.clone(true);
    }
  } catch {
    /* fall through */
  }
  return fromFallback(fallback);
}

/** Replace the material of every mesh under `obj` (optionally enabling shadows). */
export function setPartMaterial(obj: THREE.Object3D, material: THREE.Material, shadows = false): void {
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.material = material;
      m.castShadow = shadows;
      m.receiveShadow = shadows;
    }
  });
}
