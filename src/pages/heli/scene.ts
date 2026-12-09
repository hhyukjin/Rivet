import * as THREE from 'three';
import { Viewer, disposeObject3D } from '../../core/Viewer';
import { addLabel, type Label } from '../../core/labels';
import { bronze, castIron, darkPaint, glass, steel, titanium } from '../../core/materials';
import { DEG, TAU, clamp, damp } from '../../core/math';
import { G, computePlane, elbow, hornTip, norm360, planeY, solvePitch, type Plane } from './kinematics';

export interface HeliInput {
  c: number; // collective -1..1
  f: number; // cyclic forward -1..1
  r: number; // cyclic right -1..1
  u: number; // pedal -1 (left) .. 1 (right)
  rotorFrac: number; // 0..1 of real 400 rpm
}

export interface HeliOut {
  c: number;
  f: number;
  r: number;
  u: number;
  theta0: number; // deg, mean pitch
  A: number; // deg, cos coefficient (fitted from link-derived pitch)
  B: number; // deg, sin coefficient
  amp: number; // deg
  pitch1: number; // deg, blade 1 now
  psi1: number; // deg, blade 1 azimuth
  psiP: number; // deg, azimuth of max pitch (NaN if no cyclic)
  psiF: number; // deg, azimuth of highest disc point
  psiLow: number; // deg, azimuth of lowest disc point (tilt direction)
  tilt: number; // deg, disc tilt
  servoLen: [number, number, number];
  servoMm: [number, number, number]; // extension relative to hover, mm (real-size equivalent)
  thrust: number; // 0..1
  yawRate: number; // rad/s
  tailT: number; // 0..1
  /** pitch theta(psi) and flap beta(psi) sampled each 5 deg, flat [psi, val, ...] in deg; flap curve is shifted to mean theta0 */
  curveP: number[];
  curveF: number[];
  dirty: boolean;
}

export interface HeliScene {
  readonly out: HeliOut;
  update(inp: HeliInput, dt: number): void;
  pick(clientX: number, clientY: number): string | null;
  setHighlight(hover: string | null, selected: string | null): void;
  setBody(on: boolean): void;
  setLabelMode(m: 'core' | 'all' | 'off'): void;
  setLabelsActive(id: string | null): void;
  onLabelClick(fn: (id: string) => void): void;
  resetYaw(): void;
  setView(m: 'close' | 'full'): void;
  /** World-space bounds of the helicopter (fuselage, tail, rotor disc). */
  getBounds(box: THREE.Box3): THREE.Box3;
  dispose(): void;
}

const UP = new THREE.Vector3(0, 1, 0);
const MM = 340; // mm per scene unit (swashplate dia 0.9 units ~ 30 cm)
const N_SAMPLES = 72;

type Mat = THREE.MeshStandardMaterial;

export function buildHeli(V: Viewer): HeliScene {
  const pivot = new THREE.Group();
  pivot.position.set(0, -2, 0);
  const frame = new THREE.Group();
  frame.position.set(0, 2, 0);
  pivot.add(frame);
  V.scene.add(pivot);

  // ------------------------------------------------------------ helpers
  const partMats = new Map<string, Mat[]>();
  const pickables: Array<{ obj: THREE.Object3D; part: string; body: boolean }> = [];
  const reg = <T extends Mat>(part: string, m: T): T => {
    const l = partMats.get(part) ?? [];
    l.push(m);
    partMats.set(part, l);
    return m;
  };
  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, part: string, parent: THREE.Object3D, body = false): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    m.userData.part = part;
    pickables.push({ obj: m, part, body });
    parent.add(m);
    return m;
  };
  const sphereGeo = (r: number): THREE.SphereGeometry => new THREE.SphereGeometry(r, 14, 10);
  const barGeo = (r: number): THREE.CylinderGeometry => new THREE.CylinderGeometry(r, r, 1, 10);
  const tv = new THREE.Vector3();
  const tq = new THREE.Quaternion();
  const setBar = (m: THREE.Object3D, ax: number, ay: number, az: number, bx: number, by: number, bz: number): void => {
    tv.set(bx - ax, by - ay, bz - az);
    const len = tv.length() || 1e-6;
    m.position.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    m.scale.set(1, len, 1);
    m.quaternion.copy(tq.setFromUnitVectors(UP, tv.multiplyScalar(1 / len)));
  };

  const matSteel = (part: string): Mat => reg(part, steel());
  const matBronze = (part: string): Mat => reg(part, bronze());
  const matTi = (part: string): Mat => reg(part, titanium());
  const matIron = (part: string): Mat => reg(part, castIron());
  const matDark = (part: string): Mat => reg(part, darkPaint());

  // ------------------------------------------------------------ mast, housing, servo bodies
  const SERVO_TOP = G.Y_SERVO_TOP;
  {
    const housing = mesh(new THREE.CylinderGeometry(0.58, 0.66, 0.42, 36), matIron('mast'), 'mast', frame);
    housing.position.set(0, -1.41, 0);
    const mast = mesh(new THREE.CylinderGeometry(0.07, 0.07, 1.3, 20), matSteel('mast'), 'mast', frame);
    mast.position.set(0, -0.55, 0);
    const collar = mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.07, 20), matSteel('mast'), 'mast', frame);
    collar.position.set(0, -0.28, 0);
  }
  const servoRods: THREE.Mesh[] = [];
  const servoLugs: THREE.Mesh[] = [];
  const servoBase: Array<[number, number]> = [];
  const servoBodyGeo = new THREE.CylinderGeometry(0.062, 0.07, 0.24, 18);
  const servoMat = matDark('servo');
  const rodGeo = barGeo(0.021);
  const rodMat = matSteel('servo');
  const lugGeo = sphereGeo(0.032);
  const lugMat = matBronze('statPlate');
  for (let k = 0; k < 3; k++) {
    const a = G.SERVO_AZ[k];
    const px = G.RS_S * Math.sin(a);
    const pz = G.RS_S * Math.cos(a);
    servoBase.push([px, pz]);
    const body = mesh(servoBodyGeo, servoMat, 'servo', frame);
    body.position.set(px, SERVO_TOP - 0.12, pz);
    servoRods.push(mesh(rodGeo, rodMat, 'servo', frame));
    servoLugs.push(mesh(lugGeo, lugMat, 'statPlate', frame));
  }

  // ------------------------------------------------------------ plates
  const plateProfile = (rOut: number, rIn: number, t: number): THREE.Vector2[] => [
    new THREE.Vector2(rIn, -t / 2),
    new THREE.Vector2(rOut - 0.025, -t / 2),
    new THREE.Vector2(rOut, -t / 2 + 0.015),
    new THREE.Vector2(rOut, t / 2 - 0.015),
    new THREE.Vector2(rOut - 0.025, t / 2),
    new THREE.Vector2(rIn, t / 2),
    new THREE.Vector2(rIn, -t / 2),
  ];
  const statG = new THREE.Group();
  frame.add(statG);
  mesh(new THREE.LatheGeometry(plateProfile(0.46, 0.095, 0.05), 56), matIron('statPlate'), 'statPlate', statG);
  const bearing = mesh(
    new THREE.LatheGeometry(
      [new THREE.Vector2(0.2, -0.0175), new THREE.Vector2(0.31, -0.0175), new THREE.Vector2(0.31, 0.0175), new THREE.Vector2(0.2, 0.0175), new THREE.Vector2(0.2, -0.0175)],
      40,
    ),
    matBronze('rotPlate'),
    'rotPlate',
    statG,
  );
  bearing.position.y = G.D_R / 2;
  const rotG = new THREE.Group();
  frame.add(rotG);
  const rotSpin = new THREE.Group();
  rotG.add(rotSpin);
  mesh(new THREE.LatheGeometry(plateProfile(0.4, 0.095, 0.05), 56), matSteel('rotPlate'), 'rotPlate', rotSpin);
  {
    const bolt = new THREE.CylinderGeometry(0.02, 0.02, 0.02, 10);
    const bm = matBronze('rotPlate');
    for (let i = 0; i < 8; i++) {
      const b = mesh(bolt, bm, 'rotPlate', rotSpin);
      b.position.set(0.25 * Math.sin((i * TAU) / 8), 0.035, 0.25 * Math.cos((i * TAU) / 8));
    }
  }
  const ballGeo = sphereGeo(0.036);
  const ballMat = matBronze('rotPlate');
  const balls: THREE.Mesh[] = [];
  for (let k = 0; k < 4; k++) balls.push(mesh(ballGeo, ballMat, 'rotPlate', frame));

  // ------------------------------------------------------------ rotor head
  const hubRoot = new THREE.Group();
  frame.add(hubRoot);
  {
    const hub = mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.17, 28), matTi('hub'), 'hub', hubRoot);
    hub.position.set(0, 0.11, 0);
    const cap = mesh(new THREE.SphereGeometry(0.12, 18, 10, 0, TAU, 0, Math.PI / 2), matTi('hub'), 'hub', hubRoot);
    cap.position.set(0, 0.195, 0);
    const lower = mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.1, 18), matTi('hub'), 'hub', hubRoot);
    lower.position.set(0, -0.0, 0);
  }

  // blade lofted geometry (symmetric airfoil, washout twist)
  const bladeGeo = ((): THREE.BufferGeometry => {
    const M = 14;
    const ring = 2 * M - 2;
    const NS = 10;
    const z0 = 0.85;
    const z1 = G.R;
    const chord = 0.32;
    const tmax = 0.12;
    const twistTip = 5 * DEG;
    const profile: Array<[number, number]> = [];
    for (let i = 0; i < M; i++) {
      const x = 0.5 * (1 - Math.cos((i / (M - 1)) * Math.PI));
      const yt = 5 * tmax * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
      profile.push([x, yt]);
    }
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < M; i++) pts.push([profile[i][0], profile[i][1]]);
    for (let i = M - 2; i >= 1; i--) pts.push([profile[i][0], -profile[i][1]]);
    const pos: number[] = [];
    for (let s = 0; s <= NS; s++) {
      const z = z0 + ((z1 - z0) * s) / NS;
      const tw = -twistTip * ((z - z0) / (z1 - z0));
      const cs = Math.cos(tw);
      const sn = Math.sin(tw);
      for (const [px, py] of pts) {
        const xc = (0.25 - px) * chord;
        const yc = py * chord;
        pos.push(xc * cs - yc * sn, xc * sn + yc * cs, z);
      }
    }
    // tip and root cap centres
    const capIdx: number[] = [];
    for (const s of [0, NS]) {
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < ring; i++) {
        cx += pos[(s * ring + i) * 3];
        cy += pos[(s * ring + i) * 3 + 1];
      }
      pos.push(cx / ring, cy / ring, s === 0 ? z0 : z1);
      capIdx.push(pos.length / 3 - 1);
    }
    const idx: number[] = [];
    for (let s = 0; s < NS; s++) {
      for (let i = 0; i < ring; i++) {
        const a = s * ring + i;
        const b = s * ring + ((i + 1) % ring);
        const c = (s + 1) * ring + i;
        const d = (s + 1) * ring + ((i + 1) % ring);
        idx.push(a, c, b, b, c, d);
      }
    }
    for (let i = 0; i < ring; i++) {
      const j = (i + 1) % ring;
      idx.push(NS * ring + i, NS * ring + j, capIdx[1]);
      idx.push(j, i, capIdx[0]);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  })();

  interface BladeRig {
    bladeG: THREE.Group;
    flapG: THREE.Group;
    pitchG: THREE.Group;
    mat: Mat;
    arrows: Array<{ shaft: THREE.Mesh; head: THREE.Mesh; z: number }>;
    link: THREE.Mesh;
  }
  const blades: BladeRig[] = [];
  const bladeMats: Mat[] = [];
  const sleeveGeo = new THREE.CylinderGeometry(0.045, 0.055, 0.62, 14).rotateX(Math.PI / 2);
  const armGeo = new THREE.BoxGeometry(0.07, 0.05, 0.3);
  const hornGeo = barGeo(0.028);
  const hornTipGeo = sphereGeo(0.038);
  const hornMat = matSteel('horn');
  const linkGeo = barGeo(0.015);
  const linkMat = matBronze('link');
  const shaftGeo = new THREE.CylinderGeometry(0.014, 0.014, 1, 8);
  const headGeo = new THREE.ConeGeometry(0.05, 0.14, 12);
  const arrowMat = new THREE.MeshBasicMaterial({ color: 0xff9a3c, toneMapped: false, side: THREE.DoubleSide });
  const ARROW_Z = [0.45, 0.7, 0.95].map((s) => s * G.R);
  const hubMatShared = matTi('hub');
  for (let k = 0; k < 4; k++) {
    const bladeG = new THREE.Group();
    bladeG.rotation.y = (k * Math.PI) / 2;
    hubRoot.add(bladeG);
    const arm = mesh(armGeo, hubMatShared, 'hub', bladeG);
    arm.position.set(0, 0, 0.2);
    const flapG = new THREE.Group();
    bladeG.add(flapG);
    const pitchG = new THREE.Group();
    flapG.add(pitchG);
    const sleeve = mesh(sleeveGeo, matSteel('hub'), 'hub', pitchG);
    sleeve.position.set(0, 0, 0.55);
    const mat = reg('blade', new THREE.MeshStandardMaterial({ color: 0x8899aa, metalness: 0.25, roughness: 0.42 }));
    bladeMats.push(mat);
    mesh(bladeGeo, mat, 'blade', pitchG);
    // pitch horn: bar from sleeve root to horn tip (x = LH on the leading-edge side), rigid with the blade
    const horn = mesh(hornGeo, hornMat, 'horn', pitchG);
    setBar(horn, 0, 0, 0.3, G.LH, 0, 0);
    const tip = mesh(hornTipGeo, hornMat, 'horn', pitchG);
    tip.position.set(G.LH, 0, 0);
    if (k === 0) {
      const tipBox = mesh(new THREE.BoxGeometry(0.34, 0.045, 0.2), reg('blade', new THREE.MeshStandardMaterial({ color: 0xf2f4f5, roughness: 0.5 })), 'blade', pitchG);
      tipBox.position.set(0, 0.0, G.R - 0.1);
    }
    const arrows: BladeRig['arrows'] = [];
    for (const z of ARROW_Z) {
      const shaft = new THREE.Mesh(shaftGeo, arrowMat);
      const head = new THREE.Mesh(headGeo, arrowMat);
      shaft.position.set(0, 0, z);
      head.position.set(0, 0, z);
      pitchG.add(shaft, head);
      arrows.push({ shaft, head, z });
    }
    const link = mesh(linkGeo, linkMat, 'link', frame);
    blades.push({ bladeG, flapG, pitchG, mat, arrows, link });
  }

  // ------------------------------------------------------------ scissors (rotating + stationary)
  interface Scis {
    a: THREE.Mesh;
    b: THREE.Mesh;
    pivots: THREE.Mesh[];
  }
  const scBar = barGeo(0.016);
  const scBall = sphereGeo(0.03);
  const scMat = matTi('scissors');
  const mkScis = (): Scis => ({
    a: mesh(scBar, scMat, 'scissors', frame),
    b: mesh(scBar, scMat, 'scissors', frame),
    pivots: [mesh(scBall, scMat, 'scissors', frame), mesh(scBall, scMat, 'scissors', frame), mesh(scBall, scMat, 'scissors', frame)],
  });
  const scisRot = mkScis();
  const scisFix = mkScis();
  const SC_L = 0.36;
  const SC_L_FIX = 0.3;

  // ------------------------------------------------------------ disc, markers
  const discG = new THREE.Group();
  frame.add(discG);
  const discMat = new THREE.MeshBasicMaterial({ color: 0x4fc3f7, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
  const discMesh = new THREE.Mesh(new THREE.CircleGeometry(G.R, 72).rotateX(-Math.PI / 2), discMat);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x4fc3f7, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
  const discRing = new THREE.Mesh(new THREE.RingGeometry(G.R - 0.035, G.R, 96).rotateX(-Math.PI / 2), ringMat);
  discG.add(discMesh, discRing);
  const mkMarker = (color: number): THREE.Mesh => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.1, 14, 10),
      new THREE.MeshBasicMaterial({ color, toneMapped: false }),
    );
    discG.add(m);
    return m;
  };
  const markP = mkMarker(0xff7a1a);
  const markF = mkMarker(0x4fc3f7);

  // ------------------------------------------------------------ fuselage, tail
  const bodyG = new THREE.Group();
  frame.add(bodyG);
  const bodyMat = reg('fuselage', new THREE.MeshStandardMaterial({ color: 0x46545c, metalness: 0.45, roughness: 0.55, transparent: true, opacity: 0.88 }));
  {
    const body = mesh(new THREE.SphereGeometry(1, 36, 24), bodyMat, 'fuselage', bodyG, true);
    body.scale.set(0.78, 0.74, 1.75);
    body.position.set(0, -2.0, -0.05);
    const cockpit = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), glass());
    cockpit.scale.set(0.58, 0.42, 0.7);
    cockpit.position.set(0, -1.78, -1.0);
    bodyG.add(cockpit);
    const skidGeo = new THREE.CylinderGeometry(0.04, 0.04, 2.7, 10).rotateX(Math.PI / 2);
    const strutGeo = barGeo(0.03);
    const skMat = matDark('fuselage');
    for (const sx of [-1, 1]) {
      const sk = mesh(skidGeo, skMat, 'fuselage', bodyG, true);
      sk.position.set(sx * 0.62, -3.04, 0.0);
      for (const sz of [-0.7, 0.8]) {
        const st = mesh(strutGeo, skMat, 'fuselage', bodyG, true);
        setBar(st, sx * 0.42, -2.55, sz, sx * 0.62, -3.04, sz);
      }
    }
  }
  const boomMat = matIron('tail');
  {
    const boom = mesh(new THREE.CylinderGeometry(0.075, 0.25, 3.3, 20).rotateX(Math.PI / 2), boomMat, 'tail', frame);
    boom.position.set(0, -1.85, 2.65);
    const fin = mesh(new THREE.BoxGeometry(0.05, 0.95, 0.5), boomMat, 'tail', frame);
    fin.position.set(0, -1.4, 4.2);
    fin.rotation.x = -0.25;
  }
  const tailPos = new THREE.Vector3(-0.1, -1.15, 4.25);
  const tailG = new THREE.Group();
  tailG.position.copy(tailPos);
  frame.add(tailG);
  const tailHub = new THREE.Group();
  tailG.add(tailHub);
  const tailPitchG: THREE.Group[] = [];
  {
    mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.14, 12).rotateZ(Math.PI / 2), matSteel('tail'), 'tail', tailG);
    const tbMat = matTi('tail');
    const tbGeo = new THREE.BoxGeometry(0.035, 0.5, 0.12);
    for (let i = 0; i < 2; i++) {
      const wrap = new THREE.Group();
      wrap.rotation.x = i * Math.PI;
      const pg = new THREE.Group();
      wrap.add(pg);
      tailHub.add(wrap);
      const b = mesh(tbGeo, tbMat, 'tail', pg);
      b.position.set(0, 0.3, 0);
      tailPitchG.push(pg);
    }
  }
  const tailShaft = new THREE.Mesh(shaftGeo, arrowMat);
  const tailHead = new THREE.Mesh(headGeo, arrowMat);
  tailG.add(tailShaft, tailHead);

  // ------------------------------------------------------------ downwash particles
  const NP = 360;
  // streak geometry: two crossed unit quads along +Y (y in [-0.5, 0.5]); vertex colour fades the trailing (upper) end
  const streakGeo = new THREE.BufferGeometry();
  {
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const quad = (ax: number, az: number): void => {
      const b0 = pos.length / 3;
      for (const sx of [-1, 1]) for (const y of [-0.5, 0.5]) {
        pos.push(sx * 0.5 * ax, y, sx * 0.5 * az);
        const c = y > 0 ? 1 : 0;
        col.push(c, c, c);
      }
      idx.push(b0, b0 + 2, b0 + 1, b0 + 1, b0 + 2, b0 + 3);
    };
    quad(1, 0);
    quad(0, 1);
    streakGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    streakGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    streakGeo.setIndex(idx);
  }
  const streakMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const flow = new THREE.InstancedMesh(streakGeo, streakMat, NP);
  flow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  flow.setColorAt(0, new THREE.Color(1, 1, 1));
  (flow.instanceColor as THREE.InstancedBufferAttribute).setUsage(THREE.DynamicDrawUsage);
  flow.frustumCulled = false;
  flow.count = 0;
  V.scene.add(flow);
  const flowM = flow.instanceMatrix.array as Float32Array;
  const flowC = (flow.instanceColor as THREE.InstancedBufferAttribute).array as Float32Array;
  const pp = new Float32Array(NP * 3);
  const pv = new Float32Array(NP * 3);
  const page = new Float32Array(NP);
  const plife = new Float32Array(NP);
  const GROUND = -3.1;
  const tN = new THREE.Vector3(0, 1, 0);
  const tP = new THREE.Vector3();
  const tR = new THREE.Vector3();
  let speedNow = 1;
  const spawn = (i: number, adv: number): void => {
    // confined to a cylinder under the rotor disc (r <= ~0.8 R), slight outward spread with distance
    const r = G.R * 0.8 * Math.sqrt(Math.random());
    const a = Math.random() * TAU;
    tP.set(r * Math.sin(a), 0, r * Math.cos(a)).applyMatrix4(discG.matrixWorld);
    tR.set(Math.sin(a), 0, Math.cos(a)).transformDirection(discG.matrixWorld);
    const sp = speedNow * (0.8 + Math.random() * 0.4);
    const rad = (r / G.R) * 0.09 * sp;
    pv[i * 3] = -tN.x * sp + tR.x * rad;
    pv[i * 3 + 1] = -tN.y * sp + tR.y * rad;
    pv[i * 3 + 2] = -tN.z * sp + tR.z * rad;
    page[i] = adv;
    plife[i] = 1.2 + Math.random() * 0.9;
    pp[i * 3] = tP.x + pv[i * 3] * adv;
    pp[i * 3 + 1] = tP.y + pv[i * 3 + 1] * adv;
    pp[i * 3 + 2] = tP.z + pv[i * 3 + 2] * adv;
  };

  // ------------------------------------------------------------ state
  const out: HeliOut = {
    c: 0,
    f: 0,
    r: 0,
    u: 0,
    theta0: 8,
    A: 0,
    B: 0,
    amp: 0,
    pitch1: 8,
    psi1: 0,
    psiP: NaN,
    psiF: NaN,
    psiLow: NaN,
    tilt: 0,
    servoLen: [0, 0, 0],
    servoMm: [0, 0, 0],
    thrust: 0.5,
    yawRate: 0,
    tailT: 0.5,
    curveP: new Array<number>((N_SAMPLES + 1) * 2).fill(0),
    curveF: new Array<number>((N_SAMPLES + 1) * 2).fill(0),
    dirty: true,
  };
  const S = { c: 0, f: 0, r: 0, u: 0 };
  let fa = 0; // flap sin coefficient (rad)
  let fb = 0; // flap cos coefficient
  let cone = G.CONE_K * G.THETA_BASE;
  let psi = 0;
  let tailSpin = 0;
  let yaw = 0;
  let tiltP = 0;
  let tiltR = 0;
  const plane: Plane = { h: 0, gx: 0, gz: 0 };
  const plane0: Plane = { h: 0, gx: 0, gz: 0 };
  computePlane(0, 0, 0, G.CONE_K * G.THETA_BASE, plane0);
  const hornTmp: [number, number, number] = [0, 0, 0];
  const el: [number, number, number] = [0, 0, 0];
  const pA = [0, 0, 0];
  const pB = [0, 0, 0];
  const hint = [0, 0, 0];
  const nrm = new THREE.Vector3();
  const hover0Len: number[] = [0, 1, 2].map((k) => {
    const px = servoBase[k][0];
    const pz = servoBase[k][1];
    return planeY(plane0, px, pz) - G.LUG_S - SERVO_TOP;
  });

  // colours
  const cLow = new THREE.Color(0x2f7fe0);
  const cMid = new THREE.Color(0xa8aeb6);
  const cHigh = new THREE.Color(0xff6a00);

  let viewScale = 0.35;
  let viewScaleT = 0.35;
  const arrowLen = (theta: number, z: number): number => {
    const s = z / G.R;
    return clamp(0.8 * (theta / (10 * DEG)) * s * s, -1.3, 1.3) * viewScale;
  };

  // ------------------------------------------------------------ update
  const update = (inp: HeliInput, dt: number): void => {
    viewScale = damp(viewScale, viewScaleT, 8, dt);
    // close-up: no downwash at all; full view: fades in
    const fullK = clamp((viewScale - 0.4) / 0.6, 0, 1);
    streakMat.opacity = 0.5 * fullK;
    flow.visible = fullK > 0.02;
    S.c = damp(S.c, inp.c, 9, dt);
    S.f = damp(S.f, inp.f, 9, dt);
    S.r = damp(S.r, inp.r, 9, dt);
    S.u = damp(S.u, inp.u, 9, dt);
    const th0t = G.THETA_BASE + G.THETA_RANGE * S.c;
    const OMEGA = ((400 * TAU) / 60) * inp.rotorFrac;
    psi = (psi + OMEGA * dt) % TAU;
    tailSpin = (tailSpin + OMEGA * 5.3 * dt) % TAU;

    // flapping response: beta_cyc(psi) = KF * (A sin psi - B cos psi), A = -AMAX r, B = -AMAX f
    const cone_t = G.CONE_K * th0t;
    cone = damp(cone, cone_t, 6, dt);
    const faT = -G.KF * G.AMAX * S.r;
    const fbT = G.KF * G.AMAX * S.f;
    fa = damp(fa, faT, 5, dt);
    fb = damp(fb, fbT, 5, dt);

    computePlane(S.c, S.f, S.r, cone, plane);

    // blades
    for (let k = 0; k < 4; k++) {
      const b = blades[k];
      const psik = psi + (k * Math.PI) / 2;
      const beta = cone + fa * Math.sin(psik) + fb * Math.cos(psik);
      const th = solvePitch(psik, plane, beta);
      b.bladeG.rotation.y = psik;
      b.flapG.rotation.x = -beta;
      b.pitchG.rotation.z = th;
      const t = clamp((th / DEG + 2) / 22, 0, 1);
      if (t < 0.5) b.mat.color.copy(cLow).lerp(cMid, t * 2);
      else b.mat.color.copy(cMid).lerp(cHigh, (t - 0.5) * 2);
      for (const a of b.arrows) {
        const L = arrowLen(th, a.z);
        // close-up: only the blade-tip arrow, thin and short, so the swashplate stays visible
        const tipOnly = a.z > 0.9 * G.R;
        const showA = viewScale > 0.6 || tipOnly;
        const thin = viewScale > 0.6 ? 1 : 0.4;
        a.head.scale.setScalar(thin);
        a.shaft.scale.set(thin, 1, thin);
        a.shaft.position.set(0.0, L / 2, a.z);
        a.shaft.scale.y = Math.abs(L) < 1e-3 ? 1e-3 : L;
        a.head.position.set(0, L, a.z);
        a.head.rotation.x = L < 0 ? Math.PI : 0;
        a.head.visible = showA && Math.abs(L) > 0.05;
        a.shaft.visible = showA && Math.abs(L) > 0.02;
      }
      if (k === 0) {
        out.pitch1 = th / DEG;
        out.psi1 = norm360(psik / DEG);
      }
      // pitch link: ball on rotating plate -> horn tip (both from the same equations as the solver)
      const bl = blades[k].link;
      const a = psik + G.LEAD;
      const bx = G.RS_R * Math.sin(a);
      const bz = G.RS_R * Math.cos(a);
      const by = planeY(plane, bx, bz) + G.D_R + G.LUG_R;
      balls[k].position.set(bx, by, bz);
      hornTip(th, beta, hornTmp);
      const cs = Math.cos(psik);
      const sn = Math.sin(psik);
      const hx = hornTmp[0] * cs + hornTmp[2] * sn;
      const hz = -hornTmp[0] * sn + hornTmp[2] * cs;
      setBar(bl, bx, by, bz, hx, hornTmp[1], hz);
    }

    // sampled pitch/flap curves for chart and harmonic fit
    {
      let m = 0;
      let sA = 0;
      let sB = 0;
      for (let i = 0; i <= N_SAMPLES; i++) {
        const ps = (i * TAU) / N_SAMPLES;
        const be = cone + fa * Math.sin(ps) + fb * Math.cos(ps);
        const th = solvePitch(ps, plane, be) / DEG;
        out.curveP[i * 2] = (ps / DEG) | 0;
        out.curveP[i * 2 + 1] = th;
        if (i < N_SAMPLES) {
          m += th;
          sA += th * Math.cos(ps);
          sB += th * Math.sin(ps);
        }
      }
      const th0 = m / N_SAMPLES;
      const A = (2 * sA) / N_SAMPLES;
      const B = (2 * sB) / N_SAMPLES;
      out.theta0 = th0;
      out.A = A;
      out.B = B;
      out.amp = Math.hypot(A, B);
      for (let i = 0; i <= N_SAMPLES; i++) {
        const ps = (i * TAU) / N_SAMPLES;
        out.curveF[i * 2] = (ps / DEG) | 0;
        out.curveF[i * 2 + 1] = th0 + (fa * Math.sin(ps) + fb * Math.cos(ps)) / DEG;
      }
      out.psiP = out.amp > 0.4 ? norm360(Math.atan2(B, A) / DEG) : NaN;
      const fm = Math.hypot(fa, fb) / DEG;
      out.psiF = fm > 0.3 ? norm360(Math.atan2(fa, fb) / DEG) : NaN;
      out.psiLow = Number.isNaN(out.psiF) ? NaN : norm360(out.psiF + 180);
      out.tilt = fm;
      out.dirty = true;
    }

    // plates
    nrm.set(-plane.gx, 1, -plane.gz).normalize();
    tq.setFromUnitVectors(UP, nrm);
    statG.position.set(0, plane.h, 0);
    statG.quaternion.copy(tq);
    rotG.position.set(0, plane.h + G.D_R, 0);
    rotG.quaternion.copy(tq);
    rotSpin.rotation.y = psi;

    // servos
    for (let k = 0; k < 3; k++) {
      const px = servoBase[k][0];
      const pz = servoBase[k][1];
      const ly = planeY(plane, px, pz) - G.LUG_S;
      servoLugs[k].position.set(px, ly, pz);
      setBar(servoRods[k], px, SERVO_TOP, pz, px, ly, pz);
      const len = ly - SERVO_TOP;
      out.servoLen[k] = len;
      out.servoMm[k] = (len - hover0Len[k]) * MM;
    }

    // rotating scissors: mast collar -> plate ear, spins with the mast
    {
      const a = psi + 0.7;
      const sa = Math.sin(a);
      const ca = Math.cos(a);
      pA[0] = 0.11 * sa;
      pA[1] = -0.28;
      pA[2] = 0.11 * ca;
      const ex = 0.39 * sa;
      const ez = 0.39 * ca;
      pB[0] = ex;
      pB[1] = planeY(plane, ex, ez) + G.D_R + 0.0;
      pB[2] = ez;
      hint[0] = ca;
      hint[1] = 0;
      hint[2] = -sa;
      elbow(pA, pB, SC_L, hint, el);
      setBar(scisRot.a, pA[0], pA[1], pA[2], el[0], el[1], el[2]);
      setBar(scisRot.b, el[0], el[1], el[2], pB[0], pB[1], pB[2]);
      scisRot.pivots[0].position.set(pA[0], pA[1], pA[2]);
      scisRot.pivots[1].position.set(el[0], el[1], el[2]);
      scisRot.pivots[2].position.set(pB[0], pB[1], pB[2]);
    }
    // stationary anti-rotation scissors: housing bracket -> stationary plate ear
    {
      pA[0] = 0;
      pA[1] = -1.05;
      pA[2] = 0.15;
      const ez = 0.44;
      pB[0] = 0;
      pB[1] = planeY(plane, 0, ez);
      pB[2] = ez;
      hint[0] = 1;
      hint[1] = 0;
      hint[2] = 0;
      elbow(pA, pB, SC_L_FIX, hint, el);
      setBar(scisFix.a, pA[0], pA[1], pA[2], el[0], el[1], el[2]);
      setBar(scisFix.b, el[0], el[1], el[2], pB[0], pB[1], pB[2]);
      scisFix.pivots[0].position.set(pA[0], pA[1], pA[2]);
      scisFix.pivots[1].position.set(el[0], el[1], el[2]);
      scisFix.pivots[2].position.set(pB[0], pB[1], pB[2]);
    }

    // tip-path-plane disc: y = y0 + fa*x + fb*z
    {
      const y0 = (G.R - 0.1) * Math.sin(cone);
      discG.position.set(0, y0, 0);
      nrm.set(-fa, 1, -fb).normalize();
      discG.quaternion.copy(tq.setFromUnitVectors(UP, nrm));
      const showP = !Number.isNaN(out.psiP);
      const showF = !Number.isNaN(out.psiF);
      markP.visible = showP;
      markF.visible = showF;
      if (showP) {
        const a = out.psiP * DEG;
        markP.position.set(G.R * Math.sin(a), 0.02, G.R * Math.cos(a));
      }
      if (showF) {
        const a = out.psiF * DEG;
        markF.position.set(G.R * Math.sin(a), 0.02, G.R * Math.cos(a));
      }
    }

    // thrust, yaw, tail rotor
    const thrust = clamp(out.theta0 / 16, 0, 1);
    out.thrust = thrust;
    const tailT = clamp(0.5 - 0.5 * S.u, 0, 1);
    const torque = 0.5 + 0.5 * S.c;
    out.tailT = tailT;
    out.yawRate = 0.35 * (tailT - torque) * 2;
    yaw += out.yawRate * dt;
    tailHub.rotation.x = tailSpin;
    for (const pg of tailPitchG) pg.rotation.y = tailT * 14 * DEG;
    {
      const L = 0.1 + 0.9 * tailT;
      tailShaft.scale.set(1, L, 1);
      tailShaft.position.set(0.12 + L / 2, 0, 0);
      tailShaft.rotation.z = -Math.PI / 2;
      tailHead.position.set(0.12 + L + 0.0, 0, 0);
      tailHead.rotation.z = -Math.PI / 2;
    }

    // fuselage follows disc tilt slowly (visual effect)
    tiltP = damp(tiltP, -0.8 * fb, 1.6, dt);
    tiltR = damp(tiltR, 0.8 * fa, 1.6, dt);
    pivot.rotation.order = 'YXZ';
    pivot.rotation.set(tiltP, yaw, tiltR);

    pivot.updateMatrixWorld(true);

    // downwash
    {
      tN.set(0, 1, 0).transformDirection(discG.matrixWorld);
      speedNow = 0.5 + 3.4 * thrust * thrust + 0.4;
      const n = Math.round(60 + 300 * thrust);
      flow.count = n;
      const spin = Math.max(0.15, inp.rotorFrac);
      const tdt = dt * (0.4 + 0.6 * spin);
      for (let i = 0; i < n; i++) {
        if (plife[i] === 0) spawn(i, Math.random() * 1.6);
        page[i] += tdt;
        if (page[i] > plife[i] || pp[i * 3 + 1] < GROUND) spawn(i, 0);
        const o = i * 3;
        pp[o] += pv[o] * tdt;
        pp[o + 1] += pv[o + 1] * tdt;
        pp[o + 2] += pv[o + 2] * tdt;
        const sp = Math.hypot(pv[o], pv[o + 1], pv[o + 2]) || 1;
        const ux = pv[o] / sp;
        const uy = pv[o + 1] / sp;
        const uz = pv[o + 2] / sp;
        // x axis perpendicular to u (helper axis least aligned with u)
        let xx: number, xy: number, xz: number;
        if (Math.abs(ux) < 0.9) {
          xx = 0; xy = uz; xz = -uy; // cross((1,0,0)... simplified helper
        } else {
          xx = -uz; xy = 0; xz = ux;
        }
        const xl = Math.hypot(xx, xy, xz) || 1;
        xx /= xl; xy /= xl; xz /= xl;
        const zx = xy * uz - xz * uy;
        const zy = xz * ux - xx * uz;
        const zz = xx * uy - xy * ux;
        const w = 0.011;
        const len = 0.1 + 0.11 * sp;
        const m = i * 16;
        flowM[m] = xx * w; flowM[m + 1] = xy * w; flowM[m + 2] = xz * w; flowM[m + 3] = 0;
        flowM[m + 4] = ux * len; flowM[m + 5] = uy * len; flowM[m + 6] = uz * len; flowM[m + 7] = 0;
        flowM[m + 8] = zx * w; flowM[m + 9] = zy * w; flowM[m + 10] = zz * w; flowM[m + 11] = 0;
        flowM[m + 12] = pp[o]; flowM[m + 13] = pp[o + 1]; flowM[m + 14] = pp[o + 2]; flowM[m + 15] = 1;
        // fade in quickly, then fade out with distance travelled
        const k = Math.min(1, page[i] / plife[i]);
        const f = Math.min(1, k * 8) * (1 - k) * (1 - k * 0.3);
        flowC[o] = 0.55 * f; flowC[o + 1] = 0.8 * f; flowC[o + 2] = 1.0 * f;
      }
      flow.instanceMatrix.needsUpdate = true;
      (flow.instanceColor as THREE.InstancedBufferAttribute).needsUpdate = true;
    }

    out.c = S.c;
    out.f = S.f;
    out.r = S.r;
    out.u = S.u;
  };

  // ------------------------------------------------------------ labels
  interface LabelSpec {
    id: string;
    label: Label;
    core: boolean;
    dx: number;
    dy: number;
    extra: boolean;
    nudge: number;
    line: HTMLElement | null;
    tag: HTMLElement | null;
    w: number;
  }
  const labels: LabelSpec[] = [];
  let labelMode: 'core' | 'all' | 'off' = 'core';
  let labelClick: ((id: string) => void) | null = null;
  const clickHandlers: Array<[HTMLElement, () => void]> = [];
  const addL = (id: string, text: string, target: THREE.Object3D, off: THREE.Vector3, dx: number, dy: number, core: boolean): void => {
    const lb = addLabel(target, labels.length + 1, text, off, { leader: { dx, dy } });
    const tag = lb.element.querySelector<HTMLElement>('.cl-tag');
    if (tag) {
      tag.style.cursor = 'pointer';
      const fn = (): void => labelClick?.(id);
      tag.addEventListener('click', fn);
      clickHandlers.push([tag, fn]);
    }
    labels.push({ id, label: lb, core, dx, dy, extra: true, nudge: 0, line: lb.element.querySelector('.cl-line'), tag, w: 0 });
  };
  const V3 = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
  addL('rotPlate', '회전 사판', rotG, V3(0.3, 0.04, 0.2), 72, -56, true);
  addL('statPlate', '고정 사판', statG, V3(-0.36, -0.03, 0.1), -78, 40, true);
  addL('servo', '서보 액추에이터', servoRods[0], V3(0, 0, 0), -34, 70, true);
  addL('link', '피치 링크', blades[1].link, V3(0, 0, 0), 84, 10, true);
  addL('blade', '로터 블레이드', blades[0].pitchG, V3(0, 0, 1.9), 60, -44, true);
  addL('hub', '로터 허브', hubRoot, V3(0, 0.2, 0), -64, -46, true);
  addL('tail', '테일 로터', tailG, V3(0, 0, 0), 60, -50, true);
  addL('horn', '피치 혼', blades[3].pitchG, V3(G.LH * 0.6, 0, 0.1), -80, -20, false);
  addL('scissors', '가위 링크 (회전)', scisRot.pivots[1], V3(0, 0, 0), 86, 34, false);
  addL('mast', '마스트', frame, V3(0, -0.5, 0), -70, 30, false);
  addL('fuselage', '동체', frame, V3(0.6, -2.1, -0.9), 60, 40, false);
  addL('mPitch', '최대 피치', markP, V3(0, 0, 0), 46, -30, true);
  addL('mFlap', '디스크 최고점', markF, V3(0, 0, 0), -52, -30, true);
  const mP = labels[labels.length - 2];
  const mF = labels[labels.length - 1];

  const applyLabelVis = (): void => {
    for (const l of labels) {
      const on = (labelMode === 'all' || (labelMode === 'core' && l.core)) && l.extra;
      l.label.setVisible(on);
    }
  };
  applyLabelVis();

  const lp = new THREE.Vector3();
  const TAG_H = 24;
  const placed: Array<[number, number, number, number]> = [];
  const order = [...labels].sort((a, b) => Number(b.core) - Number(a.core));
  const arrangeLabels = (dt: number): void => {
    if (labelMode === 'off') return;
    mP.extra = !Number.isNaN(out.psiP);
    mF.extra = !Number.isNaN(out.psiF);
    applyLabelVis();
    const w = V.renderer.domElement.clientWidth;
    const hh = V.renderer.domElement.clientHeight;
    if (w < 2) return;
    placed.length = 0;
    for (const l of order) {
      if (!l.extra || (labelMode === 'core' && !l.core)) continue;
      if (!l.tag || !l.line) continue;
      if (l.w === 0) l.w = l.tag.offsetWidth;
      const tw = l.w || 90;
      l.label.object.getWorldPosition(lp);
      lp.project(V.camera);
      const ax = (lp.x * 0.5 + 0.5) * w;
      const ay = (-lp.y * 0.5 + 0.5) * hh;
      const x0 = l.dx >= 0 ? ax + l.dx : ax + l.dx - tw;
      const overlaps = (cy: number): boolean => {
        for (const p of placed) if (x0 < p[2] + 4 && x0 + tw + 4 > p[0] && cy - TAG_H / 2 < p[3] && cy + TAG_H / 2 > p[1]) return true;
        return false;
      };
      let best = 0;
      const base = ay + l.dy;
      if (overlaps(base)) {
        for (let k = 1; k <= 10; k++) {
          const s = k * (TAG_H + 2) * (l.dy >= 0 ? 1 : -1);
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
      const len = Math.hypot(l.dx, dy);
      l.line.style.width = `${len}px`;
      l.line.style.transform = `rotate(${Math.atan2(dy, l.dx)}rad)`;
      l.tag.style.top = `${dy}px`;
    }
  };
  const unsub = V.onUpdate((dt) => arrangeLabels(dt));

  // ------------------------------------------------------------ picking + highlight
  let bodyOn = true;
  let activePick: THREE.Object3D[] = [];
  const rebuildPick = (): void => {
    activePick = pickables.filter((p) => bodyOn || !p.body).map((p) => p.obj);
  };
  rebuildPick();

  const setHighlight = (hover: string | null, selected: string | null): void => {
    for (const [id, ms] of partMats) {
      const v = id === selected ? 0.55 : id === hover ? 0.35 : 0;
      for (const m of ms) {
        m.emissive.setHex(0xff7a1a);
        m.emissiveIntensity = v;
      }
    }
  };

  // initial pose
  update({ c: 0, f: 0, r: 0, u: 0, rotorFrac: 0 }, 0);
  for (let i = 0; i < NP; i++) plife[i] = 0;

  return {
    out,
    update,
    pick(cx, cy) {
      const hit = V.pickAt(cx, cy, activePick);
      let o: THREE.Object3D | null = hit?.object ?? null;
      while (o && !o.userData.part) o = o.parent;
      return o ? (o.userData.part as string) : null;
    },
    setHighlight,
    setBody(on) {
      bodyOn = on;
      bodyG.visible = on;
      rebuildPick();
    },
    setLabelMode(m) {
      labelMode = m;
      applyLabelVis();
    },
    setLabelsActive(id) {
      for (const l of labels) l.label.setActive(l.id === id);
    },
    onLabelClick(fn) {
      labelClick = fn;
    },
    setView(m) {
      viewScaleT = m === 'close' ? 0.35 : 1;
    },
    getBounds(box) {
      pivot.updateWorldMatrix(true, true);
      return box.setFromObject(pivot);
    },
    resetYaw() {
      yaw = 0;
    },
    dispose() {
      unsub();
      for (const [e, fn] of clickHandlers) e.removeEventListener('click', fn);
      for (const l of labels) l.label.dispose();
      labels.length = 0;
      flow.removeFromParent();
      streakGeo.dispose();
      streakMat.dispose();
      flow.dispose();
      for (const m of [arrowMat, discMat, ringMat]) m.dispose();
      disposeObject3D(pivot);
      pivot.removeFromParent();
    },
  };
}
