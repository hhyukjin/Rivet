import * as THREE from 'three';
import { addLabel, type Label } from '../../core/labels';
import { loadPart } from '../../core/parts';
import { damp } from '../../core/math';
import { h, slider, segmented, card, toggle, button } from '../../ui/controls';
import type { Viewer } from '../../core/Viewer';
import { gearGeometry } from './gearGeo';
import { Highlighter, makeMats, disposeGroup, RPM_TO_RAD, type Section, type LabelMode, type SectionCtx } from './common';
import { PART_INFO, DIFF_EDU, SCENARIOS, SECTION_INTRO } from './content';

const DM = 0.006;
const Z_RING = 41;
const Z_DRV = 11;
const Z_SIDE = 14;
const Z_SPI = 10;
const RING_APEX_X = -0.007;
const WHEEL_X = 0.27; // schematic: wheels pulled in close so the differential stays the hero
const WHEEL_S = 0.66; // visual wheel scale (kinematics unaffected)
const WHEEL_R = 0.17 * WHEEL_S;
const TRACK = 1.5; // m (real car, for the top view)
const WHEEL_R_REAL = 0.32;

type Scn = 'straight' | 'left' | 'right' | 'slip';

/** Procedural stand-in for a brepkit bevel gear (canonical frame: axis +Z, heel at z=a0). */
function bevelFallback(z: number, a0: number, face: number, hub?: { r: number; len: number }): THREE.Object3D {
  const g = new THREE.Group();
  const gm = new THREE.Mesh(gearGeometry({ m: DM, z, width: face, bore: hub ? 0.0125 : 0, holes: 0 }));
  gm.position.z = a0 - face / 2;
  g.add(gm);
  if (hub) {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(hub.r, hub.r, hub.len, 20).rotateX(Math.PI / 2));
    c.position.z = a0 + hub.len / 2;
    g.add(c);
  }
  return g;
}

/** brepkit tessellation shares normals across sharp tooth edges; rebuild flat normals so teeth read crisply. */
function flatten(obj: THREE.Object3D): THREE.Object3D {
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      const g = m.geometry.toNonIndexed();
      g.deleteAttribute('normal');
      g.computeVertexNormals();
      m.geometry = g;
    }
  });
  return obj;
}

export async function createSectionC(): Promise<Section> {
  const mats = makeMats();
  const hl = new Highlighter(mats);
  const group = new THREE.Group();
  const labels: Label[] = [];
  const geos: THREE.BufferGeometry[] = [];
  const ownMats: THREE.Material[] = [];

  const [ring, drv, sideR, sideL, spiT, spiB, caseP] = await Promise.all([
    loadPart('diff_ring_gear', () => bevelFallback(Z_RING, 0.033, 0.01)),
    loadPart('diff_drive_pinion', () => bevelFallback(Z_DRV, 0.1227, 0.024, { r: 0.016, len: 0.17 })),
    loadPart('diff_side_gear', () => bevelFallback(Z_SIDE, 0.03, 0.016, { r: 0.026, len: 0.028 })),
    loadPart('diff_side_gear', () => bevelFallback(Z_SIDE, 0.03, 0.016, { r: 0.026, len: 0.028 })),
    loadPart('diff_pinion', () => bevelFallback(Z_SPI, 0.042, 0.014, { r: 0.016, len: 0.01 })),
    loadPart('diff_pinion', () => bevelFallback(Z_SPI, 0.042, 0.014, { r: 0.016, len: 0.01 })),
    loadPart('diff_case', () => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.176, 32).rotateZ(Math.PI / 2));
      return m;
    }),
  ]);

  for (const g of [ring, drv, sideR, sideL, spiT, spiB]) flatten(g);

  // ---------------------------------------------------------------- kinematic frames
  const caseG = new THREE.Group(); // rotates about +X with the carrier
  group.add(caseG);

  const orient = (parent: THREE.Object3D, q: THREE.Quaternion, pos: THREE.Vector3, obj: THREE.Object3D): THREE.Group => {
    const o = new THREE.Group();
    o.quaternion.copy(q);
    o.position.copy(pos);
    const spin = new THREE.Group();
    spin.add(obj);
    o.add(spin);
    parent.add(o);
    return spin;
  };
  const Z = new THREE.Vector3(0, 0, 1);
  const qRY = (deg: number): THREE.Quaternion => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (deg * Math.PI) / 180);
  const qRing = qRY(90);
  const qSideR = qRY(90);
  const qSideL = qRY(-90);
  const qTop = new THREE.Quaternion().setFromUnitVectors(Z, new THREE.Vector3(0, 1, 0));
  const qBot = new THREE.Quaternion().setFromUnitVectors(Z, new THREE.Vector3(0, -1, 0));
  const apexRing = new THREE.Vector3(RING_APEX_X, 0, 0);
  const o0 = new THREE.Vector3();

  // case + cross pin + ring (all rotate with the carrier)
  caseG.add(caseP);
  // cut-away: the case is clipped by a fixed world-space plane (keeps z <= 0, i.e. the half away from the camera) and made semi-transparent
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0.0);
  const mkCase = (src: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial => {
    const m = src.clone();
    m.side = THREE.DoubleSide;
    ownMats.push(m);
    return m;
  };
  const caseMat = mkCase(mats.iron);
  const caseHover = mkCase(mats.hover);
  const caseActive = mkCase(mats.active);
  const setCut = (on: boolean): void => {
    for (const m of [caseMat, caseHover, caseActive]) {
      m.clippingPlanes = on ? [clipPlane] : [];
      m.transparent = on;
      m.opacity = on ? 0.55 : 1;
      m.depthWrite = !on;
      m.needsUpdate = true;
    }
  };
  setCut(true);
  hl.add(caseP, 'case', caseMat);
  caseP.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      o.userData.hoverMat = caseHover;
      o.userData.activeMat = caseActive;
    }
  });
  const pinGeo = new THREE.CylinderGeometry(0.0062, 0.0062, 0.15, 12);
  geos.push(pinGeo);
  const pin = new THREE.Mesh(pinGeo, mats.dark);
  caseG.add(pin);
  hl.add(pin, 'case', mats.dark);
  const ringSpin = orient(caseG, qRing, apexRing, ring); // static in the carrier frame
  hl.add(ring, 'ring', mats.steel);
  const spiTopSpin = orient(caseG, qTop, o0, spiT);
  const spiBotSpin = orient(caseG, qBot, o0, spiB);
  hl.add(spiT, 'spider', mats.bronze);
  hl.add(spiB, 'spider', mats.bronze);

  // drive pinion + driveshaft (outside the carrier)
  const drvSpin = orient(group, new THREE.Quaternion(), apexRing, drv);
  hl.add(drv, 'drivePinion', mats.steel);
  const keyGeo = new THREE.BoxGeometry(0.0045, 0.0045, 1);
  const keyMat = new THREE.MeshBasicMaterial({ color: 0xffc21a });
  geos.push(keyGeo);
  ownMats.push(keyMat);
  const dsGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.05, 20).rotateX(Math.PI / 2);
  geos.push(dsGeo);
  const ds = new THREE.Mesh(dsGeo, mats.dark);
  ds.position.z = 0.2927 + 0.025;
  drvSpin.add(ds);
  hl.add(ds, 'drivePinion', mats.dark);
  const dsKey = new THREE.Mesh(keyGeo, keyMat);
  dsKey.scale.z = 0.035;
  dsKey.position.set(0.016, 0, 0.2927 + 0.025);
  drvSpin.add(dsKey);

  // side gears + axles + wheels (each side rotates as one rigid body about +X)
  const axleGeo = new THREE.CylinderGeometry(0.0115, 0.0115, 1, 20).rotateZ(Math.PI / 2);
  const TIRE_R = 0.17; // local radius (the wheel group is scaled by WHEEL_S afterwards)
  const tireGeo = new THREE.CylinderGeometry(TIRE_R, TIRE_R, 0.11, 48).rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.115, 0.115, 0.10, 32).rotateZ(Math.PI / 2);
  const capGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.125, 24).rotateZ(Math.PI / 2);
  const lugGeo = new THREE.CylinderGeometry(0.007, 0.007, 0.012, 8).rotateZ(Math.PI / 2);
  const treadGeo = new THREE.BoxGeometry(0.113, 0.004, 0.035);
  const swGeo = new THREE.TorusGeometry(TIRE_R - 0.004, 0.004, 6, 48).rotateY(Math.PI / 2);
  const swMat = new THREE.MeshStandardMaterial({ color: 0x56616a, roughness: 0.7, metalness: 0.1 });
  ownMats.push(swMat);
  geos.push(axleGeo, tireGeo, rimGeo, capGeo, lugGeo, treadGeo, swGeo);
  const orangeMat = new THREE.MeshBasicMaterial({ color: 0xff7a1a });
  ownMats.push(orangeMat);
  const tickGeo = new THREE.BoxGeometry(0.004, 0.03, 0.008);
  const stripeGeo = new THREE.BoxGeometry(0.08, 0.003, 0.012);
  const arcR = 0.128;
  const arcLen = Math.PI * 1.35;
  const arcGeo = new THREE.TorusGeometry(arcR, 0.0045, 8, 40, arcLen).rotateY(Math.PI / 2);
  const headGeo = new THREE.ConeGeometry(0.014, 0.036, 12);
  geos.push(tickGeo, arcGeo, headGeo, stripeGeo);
  const buildSide = (sx: 1 | -1, gear: THREE.Object3D, q: THREE.Quaternion): { rot: THREE.Group; spin: THREE.Group } => {
    const rot = new THREE.Group();
    group.add(rot);
    const spin = orient(rot, q, o0, gear);
    hl.add(gear, 'sideGear', mats.steel);
    const axle = new THREE.Mesh(axleGeo, mats.steel);
    axle.scale.set(WHEEL_X - 0.045, 1, 1);
    axle.position.x = sx * (0.045 + (WHEEL_X - 0.045) / 2);
    rot.add(axle);
    hl.add(axle, 'axle', mats.steel);
    const key = new THREE.Mesh(keyGeo, keyMat);
    key.rotation.y = Math.PI / 2;
    key.scale.z = 0.25;
    key.position.set(sx * 0.2, 0.0115, 0);
    rot.add(key);
    const w = new THREE.Group();
    w.position.x = sx * WHEEL_X;
    w.scale.setScalar(WHEEL_S);
    const tire = new THREE.Mesh(tireGeo, mats.rubber);
    const rim = new THREE.Mesh(rimGeo, mats.ti);
    const cap = new THREE.Mesh(capGeo, mats.dark);
    cap.position.x = sx * 0.004;
    w.add(tire, rim, cap);
    for (const fx of [0.055, -0.055]) {
      const sw = new THREE.Mesh(swGeo, swMat);
      sw.position.x = fx;
      w.add(sw);
    }
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const lug = new THREE.Mesh(lugGeo, mats.steel);
      lug.position.set(sx * 0.066, 0.06 * Math.cos(a), 0.06 * Math.sin(a));
      w.add(lug);
      hl.add(lug, 'wheel', mats.steel);
    }
    // spin markers on BOTH sidewalls (inner face is what the default camera sees): radial ticks + orange arrow along the rotation sense
    for (const fx of [sx * 0.0565, -sx * 0.0565]) {
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const t = new THREE.Mesh(tickGeo, i === 0 ? keyMat : orangeMat);
        t.position.set(fx, 0.152 * Math.cos(a), 0.152 * Math.sin(a));
        t.rotation.x = a;
        t.scale.y = i === 0 ? 1.5 : 1;
        w.add(t);
      }
      const arc = new THREE.Mesh(arcGeo, orangeMat);
      arc.position.x = fx;
      w.add(arc);
      const head = new THREE.Mesh(headGeo, orangeMat);
      head.position.set(fx, arcR * Math.sin(arcLen), -arcR * Math.cos(arcLen));
      head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, Math.cos(arcLen), Math.sin(arcLen)));
      w.add(head);
    }
    // orange stripes across the tread so the spin is readable from any side
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * Math.PI * 2 + Math.PI / 12;
      const st = new THREE.Mesh(stripeGeo, orangeMat);
      st.position.set(0, (TIRE_R + 0.0005) * Math.cos(a), (TIRE_R + 0.0005) * Math.sin(a));
      st.rotation.x = a;
      w.add(st);
    }
    const tread = new THREE.Mesh(treadGeo, keyMat);
    tread.position.y = TIRE_R + 0.001;
    w.add(tread);
    rot.add(w);
    hl.add(tire, 'wheel', mats.rubber);
    hl.add(rim, 'wheel', mats.ti);
    hl.add(cap, 'wheel', mats.dark);
    return { rot, spin };
  };
  const R = buildSide(1, sideR, qSideR);
  const L = buildSide(-1, sideL, qSideL);

  // ---------------------------------------------------------------- tooth phase solver
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpQ = new THREE.Quaternion();
  interface Mesh2 { ba: number; bb: number; rho: number; zb: number }
  const solve = (qa: THREE.Quaternion, apA: THREE.Vector3, qb: THREE.Quaternion, apB: THREE.Vector3, P: THREE.Vector3, zb: number): Mesh2 => {
    const beta = (q: THREE.Quaternion, ap: THREE.Vector3): number => {
      tmpA.copy(P).sub(ap).applyQuaternion(tmpQ.copy(q).invert());
      return Math.atan2(tmpA.y, tmpA.x);
    };
    const ba = beta(qa, apA);
    const bb = beta(qb, apB);
    const va = new THREE.Vector3().copy(Z).applyQuaternion(qa).cross(tmpB.copy(P).sub(apA));
    const vb = new THREE.Vector3().copy(Z).applyQuaternion(qb).cross(tmpB.copy(P).sub(apB));
    return { ba, bb, rho: va.dot(vb) / vb.dot(vb), zb };
  };
  const apply = (m: Mesh2, aa: number): number => m.bb - Math.PI / m.zb + m.rho * (aa - m.ba);
  const P_RING = new THREE.Vector3(0.026, 0, 0.123);
  const mRingDrv = solve(qRing, apexRing, new THREE.Quaternion(), apexRing, P_RING, Z_DRV);
  const mRTop = solve(qSideR, o0, qTop, o0, new THREE.Vector3(0.03, 0.042, 0), Z_SPI);
  const mRBot = solve(qSideR, o0, qBot, o0, new THREE.Vector3(0.03, -0.042, 0), Z_SPI);
  const mTopL = solve(qTop, o0, qSideL, o0, new THREE.Vector3(-0.03, 0.042, 0), Z_SIDE);
  const mBotL = solve(qBot, o0, qSideL, o0, new THREE.Vector3(-0.03, -0.042, 0), Z_SIDE);
  const phiR = 0; // side-gear R tooth phase (free choice)
  const phiL = apply(mTopL, apply(mRTop, phiR)); // side-gear L canonical angle at theta = 0
  if (import.meta.env.DEV) {
    const resid = apply(mBotL, apply(mRBot, phiR)) - phiL;
    const pitch = (2 * Math.PI) / Z_SIDE;
    (window as unknown as { __gearsDebug?: unknown }).__gearsDebug = { resid, residTeeth: ((resid / pitch) % 1 + 1) % 1, rhos: [mRingDrv.rho, mRTop.rho, mRBot.rho, mTopL.rho, mBotL.rho] };
  }
  R.spin.rotation.z = phiR;
  L.spin.rotation.z = phiL;

  // ---------------------------------------------------------------- state
  let scn: Scn = 'straight';
  let rpmC = 30;
  let turnR = 5;
  let thC = 0;
  let thL = 0;
  let thR = 0;
  let dS = 0; // (wR - wL)/2
  let wC = 0;
  let wL = 0;
  let wR = 0;

  // ---------------------------------------------------------------- labels
  const addL = (idx: number, text: string, target: THREE.Object3D, off: THREE.Vector3, dx: number, dy: number): void => {
    labels.push(addLabel(target, idx, text, off, { leader: { dx, dy } }));
  };
  addL(1, '구동 피니언 Z=11', group, new THREE.Vector3(0, 0, 0.2), -50, 44);
  addL(2, '링기어 Z=41', caseG, new THREE.Vector3(0, 0.125, 0.02), 70, -95);
  addL(3, '디퍼렌셜 케이스', caseG, new THREE.Vector3(0.02, -0.07, 0.05), 40, 34);
  addL(4, '스파이더 피니언', caseG, new THREE.Vector3(0, 0.045, 0), -90, -100);
  addL(5, '사이드 기어 (우)', group, new THREE.Vector3(0.04, 0, 0.04), 100, 85);
  addL(6, '사이드 기어 (좌)', group, new THREE.Vector3(-0.04, 0, 0.04), -110, 90);
  addL(7, '액슬', group, new THREE.Vector3(0.17, 0.012, 0), 20, -34);
  addL(8, '좌측 바퀴', group, new THREE.Vector3(-WHEEL_X, TIRE_R * WHEEL_S * 0.95, 0), 45, -40);
  addL(9, '우측 바퀴', group, new THREE.Vector3(WHEEL_X, TIRE_R * WHEEL_S * 0.95, 0), -45, -40);
  // key labels: ring gear, spider pinion, side gears, wheel rpm
  const KEY_LABELS = new Set([1, 3, 4, 5, 7, 8].map((i) => labels[i]));
  let labMode: LabelMode = 'key';
  let active = true;
  const applyLabels = (): void => {
    for (const l of labels) l.setVisible(active && (labMode === 'all' || (labMode === 'key' && KEY_LABELS.has(l))));
  };
  const labL = labels[7];
  const labR = labels[8];
  for (const l of [labL, labR]) {
    const t = l.element.querySelector('.cl-tag') as HTMLElement;
    t.style.fontWeight = '700';
  }

  // ---------------------------------------------------------------- UI
  const scnSeg = segmented<Scn>({
    ariaLabel: '주행 시나리오',
    options: SCENARIOS.map((s) => ({ value: s.value as Scn, label: s.label })),
    value: scn,
    onChange: (v) => {
      scn = v;
      refreshText();
    },
  });
  const scnWrap = h('div', { class: 'field' }, [h('div', { class: 'field-head' }, [h('span', { class: 'field-label', text: '시나리오' })]), scnSeg.el]);
  const sRpm = slider({ label: '케이스 회전수 (평균)', min: 10, max: 60, step: 5, value: rpmC, unit: 'rpm', onInput: (v) => (rpmC = v) });
  const sR = slider({ label: '회전 반경 R (차량 중심)', min: 3, max: 15, step: 0.5, value: turnR, unit: 'm', decimals: 1, onInput: (v) => ((turnR = v), refreshText()) });

  const tCut = toggle({ label: '케이스 단면', checked: true, onChange: (c) => setCut(c) });
  let secCtx: SectionCtx | null = null;
  const CLOSE_CAM = { pos: [0.27, 0.2, 0.2], target: [0.01, -0.01, 0.12] } as const;
  const btnClose = button('맞물림 클로즈업', () => secCtx?.flyTo(CLOSE_CAM.pos, CLOSE_CAM.target));
  const btnSide = button('사이드 기어 클로즈업', () => secCtx?.flyTo([0.12, 0.2, 0.3], [0, 0.01, 0]));

  const panel = h('div', { class: 'gx-panel' });
  const intro = h('div', { class: 'gx-intro' }, [h('h2', { text: SECTION_INTRO.diff.title }), h('p', { text: SECTION_INTRO.diff.sub })]);
  const scnCard = card('시나리오 · SCENARIO', '01');
  const scnDesc = h('p', { text: '' });
  scnCard.body.append(scnDesc);
  const kv = (label: string): { row: HTMLElement; val: HTMLElement } => {
    const val = h('b', { class: 'gx-val', text: '--' });
    return { row: h('div', { class: 'gx-row' }, [h('span', { text: label }), val]), val };
  };
  const rd = card('회전수 · READOUT', '02');
  const kC = kv('케이스 ω_케이스');
  const kL = kv('좌 바퀴 ω_좌');
  const kR = kv('우 바퀴 ω_우');
  const kS = kv('ω_좌 + ω_우');
  const kP = kv('스파이더 자전');
  rd.body.append(kC.row, kL.row, kR.row, kS.row, kP.row);

  const topCard = card('탑뷰 · TOP VIEW', '03');
  const cv = h('canvas', { class: 'gx-canvas', attrs: { 'aria-label': '코너링 탑뷰: 안쪽·바깥쪽 바퀴의 궤적 반경 비교', role: 'img' } });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const CW = 340;
  const CH = 210;
  cv.width = CW * dpr;
  cv.height = CH * dpr;
  cv.style.width = '100%';
  cv.style.aspectRatio = `${CW} / ${CH}`;
  topCard.body.append(cv);
  const ctx = cv.getContext('2d')!;
  ctx.scale(dpr, dpr);

  const eduCard = card('차동기어 원리 · WHY', '04');
  eduCard.body.append(
    ...DIFF_EDU.why.map((t) => h('p', { text: t })),
    h('h3', { class: 'gx-h3', text: '동력 흐름' }),
    h('ul', { class: 'gx-ul' }, DIFF_EDU.flow.map((t) => h('li', { text: t }))),
    h('div', { class: 'gx-note', text: DIFF_EDU.slip }),
    h('div', { class: 'fact', text: DIFF_EDU.fact }),
  );
  const optCard = card('보조 설정 · OPTIONS', '00');
  optCard.body.append(sRpm.el, sR.el, tCut.el, h('div', { class: 'gx-btnrow' }, [btnClose, btnSide]));
  panel.append(intro, scnCard.el, optCard.el, rd.el, topCard.el, eduCard.el);

  // top view -----------------------------------------------------------------
  let lastDraw = '';
  const drawTop = (): void => {
    const key = `${scn}|${turnR}|${rpmC}`;
    if (key === lastDraw) return;
    lastDraw = key;
    const c = ctx;
    c.clearRect(0, 0, CW, CH);
    c.fillStyle = '#10161A';
    c.fillRect(0, 0, CW, CH);
    const sc = 11; // px per metre
    const carX = CW / 2;
    const carY = CH - 52;
    const turn = scn === 'left' ? -1 : scn === 'right' ? 1 : 0;
    const cx = carX + turn * turnR * sc;
    // ground arcs
    c.lineWidth = 1;
    c.strokeStyle = '#2A353C';
    for (let i = 1; i < 5; i++) {
      c.beginPath();
      c.moveTo(0, i * 40);
      c.lineTo(CW, i * 40);
      c.stroke();
    }
    const rIn = turnR - TRACK / 2;
    const rOut = turnR + TRACK / 2;
    const wheelLabel = (x: number, y: number, t: string, col: string, align: CanvasTextAlign): void => {
      c.fillStyle = col;
      c.font = '600 10.5px "JetBrains Mono", monospace';
      c.textAlign = align;
      c.fillText(t, x, y);
    };
    const vOut = (rpmC * RPM_TO_RAD * WHEEL_R_REAL * 3.6) ;
    if (turn !== 0) {
      c.setLineDash([4, 3]);
      c.lineWidth = 1.5;
      for (const [r, col] of [[rIn, '#4FC3F7'], [rOut, '#FF7A1A'], [turnR, '#76838C']] as const) {
        c.strokeStyle = col;
        c.beginPath();
        c.arc(cx, carY, r * sc, 0, Math.PI * 2);
        c.stroke();
      }
      c.setLineDash([]);
      c.fillStyle = '#76838C';
      c.beginPath();
      c.arc(cx, carY, 3, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = '#3A4850';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(cx, carY);
      c.lineTo(carX, carY);
      c.stroke();
    } else {
      c.setLineDash([4, 3]);
      c.lineWidth = 1.5;
      c.strokeStyle = '#4FC3F7';
      for (const dx of [-TRACK / 2, TRACK / 2]) {
        c.beginPath();
        c.moveTo(carX + dx * sc, 0);
        c.lineTo(carX + dx * sc, carY);
        c.stroke();
      }
      c.setLineDash([]);
    }
    // car
    const bw = TRACK * sc;
    const bl = 4.2 * sc * 0.62;
    c.fillStyle = '#232D33';
    c.strokeStyle = '#3A4850';
    c.lineWidth = 1.2;
    c.beginPath();
    c.roundRect(carX - bw / 2 + 4, carY - bl, bw - 8, bl + 18, 6);
    c.fill();
    c.stroke();
    // wheels
    const wheel = (x: number, y: number, col: string): void => {
      c.fillStyle = col;
      c.fillRect(x - 3.5, y - 8, 7, 16);
    };
    const innerIsLeft = scn === 'left';
    const rearY = carY + 4;
    const frontY = carY - bl + 14;
    const lc = scn === 'slip' ? '#FF4D2E' : scn === 'straight' ? '#7BD389' : innerIsLeft ? '#4FC3F7' : '#FF7A1A';
    const rc = scn === 'slip' ? '#4FC3F7' : scn === 'straight' ? '#7BD389' : innerIsLeft ? '#FF7A1A' : '#4FC3F7';
    wheel(carX - bw / 2, rearY, lc);
    wheel(carX + bw / 2, rearY, rc);
    wheel(carX - bw / 2, frontY, '#76838C');
    wheel(carX + bw / 2, frontY, '#76838C');
    // heading arrow
    c.strokeStyle = '#E9EEF1';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(carX, carY - bl + 30);
    c.lineTo(carX, carY - bl + 10);
    c.moveTo(carX - 4, carY - bl + 15);
    c.lineTo(carX, carY - bl + 9);
    c.lineTo(carX + 4, carY - bl + 15);
    c.stroke();
    // text
    c.textBaseline = 'alphabetic';
    if (turn !== 0) {
      const vIn = (vOut * rIn) / turnR;
      const vO = (vOut * rOut) / turnR;
      wheelLabel(8, 16, `안쪽 R=${rIn.toFixed(2)} m · ${vIn.toFixed(1)} km/h`, '#4FC3F7', 'left');
      wheelLabel(8, 31, `바깥 R=${rOut.toFixed(2)} m · ${vO.toFixed(1)} km/h`, '#FF7A1A', 'left');
      wheelLabel(8, 46, `바깥/안쪽 속도비 ${(rOut / rIn).toFixed(2)}`, '#AEB9C0', 'left');
    } else if (scn === 'slip') {
      wheelLabel(8, 16, '좌: 진흙에 박혀 정지 (0)', '#FF4D2E', 'left');
      wheelLabel(8, 31, '우: 빙판에서 헛돎 (2× 속도)', '#4FC3F7', 'left');
      wheelLabel(8, 46, '차량: 거의 움직이지 못함', '#AEB9C0', 'left');
    } else {
      wheelLabel(8, 16, `두 바퀴 동일 · ${vOut.toFixed(1)} km/h`, '#7BD389', 'left');
      wheelLabel(8, 31, '궤적 반경: 무한대 (직진)', '#AEB9C0', 'left');
    }
  };

  const refreshText = (): void => {
    const s = SCENARIOS.find((x) => x.value === scn)!;
    scnDesc.textContent = s.desc;
    drawTop();
  };

  const fmt = (v: number): string => `${v < -0.05 ? '−' : ''}${Math.abs(v).toFixed(1)} rpm`;
  let uiT = 0;
  const refreshReadout = (): void => {
    const rpm = 1 / RPM_TO_RAD;
    kC.val.textContent = fmt(wC * rpm);
    kL.val.textContent = fmt(wL * rpm);
    kR.val.textContent = fmt(wR * rpm);
    kS.val.textContent = `${((wL + wR) * rpm).toFixed(1)} = 2 × ${(wC * rpm).toFixed(1)}`;
    kP.val.textContent = fmt(((wL - wR) / 2) * (Z_SIDE / Z_SPI) * rpm);
    const role = (left: boolean): string => {
      if (scn === 'left') return left ? '안쪽' : '바깥';
      if (scn === 'right') return left ? '바깥' : '안쪽';
      if (scn === 'slip') return left ? '진흙' : '빙판';
      return '';
    };
    const col = (left: boolean): string => {
      const r = role(left);
      return r === '안쪽' || r === '진흙' ? '#4FC3F7' : r === '바깥' || r === '빙판' ? '#FF7A1A' : '#E9EEF1';
    };
    labL.setText(`좌 ${role(true)} ${(wL * rpm).toFixed(1)} rpm`);
    labR.setText(`우 ${role(false)} ${(wR * rpm).toFixed(1)} rpm`);
    (labL.element.querySelector('.cl-tag') as HTMLElement).style.color = col(true);
    (labR.element.querySelector('.cl-tag') as HTMLElement).style.color = col(false);
  };
  refreshText();

  return {
    id: 'diff',
    group,
    cam: { pos: [0.05, 0.27, 0.76], target: [0, -0.045, 0] },
    gridY: -WHEEL_R - 0.002,
    panel,
    controls: [scnWrap],
    bind: (c) => {
      secCtx = c;
      (c.viewer as Viewer).renderer.localClippingEnabled = true;
    },
    hl,
    labels,
    update(dt) {
      // scenario targets
      const k = TRACK / (2 * turnR);
      const tgt = scn === 'left' ? k : scn === 'right' ? -k : scn === 'slip' ? 1 : 0;
      wC = rpmC * RPM_TO_RAD;
      dS = damp(dS, tgt * wC, 3.5, dt);
      wL = wC - dS;
      wR = wC + dS;
      thC += wC * dt;
      thL += wL * dt;
      thR += wR * dt;

      caseG.rotation.x = thC;
      R.rot.rotation.x = thR;
      L.rot.rotation.x = thL;
      // drive pinion: meshes with the ring (ring angle = theta_case)
      drvSpin.rotation.z = apply(mRingDrv, thC);
      // spiders mesh with the right side gear (angle relative to the carrier)
      const aRrel = thR - thC + phiR;
      spiTopSpin.rotation.z = apply(mRTop, aRrel);
      spiBotSpin.rotation.z = apply(mRBot, aRrel);
      ringSpin.rotation.z = 0;
      uiT += dt;
      if (uiT > 0.1) {
        uiT = 0;
        refreshReadout();
        drawTop();
      }
    },
    info: (id) => PART_INFO[id] ?? null,
    setLabelMode(m) {
      labMode = m;
      applyLabels();
    },
    setActive(a) {
      group.visible = a;
      active = a;
      applyLabels();
    },
    dispose() {
      for (const l of labels) l.dispose();
      disposeGroup(group);
      for (const g of geos) g.dispose();
      for (const m of ownMats) m.dispose();
      mats.dispose();
      clipPlane.constant = 0;
    },
  };
}
