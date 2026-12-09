import * as THREE from 'three';
import { addLabel, type Label } from '../../core/labels';
import { FlowSystem } from '../../core/flow';
import { damp } from '../../core/math';
import type { Viewer } from '../../core/Viewer';
import { h, slider, segmented, card } from '../../ui/controls';
import { isPhone } from '../../ui/layout';
import { gearGeometryX, meshAngle, disposeGearCache } from './gearGeo';
import { Highlighter, makeMats, disposeGroup, RPM_TO_RAD, type Section, type Mats, type LabelMode, type SectionCtx } from './common';
import { PART_INFO, BOX_EDU, SECTION_INTRO } from './content';

const M = 0.004;
const W = 0.012;
const C = (M * 52) / 2; // 0.104 centre distance of every pair (Zc + Zo = 52)
const SLOW = 0.01; // visual slow motion: 1/100
const Z_IN = 20;
const Z_CI = 32;
const BASE = Z_CI / Z_IN;
const R_SHAFT = 0.012;
const SLIDE = 0.008; // sleeve stops flush at the gear face (0.01 pushed it 2 mm into the gear body)
// reverse: tooth sum 46 < 52 -> tip circles keep a gap; the idler bridges it
const Z_RC = 13;
const Z_RO = 33;
const Z_IDLER = 17;

type Sel = 'N' | '1' | '2' | '3' | '4' | '5' | 'R';
interface Pair {
  id: 'g1' | 'g2' | 'g3' | 'g5' | 'gR';
  name: string;
  zc: number;
  zo: number;
  x: number;
  sync: 'sync12' | 'sync34' | 'sync5R';
  side: -1 | 1;
}
const PAIRS: Pair[] = [
  { id: 'g3', name: '3단', zc: 28, zo: 24, x: -0.024, sync: 'sync34', side: 1 },
  { id: 'g5', name: '5단', zc: 35, zo: 17, x: 0.026, sync: 'sync5R', side: -1 },
  { id: 'gR', name: '후진', zc: Z_RC, zo: Z_RO, x: 0.066, sync: 'sync5R', side: 1 },
  { id: 'g2', name: '2단', zc: 22, zo: 30, x: 0.096, sync: 'sync12', side: -1 },
  { id: 'g1', name: '1단', zc: 16, zo: 36, x: 0.136, sync: 'sync12', side: 1 },
];
const SYNCS = [
  { id: 'sync34' as const, x: -0.044, name: '3/4단 슬리브' },
  { id: 'sync5R' as const, x: 0.046, name: '5/R단 슬리브' },
  { id: 'sync12' as const, x: 0.116, name: '1/2단 슬리브' },
];
const X_IN = -0.064;
const X_DIRECT = X_IN + W / 2 + 0.004; // dog ring centre on the input gear (4th = direct drive)

/** gear ratio of selected gear (positive number); R reported as 4.06 with reversed direction */
const ratioOf = (p: Pair): number => BASE * (p.zo / p.zc);

export function createSectionB(): Section {
  const mats = makeMats();
  const hl = new Highlighter(mats);
  const group = new THREE.Group();
  const labels: Label[] = [];
  const geos: THREE.BufferGeometry[] = [];
  // power-path look: engaged pair glows orange, shafts get a faint tint, idle gears fade back
  const pathMat = new THREE.MeshStandardMaterial({ color: 0xd9a47a, metalness: 0.6, roughness: 0.4, emissive: new THREE.Color(0xff7a1a), emissiveIntensity: 0.35 });
  const shaftTint = new THREE.MeshStandardMaterial({ color: 0x6b757c, metalness: 0.6, roughness: 0.5, emissive: new THREE.Color(0xff7a1a), emissiveIntensity: 0.08 });
  const dimMat = new THREE.MeshStandardMaterial({ color: 0x6b747a, metalness: 0.5, roughness: 0.55, transparent: true, opacity: 0.55 });
  const GEAR_IDS = new Set(['constMesh', 'g1', 'g2', 'g3', 'g4', 'g5', 'gR', 'idler']);
  const SHAFT_IDS = new Set(['inputShaft', 'counterShaft', 'outputShaft']);

  // ---- helpers
  const shaftGeo = new THREE.CylinderGeometry(1, 1, 1, 24).rotateZ(-Math.PI / 2);
  geos.push(shaftGeo);
  const addShaft = (id: string, x0: number, x1: number, y: number, r: number, mat: THREE.Material): THREE.Group => {
    const spin = new THREE.Group();
    const m = new THREE.Mesh(shaftGeo, mat);
    m.scale.set(x1 - x0, r, r);
    m.position.x = (x0 + x1) / 2;
    // yellow key marker so the rotation is visible
    const key = new THREE.Mesh(keyGeo, keyMat);
    key.scale.set(Math.min(0.1, (x1 - x0) * 0.6), 1, 1);
    key.position.set((x0 + x1) / 2, r, 0);
    spin.add(m, key);
    spin.position.y = y;
    group.add(spin);
    hl.add(m, id, mat);
    return spin;
  };
  const keyGeo = new THREE.BoxGeometry(1, 0.0035, 0.0035);
  const keyMat = new THREE.MeshBasicMaterial({ color: 0xffc21a });
  geos.push(keyGeo);

  const gearGroup = (id: string, z: number, mat: THREE.Material, x: number, y: number, zp = 0, bore = 0.014): THREE.Group => {
    const spin = new THREE.Group();
    const mesh = new THREE.Mesh(gearGeometryX({ m: M, z, width: W, bore, chamfer: 0.1 }), mat);
    spin.add(mesh);
    spin.position.set(x, y, zp);
    group.add(spin);
    hl.add(mesh, id, mat);
    return spin;
  };

  // ---- shafts
  const spinIn = addShaft('inputShaft', -0.17, -0.0505, 0, R_SHAFT, mats.dark);
  const spinCtr = addShaft('counterShaft', -0.1, 0.17, -C, R_SHAFT, mats.dark);
  const spinOut = addShaft('outputShaft', -0.0495, 0.215, 0, R_SHAFT, mats.dark);

  // ---- constant mesh pair
  const gIn = gearGroup('constMesh', Z_IN, mats.steel, X_IN, 0, 0, 0.012);
  const gCi = gearGroup('constMesh', Z_CI, mats.steel, X_IN, -C, 0, 0.012);

  // ---- pairs
  interface PairViz { p: Pair; ctr: THREE.Group; out: THREE.Group; dog: THREE.Mesh; }
  const dogGeo = new THREE.CylinderGeometry(0.0195, 0.0195, 0.008, 24, 1, true).rotateZ(-Math.PI / 2);
  geos.push(dogGeo);
  // dog ring on the output-facing side of the input gear: 4th gear locks input shaft to output shaft here
  const dogIn = new THREE.Mesh(dogGeo, mats.ti);
  dogIn.position.x = W / 2 + 0.004;
  gIn.add(dogIn);
  hl.add(dogIn, 'g4', mats.ti);
  const pv: PairViz[] = PAIRS.map((p) => {
    const ctr = gearGroup(p.id, p.zc, mats.steel, p.x, -C, 0, 0.012);
    const out = gearGroup(p.id, p.zo, mats.ti, p.x, 0, 0, 0.014);
    // dog ring on the inner side (towards the sleeve) of the free gear
    const dog = new THREE.Mesh(dogGeo, mats.ti);
    dog.position.x = (p.side < 0 ? 1 : -1) * (W / 2 + 0.004);
    out.add(dog);
    hl.add(dog, p.id, mats.ti);
    return { p, ctr, out, dog };
  });

  // ---- idler (reverse), located between counter gear and output reverse gear
  const d1 = (M * (Z_IDLER + Z_RO)) / 2; // idler - output
  const d2 = (M * (Z_RC + Z_IDLER)) / 2; // idler - counter
  const yIdler = -(C * C + d1 * d1 - d2 * d2) / (2 * C);
  const zIdler = Math.sqrt(d1 * d1 - yIdler * yIdler);
  const xR = PAIRS.find((p) => p.id === 'gR')!.x;
  const gIdler = gearGroup('idler', Z_IDLER, mats.bronze, xR, yIdler, zIdler, 0.006);
  const idlerShaft = new THREE.Mesh(shaftGeo, mats.dark);
  idlerShaft.scale.set(0.03, 0.006, 0.006);
  idlerShaft.position.set(xR, yIdler, zIdler);
  group.add(idlerShaft);
  hl.add(idlerShaft, 'idler', mats.dark);
  const betaCI = Math.atan2(zIdler, yIdler + C); // direction counter -> idler (y,z)
  const betaIO = Math.atan2(-zIdler, -yIdler); // idler -> output

  // ---- sync hubs + sleeves
  const hubGeo = new THREE.CylinderGeometry(0.0205, 0.0205, 0.012, 24).rotateZ(-Math.PI / 2);
  const prof = [
    [0.0215, -0.006], [0.027, -0.006], [0.027, -0.0025], [0.0225, -0.0025], [0.0225, 0.0025], [0.027, 0.0025], [0.027, 0.006], [0.0215, 0.006],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const sleeveGeo = new THREE.LatheGeometry(prof, 36).rotateZ(-Math.PI / 2);
  const forkGeo = new THREE.BoxGeometry(0.004, 0.02, 0.032);
  geos.push(hubGeo, sleeveGeo, forkGeo);
  interface SyncViz { id: 'sync12' | 'sync34' | 'sync5R'; x: number; grp: THREE.Group; spin: THREE.Group; hubSpin: THREE.Group; pos: number; target: number; }
  const syncs: SyncViz[] = SYNCS.map((s) => {
    const spin = new THREE.Group();
    const hub = new THREE.Mesh(hubGeo, mats.dark);
    spin.add(hub);
    spin.position.set(s.x, 0, 0);
    group.add(spin);
    const grp = new THREE.Group();
    grp.position.set(s.x, 0, 0);
    const sl = new THREE.Mesh(sleeveGeo, mats.bronze);
    // sleeve rotates with the output shaft: put it in a spin group updated each frame
    const sleeveSpin = new THREE.Group();
    sleeveSpin.add(sl);
    grp.add(sleeveSpin);
    const fork = new THREE.Mesh(forkGeo, mats.iron);
    fork.position.set(0, 0.04, 0);
    grp.add(fork);
    group.add(grp);
    hl.add(hub, s.id, mats.dark);
    hl.add(sl, s.id, mats.bronze);
    hl.add(fork, s.id, mats.iron);
    return { id: s.id, x: s.x, grp, spin: sleeveSpin, hubSpin: spin, pos: 0, target: 0 };
  });

  // ---- housing outline
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(0.4, 0.27, 0.19)),
    new THREE.LineBasicMaterial({ color: 0x3a4850, transparent: true, opacity: 0.8 }),
  );
  edges.position.set(0.025, -C / 2, 0.005);
  group.add(edges);
  geos.push(edges.geometry);
  const floor = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.006, 0.2), mats.iron);
  floor.position.set(0.025, -C - 0.095, 0);
  group.add(floor);
  geos.push(floor.geometry);

  // ---- labels (key / all / off, with simple screen-space overlap avoidance)
  interface LabViz { label: Label; anchor: THREE.Object3D; dx: number; dy: number; text: string; kind: 'shaft' | 'sleeve' | 'pair' | 'other'; ref?: string }
  const labViz: LabViz[] = [];
  const lab = (idx: number, text: string, x: number, y: number, z: number, dx: number, dy: number, kind: LabViz['kind'], ref?: string): void => {
    const a = new THREE.Object3D();
    a.position.set(x, y, z);
    group.add(a);
    const label = addLabel(a, idx, text, undefined, { leader: { dx, dy } });
    labels.push(label);
    labViz.push({ label, anchor: a, dx, dy, text, kind, ref });
  };
  lab(1, '입력축', -0.13, 0.012, 0, -20, -34, 'shaft');
  lab(2, '카운터축', 0.155, -C, 0, 30, 30, 'shaft');
  lab(3, '출력축', 0.2, 0.012, 0, 26, -30, 'shaft');
  lab(4, '상시 맞물림 20/32', X_IN, -C - 0.066, 0.006, -40, 28, 'other');
  lab(5, '3/4 슬리브', -0.044, 0.027, 0, -10, -42, 'sleeve', 'sync34');
  lab(6, '5/R 슬리브', 0.046, 0.027, 0, 6, -48, 'sleeve', 'sync5R');
  lab(7, '1/2 슬리브', 0.116, 0.027, 0, 6, -42, 'sleeve', 'sync12');
  lab(8, '후진 아이들러', xR, yIdler + 0.0, zIdler + 0.01, 30, 36, 'pair', 'gR');
  lab(9, '4단 직결', X_DIRECT, 0.03, 0, -30, -38, 'pair', 'g4');
  let gi = 10;
  for (const p of PAIRS) {
    if (p.id === 'gR') continue;
    lab(gi++, p.name, p.x, p.zo * M * 0.5 + 0.007, 0.0, 0, -22, 'pair', p.id);
  }
  let labMode: LabelMode = isPhone() ? 'off' : 'key';
  let sectionActive = false;
  let viewer: Viewer | null = null;
  const tmpV = new THREE.Vector3();
  /** priority: lower = more important */
  const prio = (l: LabViz): number => {
    const ap = activeSel();
    if (l.kind === 'pair' && ap && l.ref === ap.id) return 0;
    if (l.kind === 'sleeve' && ap && l.ref === ap.sync) return 1;
    if (l.kind === 'shaft') return 2;
    if (l.kind === 'sleeve') return 3;
    if (l.kind === 'pair') return 4;
    return 5;
  };
  const isKey = (l: LabViz): boolean => {
    const ap = activeSel();
    if (l.kind === 'shaft') return true;
    if (!ap) return l.kind === 'sleeve';
    return (l.kind === 'pair' && l.ref === ap.id) || (l.kind === 'sleeve' && l.ref === ap.sync);
  };
  const applyLabels = (): void => {
    const rects: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const order = labViz.map((l) => l).sort((a, b) => prio(a) - prio(b));
    const canvas = viewer?.renderer.domElement;
    const cam = viewer?.camera;
    const w = canvas?.clientWidth ?? 0;
    const hgt = canvas?.clientHeight ?? 0;
    for (const l of order) {
      let show = sectionActive && labMode !== 'off' && (labMode === 'all' || isKey(l));
      if (show && cam && w > 0) {
        l.anchor.getWorldPosition(tmpV).project(cam);
        const ax = (tmpV.x * 0.5 + 0.5) * w;
        const ay = (-tmpV.y * 0.5 + 0.5) * hgt;
        const tw = 34 + l.text.length * 7.5;
        const tx = ax + l.dx;
        const ty = ay + l.dy;
        const r = l.dx >= 0 ? { x0: tx, x1: tx + tw } : { x0: tx - tw, x1: tx };
        const rect = { ...r, y0: ty - 12, y1: ty + 12 };
        const hit = rects.some((q) => rect.x0 < q.x1 + 4 && rect.x1 > q.x0 - 4 && rect.y0 < q.y1 + 2 && rect.y1 > q.y0 - 2);
        if (hit) show = false;
        else rects.push(rect);
      }
      l.label.setVisible(show);
    }
  };
  // ---- power flow particles
  const FLOW_N = 70;
  const flow = new FlowSystem({ count: FLOW_N, size: 0.0017, blending: 'normal', opacity: 0.95, detail: 6 });
  (flow.mesh.material as THREE.Material).depthTest = false;
  flow.mesh.renderOrder = 20;
  group.add(flow.mesh);
  const PMAX = 10;
  const path = new Float32Array(PMAX * 3);
  const seg = new Float32Array(PMAX);
  let pathN = 0;
  let pathLen = 0;
  const setPath = (pts: number[]): void => {
    pathN = pts.length / 3;
    pathLen = 0;
    for (let i = 0; i < pts.length; i++) path[i] = pts[i];
    for (let i = 0; i < pathN - 1; i++) {
      const dx = path[3 * i + 3] - path[3 * i];
      const dy = path[3 * i + 4] - path[3 * i + 1];
      const dz = path[3 * i + 5] - path[3 * i + 2];
      seg[i] = Math.hypot(dx, dy, dz);
      pathLen += seg[i];
    }
  };

  // ---- state
  let sel: Sel = '3';
  let rpm = 2400;
  let thIn = 0;
  let thOut = 0;
  let wOut = 0;
  let flowS = 0;
  let lblT = 0;

  const activePair = (): Pair | null => (sel === 'N' || sel === '4' ? null : PAIRS.find((p) => p.id === (sel === 'R' ? 'gR' : (`g${sel}` as Pair['id']))) ?? null);
  /** id + sleeve of the engaged gear incl. the direct-drive 4th (no pair) */
  const activeSel = (): { id: string; sync: string } | null => (sel === '4' ? { id: 'g4', sync: 'sync34' } : activePair());

  let fly: SectionCtx['flyTo'] | null = null;
  /** slide the camera target (x only) to the engaged pair, 0.6 s */
  const flyToSel = (): void => {
    if (!viewer || !fly) return;
    const ap = activePair();
    const x = ap ? ap.x : sel === '4' ? 0.02 : 0.03;
    const gx = group.position.x;
    const t = viewer.controls.target;
    const p = viewer.camera.position;
    const dx = x - (t.x - gx);
    fly([p.x - gx + dx, p.y, p.z], [x, t.y, t.z], 0.6);
  };

  const applySel = (): void => {
    const ap = activePair();
    const act: string[] = ['constMesh', 'inputShaft', 'counterShaft'];
    for (const s of syncs) s.target = 0;
    const pts: number[] = [-0.16, 0, 0, X_IN, 0, 0, X_IN, -C, 0];
    if (sel === '4') {
      // direct drive: input -> dog ring -> sleeve -> output, countershaft gears unloaded
      act.length = 0;
      act.push('inputShaft', 'g4', 'sync34', 'outputShaft');
      syncs.find((s) => s.id === 'sync34')!.target = -1;
      pts.length = 0;
      pts.push(-0.16, 0, 0, X_DIRECT, 0, 0, 0.21, 0, 0);
    } else if (ap) {
      act.push(ap.id, ap.sync, 'outputShaft');
      if (ap.id === 'gR') act.push('idler');
      const sv = syncs.find((s) => s.id === ap.sync)!;
      sv.target = ap.side;
      pts.push(ap.x, -C, 0);
      if (ap.id === 'gR') pts.push(ap.x, yIdler, zIdler);
      pts.push(ap.x, 0, 0, 0.21, 0, 0);
    } else {
      pts.push(PAIRS[0].x, -C, 0);
      // neutral: power stops at the countershaft
    }
    hl.setActive(act);
    const on = new Set(act);
    for (const [id, meshes] of hl.byId) {
      for (const m of meshes) {
        const orig = (m.userData.orig ??= m.userData.base) as THREE.Material;
        if (GEAR_IDS.has(id)) {
          m.userData.base = on.has(id) ? orig : dimMat;
          m.userData.activeMat = pathMat;
        } else if (SHAFT_IDS.has(id)) {
          m.userData.activeMat = shaftTint;
        } else m.userData.activeMat = pathMat;
      }
    }
    hl.refresh();
    setPath(pts);
    refreshReadout();
    applyLabels();
  };

  // ---- control bar
  const selSeg = segmented<Sel>({
    ariaLabel: '변속 레버 위치',
    options: (['N', '1', '2', '3', '4', '5', 'R'] as Sel[]).map((v) => ({ value: v, label: v })),
    value: sel,
    onChange: (v) => {
      sel = v;
      applySel();
      flyToSel();
    },
  });
  const selWrap = h('div', { class: 'field' }, [h('div', { class: 'field-head' }, [h('span', { class: 'field-label', text: '변속 레버' })]), selSeg.el]);
  const sRpm = slider({ label: '엔진 회전수', min: 800, max: 6000, step: 100, value: rpm, unit: 'rpm', onInput: (v) => ((rpm = v), refreshReadout()) });

  // ---- rail panel
  const panel = h('div', { class: 'gx-panel' });
  const intro = h('div', { class: 'gx-intro' }, [h('h2', { text: SECTION_INTRO.box.title }), h('p', { text: SECTION_INTRO.box.sub })]);
  const rd = card('실시간 계기 · READOUT', '01');
  const kv = (label: string): { row: HTMLElement; val: HTMLElement } => {
    const val = h('b', { class: 'gx-val', text: '--' });
    return { row: h('div', { class: 'gx-row' }, [h('span', { text: label }), val]), val };
  };
  const rGear = kv('선택 기어');
  const rRatio = kv('전체 기어비 i');
  const rIn = kv('입력 (엔진)');
  const rOut = kv('출력축');
  const rTq = kv('토크 증폭');
  rd.body.append(rGear.row, rRatio.row, rIn.row, rOut.row, rTq.row);
  const freeCard = card('출력축 위 기어 회전수 · FREE GEARS', '02');
  const ORDER: Record<string, number> = { g1: 1, g2: 2, g3: 3, g4: 4, g5: 5, gR: 6 };
  const mkRow = (id: string, name: string, p: Pair | null): { id: string; p: Pair | null; row: HTMLElement; v: HTMLElement } => {
    const v = h('b', { class: 'gx-val', text: '--' });
    const row = h('div', { class: 'gx-row' }, [h('span', { text: name }), v]);
    return { id, p, row, v };
  };
  const freeRows = [...PAIRS.map((p) => mkRow(p.id, p.name, p)), mkRow('g4', '4단 (직결 도그)', null)].sort((a, b) => ORDER[a.id] - ORDER[b.id]);
  freeCard.body.append(
    h('p', { text: '선택되지 않은 기어도 출력축 위에서 각자의 속도로 헛돌고 있습니다. 고정된 기어만 출력축과 같은 속도입니다.' }),
    ...freeRows.map((r) => r.row),
  );
  const eduCard = card('변속기 구조 · LAYSHAFT', '03');
  eduCard.body.append(
    ...BOX_EDU.layout.map((t) => h('p', { text: t })),
    h('p', { text: BOX_EDU.sync }),
    h('p', { text: BOX_EDU.fifth }),
    h('p', { text: BOX_EDU.reverse }),
    h('div', { class: 'gx-note', text: BOX_EDU.ratios }),
    h('div', { class: 'fact', text: BOX_EDU.fact }),
  );
  const optCard = card('보조 설정 · OPTIONS', '00');
  optCard.body.append(sRpm.el);
  panel.append(intro, optCard.el, rd.el, freeCard.el, eduCard.el);

  const fmtRpm = (v: number): string => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(0)} rpm`;
  function refreshReadout(): void {
    const ap = activePair();
    const nCtr = (rpm * Z_IN) / Z_CI; // magnitude
    if (sel === '4') {
      rGear.val.textContent = '4단 · 직결 (입력축 ⇄ 출력축)';
      rRatio.val.textContent = '1.00 : 1 (직결)';
      rOut.val.textContent = fmtRpm(rpm);
      rTq.val.textContent = '×1.00 (카운터축 기어 무부하)';
    } else if (!ap) {
      rGear.val.textContent = 'N (중립) — 출력 연결 끊김';
      rRatio.val.textContent = '—';
      rOut.val.textContent = '0 rpm (정지)';
      rTq.val.textContent = '—';
    } else {
      const i = ratioOf(ap);
      rGear.val.textContent = `${ap.id === 'gR' ? 'R (후진)' : ap.name} · ${ap.zc}/${ap.zo}`;
      rRatio.val.textContent = `${i.toFixed(2)} : 1${ap.id === 'g5' ? ' (오버드라이브)' : ap.id === 'gR' ? ' (역방향)' : ''}`;
      rOut.val.textContent = fmtRpm((ap.id === 'gR' ? -1 : 1) * (rpm / i));
      rTq.val.textContent = `×${(i * 0.95).toFixed(2)} (η≈0.95)`;
    }
    rIn.val.textContent = `${rpm.toFixed(0)} rpm · 카운터축 ${nCtr.toFixed(0)} rpm`;
    for (const r of freeRows) {
      if (!r.p) {
        r.v.textContent = `${fmtRpm(rpm)}${sel === '4' ? ' · 직결' : ' · 입력축과 동일'}`;
        r.row.classList.toggle('is-on', sel === '4');
        continue;
      }
      const sign = r.p.id === 'gR' ? -1 : 1;
      const free = (rpm * Z_IN / Z_CI) * (r.p.zc / r.p.zo);
      const locked = ap === r.p;
      r.v.textContent = `${fmtRpm(sign * free)}${locked ? ' · 고정' : ' · 공회전'}`;
      r.row.classList.toggle('is-on', locked);
    }
  }

  applySel();
  for (const s of syncs) s.pos = s.target * SLIDE;

  return {
    id: 'box',
    group,
    cam: { pos: [0.24, 0.2, 0.62], target: [0.03, -0.045, 0] },
    gridY: -C - 0.101,
    panel,
    controls: [selWrap],
    bind: (ctx) => {
      viewer = ctx.viewer;
      fly = ctx.flyTo;
    },
    setLabelMode(m) {
      labMode = m;
      applyLabels();
    },
    hl,
    labels,
    update(dt) {
      lblT += dt;
      if (lblT > 0.15) {
        lblT = 0;
        if (sectionActive) applyLabels();
      }
      const wIn = rpm * RPM_TO_RAD * SLOW;
      thIn += wIn * dt;
      const ap = activePair();
      const wTarget = sel === '4' ? wIn : ap ? (ap.id === 'gR' ? -1 : 1) * (wIn / ratioOf(ap)) : 0;
      wOut = damp(wOut, wTarget, 6, dt);
      thOut += wOut * dt;

      // kinematic chain (angles about +X, measured from +Y toward +Z)
      const aIn = thIn;
      const aC = meshAngle(aIn, Z_IN, Z_CI, Math.PI);
      gIn.rotation.x = aIn;
      spinIn.rotation.x = aIn;
      gCi.rotation.x = aC;
      spinCtr.rotation.x = aC;
      spinOut.rotation.x = thOut;
      for (const s of syncs) {
        s.pos = damp(s.pos, s.target * SLIDE, 9, dt);
        s.grp.position.x = s.x + s.pos;
        s.spin.rotation.x = thOut;
        s.hubSpin.rotation.x = thOut;
      }
      for (const v of pv) {
        v.ctr.rotation.x = aC;
        if (v.p.id === 'gR') {
          const aId = meshAngle(aC, Z_RC, Z_IDLER, betaCI);
          gIdler.rotation.x = aId;
          v.out.rotation.x = meshAngle(aId, Z_IDLER, Z_RO, betaIO);
        } else {
          v.out.rotation.x = meshAngle(aC, v.p.zc, v.p.zo, 0);
        }
      }

      // power flow
      flowS += Math.abs(wIn) * dt * 2.2;
      if (pathLen > 0) {
        const n = ap || sel === '4' ? FLOW_N : 28;
        const spacing = pathLen / FLOW_N;
        for (let i = 0; i < FLOW_N; i++) {
          if (i >= n) {
            flow.hide(i);
            continue;
          }
          let s = (i * spacing + flowS) % pathLen;
          let k = 0;
          while (k < pathN - 2 && s > seg[k]) {
            s -= seg[k];
            k++;
          }
          const f = seg[k] > 0 ? s / seg[k] : 0;
          const x = path[3 * k] + (path[3 * k + 3] - path[3 * k]) * f;
          const y = path[3 * k + 1] + (path[3 * k + 4] - path[3 * k + 1]) * f;
          const z = path[3 * k + 2] + (path[3 * k + 5] - path[3 * k + 2]) * f;
          flow.setParticleXYZ(i, x, y, z, 1.0, 0.478, 0.102, 1);
        }
        flow.commit();
      }
    },
    info: (id) => PART_INFO[id] ?? null,
    setActive(a) {
      group.visible = a;
      sectionActive = a;
      applyLabels();
    },
    dispose() {
      for (const l of labels) l.dispose();
      flow.dispose();
      disposeGroup(group);
      for (const g of geos) g.dispose();
      (edges.material as THREE.Material).dispose();
      keyMat.dispose();
      pathMat.dispose();
      shaftTint.dispose();
      dimMat.dispose();
      disposeGearCache();
      mats.dispose();
    },
  };
}
