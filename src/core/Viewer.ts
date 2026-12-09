import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';

export interface ViewerOptions {
  /** Scene background colour (default 0x0D1013). */
  background?: number;
  /** Vertical field of view in degrees (default 40). */
  fov?: number;
  /** Enable shadow maps + a shadow casting key light. */
  shadows?: boolean;
  /** Blueprint grid floor (10 cm minor / 1 m major). Default false. */
  grid?: boolean;
  /** Grid half-extent edge length in metres (default 20). */
  gridSize?: number;
  /** Transparent canvas (no background colour) so page CSS shows through. */
  transparent?: boolean;
}

export type UpdateFn = (dt: number, t: number) => void;

/** Dispose geometry, materials and textures of everything under `root`. */
export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((o) => {
    const obj = o as THREE.Mesh;
    if ((obj as THREE.InstancedMesh).isInstancedMesh) (obj as THREE.InstancedMesh).dispose();
    obj.geometry?.dispose();
    const mat = obj.material as THREE.Material | THREE.Material[] | undefined;
    if (!mat) return;
    for (const m of Array.isArray(mat) ? mat : [mat]) {
      for (const v of Object.values(m)) {
        if (v && (v as THREE.Texture).isTexture) (v as THREE.Texture).dispose();
      }
      m.dispose();
    }
  });
}

/**
 * Renderer / scene / camera / OrbitControls / render loop / resize / CSS2D label overlay.
 * One Viewer per page; call `dispose()` in `unmount()`.
 */
export class Viewer {
  readonly container: HTMLElement;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;
  /** Main directional light (shadow caster when `shadows: true`). Tweak freely. */
  readonly keyLight: THREE.DirectionalLight;
  /** Group holding the blueprint grid (empty if `grid: false`). Toggle with `.visible`. */
  readonly grid = new THREE.Group();
  readonly labelRenderer = new CSS2DRenderer();

  private updaters: UpdateFn[] = [];
  private raf = 0;
  private running = false;
  private last = 0;
  private time = 0;
  private disposed = false;
  private readonly ro: ResizeObserver;
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly box = new THREE.Box3();
  private readonly sphere = new THREE.Sphere();
  private readonly tmpDir = new THREE.Vector3();
  private readonly envTarget: THREE.WebGLRenderTarget;
  private labelsVisible = true;

  constructor(container: HTMLElement, opts: ViewerOptions = {}) {
    this.container = container;
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: !!opts.transparent,
      powerPreference: 'high-performance',
    });
    const r = this.renderer;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.setSize(w, h, false);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1;
    if (opts.transparent) r.setClearColor(0x000000, 0);
    if (opts.shadows) {
      r.shadowMap.enabled = true;
      r.shadowMap.type = THREE.PCFSoftShadowMap;
    }
    container.appendChild(r.domElement);

    if (!opts.transparent) this.scene.background = new THREE.Color(opts.background ?? 0x0d1013);

    // Image based lighting from RoomEnvironment (generated once, source scene disposed).
    const pmrem = new THREE.PMREMGenerator(r);
    const room = new RoomEnvironment();
    this.envTarget = pmrem.fromScene(room, 0.04);
    this.scene.environment = this.envTarget.texture;
    this.scene.environmentIntensity = 0.7;
    disposeObject3D(room);
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(opts.fov ?? 40, w / h, 0.01, 200);
    this.camera.position.set(3, 2, 4);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
    this.keyLight.position.set(4, 8, 5);
    if (opts.shadows) {
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(2048, 2048);
      const sc = this.keyLight.shadow.camera;
      sc.left = sc.bottom = -6;
      sc.right = sc.top = 6;
      sc.near = 0.5;
      sc.far = 30;
    }
    this.scene.add(this.keyLight, this.keyLight.target);

    if (opts.grid) this.buildGrid(opts.gridSize ?? 20);
    this.scene.add(this.grid);

    // CSS2D overlay for callout labels.
    const lr = this.labelRenderer;
    lr.setSize(w, h);
    lr.domElement.classList.add('label-layer');
    container.appendChild(lr.domElement);

    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    document.addEventListener('visibilitychange', this.onVisibility);

    this.start();
    if (import.meta.env.DEV) (window as unknown as { __rivet?: unknown }).__rivet = { viewer: this, step: (f?: number, dt?: number) => this.step(f, dt) };
  }

  private buildGrid(size: number): void {
    const mk = (divisions: number, color: number, opacity: number) => {
      const g = new THREE.GridHelper(size, divisions, color, color);
      const m = g.material as THREE.LineBasicMaterial;
      m.transparent = true;
      m.opacity = opacity;
      m.depthWrite = false;
      return g;
    };
    this.grid.add(mk(Math.round(size / 0.1), 0x1e2a30, 0.45)); // 10 cm minor
    this.grid.add(mk(Math.round(size / 1), 0x2a3a42, 0.9)); // 1 m major
  }

  /** Register a per-frame callback. Returns an unsubscribe function. */
  onUpdate(fn: UpdateFn): () => void {
    this.updaters = [...this.updaters, fn];
    return () => {
      this.updaters = this.updaters.filter((f) => f !== fn);
    };
  }

  /** Fit the camera to `object`, keeping the current view direction. */
  frame(object: THREE.Object3D, padding = 1.2): void {
    this.box.setFromObject(object);
    if (this.box.isEmpty()) return;
    this.box.getBoundingSphere(this.sphere);
    const { center, radius } = this.sphere;
    const fovV = THREE.MathUtils.degToRad(this.camera.fov);
    const fovH = 2 * Math.atan(Math.tan(fovV / 2) * this.camera.aspect);
    const dist = (radius / Math.sin(Math.min(fovV, fovH) / 2)) * padding;
    this.tmpDir.subVectors(this.camera.position, this.controls.target);
    if (this.tmpDir.lengthSq() < 1e-8) this.tmpDir.set(1, 0.6, 1);
    this.tmpDir.normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(this.tmpDir, dist);
    this.camera.near = Math.max(0.005, dist / 200);
    this.camera.far = Math.max(100, dist * 40);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  /**
   * Cutaway: global clipping planes (affect every material, incl. particles).
   * Use DoubleSide materials so cut interiors stay visible. `null` disables.
   */
  setClipping(planes: THREE.Plane[] | null): void {
    this.renderer.localClippingEnabled = !!planes;
    this.renderer.clippingPlanes = planes ?? [];
  }

  /** Show/hide the callout label overlay. */
  setLabelsVisible(visible: boolean): void {
    this.labelsVisible = visible;
    this.labelRenderer.domElement.dataset.hidden = String(!visible);
  }

  /** Raycast with NDC coords (-1..1). Returns nearest visible hit or null. */
  pick(ndcX: number, ndcY: number, objects: THREE.Object3D[]): THREE.Intersection | null {
    this.ndc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hits = this.raycaster.intersectObjects(objects, true);
    for (const hit of hits) {
      let o: THREE.Object3D | null = hit.object;
      let vis = true;
      while (o) {
        if (!o.visible) { vis = false; break; }
        o = o.parent;
      }
      if (vis) return hit;
    }
    return null;
  }

  /** Convenience: pick from client (pixel) coordinates, e.g. a PointerEvent. */
  pickAt(clientX: number, clientY: number, objects: THREE.Object3D[]): THREE.Intersection | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return this.pick(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1, objects);
  }

  /** Seconds of (clamped) running time. */
  get elapsed(): number {
    return this.time;
  }

  resize(): void {
    if (this.disposed) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w < 1 || h < 1) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.labelRenderer.setSize(w, h);
    this.camera.aspect = w / h;
    // Portrait / narrow stages: zoom out so the horizontal extent matches a ~1.2 aspect framing (no-op on desktop).
    this.camera.zoom = Math.max(0.5, Math.min(1, this.camera.aspect / 1.2));
    this.camera.updateProjectionMatrix();
  }

  /** Render one frame immediately (usually not needed; the loop does it). */
  render(): void {
    this.renderer.render(this.scene, this.camera);
    if (this.labelsVisible) this.labelRenderer.render(this.scene, this.camera);
  }

  private start(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.last = -1; // set on first tick (rAF timestamps can predate performance.now())
    this.raf = requestAnimationFrame(this.tick);
  }

  private stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private paused = false;

  /** Pause/resume the render loop explicitly (e.g. when the canvas scrolls off-screen). */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) this.stop();
    else if (!document.hidden) this.start();
  }

  private onVisibility = (): void => {
    if (document.hidden) this.stop();
    else if (!this.paused) this.start();
  };

  private tick = (now: number): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.tick);
    const dt = this.last < 0 ? 0 : Math.max(0, Math.min((now - this.last) / 1000, 0.05));
    this.last = now;
    this.advance(dt);
  };

  /**
   * Dev/test only: advance the simulation manually (works even when the tab is hidden).
   * Exposed in dev builds as `window.__rivet.step(frames, dt)`.
   */
  step(frames = 1, dt = 1 / 60): void {
    for (let i = 0; i < frames && !this.disposed; i++) this.advance(dt);
  }

  private advance(dt: number): void {
    this.time += dt;
    this.controls.update();
    const list = this.updaters;
    for (let i = 0; i < list.length; i++) list[i](dt, this.time);
    this.render();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.ro.disconnect();
    this.updaters = [];
    this.controls.dispose();
    disposeObject3D(this.scene);
    this.scene.clear();
    this.envTarget.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.labelRenderer.domElement.remove();
  }
}
