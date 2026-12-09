import * as THREE from 'three';
import { addLabel } from '../../core/labels';
import { h, slider, card } from '../../ui/controls';
import { gearGeometry, meshAngle } from './gearGeo';
import { Highlighter, makeMats, disposeGroup, RPM_TO_RAD, type Section, type Mats, type LabelMode } from './common';
import { PART_INFO, RATIO_EDU, SECTION_INTRO } from './content';

const M = 0.01; // module 10 mm (scene unit = 1 m)
const W = 0.05; // face width
const EFF = 0.97;

interface GearViz {
  root: THREE.Group;
  spin: THREE.Group;
  mesh: THREE.Mesh;
  hub: THREE.Mesh;
  dot: THREE.Mesh;
  ring: THREE.LineLoop;
  label: ReturnType<typeof addLabel>;
}

export function createSectionA(): Section {
  const mats: Mats = makeMats();
  const hl = new Highlighter(mats);
  const group = new THREE.Group();
  const own: THREE.Object3D[] = [group];

  // tone down the bright metal on the gear faces (dark site theme) 
  for (const m of [mats.steel, mats.dark]) {
    m.color.multiplyScalar(0.62);
    m.roughness = Math.max(m.roughness, 0.52);
    m.envMapIntensity = 0.55;
  }

  // dark bench plate (matte, so it reads as part of the dark background instead of a light-grey wall)
  const plateMat = new THREE.MeshStandardMaterial({ color: 0x151b1f, metalness: 0, roughness: 0.95 });
  const plate = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.78, 0.02), plateMat);
  plate.position.set(0, 0, -0.07);
  // Hidden: at the 3/4 camera the large backplate read as a tilted wall; the gears read better floating over the blueprint grid.
  plate.visible = false;
  group.add(plate);

  const dotGeo = new THREE.SphereGeometry(0.011, 12, 8);
  const dotMat = new THREE.MeshBasicMaterial({ color: 0x4fc3f7 });
  const ringPts = (() => {
    const p: number[] = [];
    for (let i = 0; i < 96; i++) p.push(Math.cos((i / 96) * Math.PI * 2), Math.sin((i / 96) * Math.PI * 2), 0);
    return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  })();
  const ringMat = new THREE.LineBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.45 });
  const hubGeo = new THREE.CylinderGeometry(1, 1, 1, 24).rotateX(Math.PI / 2);

  const mk = (id: 'gearIn' | 'gearOut', idx: number): GearViz => {
    const root = new THREE.Group();
    const spin = new THREE.Group();
    const mesh = new THREE.Mesh(gearGeometry({ m: M, z: 12, width: W, bore: 0.02 }), mats.steel);
    const hub = new THREE.Mesh(hubGeo, mats.dark);
    hub.scale.set(0.034, 0.034, 0.17);
    hub.position.z = -0.03;
    const dot = new THREE.Mesh(dotGeo, dotMat);
    spin.add(mesh, hub, dot);
    const ring = new THREE.LineLoop(ringPts, ringMat);
    ring.position.z = W / 2 + 0.002;
    root.add(spin, ring);
    hl.add(mesh, id, mats.steel);
    hl.add(hub, id, mats.dark);
    const label = addLabel(root, idx, id === 'gearIn' ? '구동 기어' : '피동 기어', new THREE.Vector3(0, 0, W / 2), { leader: { dx: idx === 1 ? -44 : 44, dy: -34 } });
    group.add(root);
    return { root, spin, mesh, hub, dot, ring, label };
  };
  const g1 = mk('gearIn', 1);
  const g2 = mk('gearOut', 2);
  // the blue dots are reference marks fixed to each gear (to see its rotation); name them on the model too
  const dotLabels = [g1, g2].map((g, i) => addLabel(g.dot, 3 + i, '기준점 (회전 확인)', undefined, { leader: { dx: i === 0 ? -40 : 40, dy: 30 } }));
  let active = true;
  let labMode: LabelMode = 'key';
  const applyLabels = (): void => {
    const on = active && labMode !== 'off';
    g1.label.setVisible(on);
    g2.label.setVisible(on);
    for (const l of dotLabels) l.setVisible(active && labMode === 'all');
  };

  // contact point marker
  const contact = new THREE.Mesh(new THREE.SphereGeometry(0.013, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff7a1a }));
  const halo = new THREE.Mesh(new THREE.SphereGeometry(0.026, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.25, depthWrite: false }));
  contact.add(halo);
  group.add(contact);

  // ---- state
  let z1 = 18;
  let z2 = 36;
  let rpm1 = 30;
  let t1 = 50;
  let theta = 0;
  let appliedZ1 = -1;
  let appliedZ2 = -1;

  const apply = (): void => {
    if (z1 !== appliedZ1) {
      appliedZ1 = z1;
      g1.mesh.geometry = gearGeometry({ m: M, z: z1, width: W, bore: 0.02 });
      g1.ring.scale.setScalar((M * z1) / 2);
      g1.dot.position.set(((M * z1) / 2 - 1.25 * M) * 0.72, 0, W / 2 + 0.002);
      g1.label.setText(`구동 기어 Z=${z1}`);
    }
    if (z2 !== appliedZ2) {
      appliedZ2 = z2;
      g2.mesh.geometry = gearGeometry({ m: M, z: z2, width: W, bore: 0.02 });
      g2.ring.scale.setScalar((M * z2) / 2);
      g2.dot.position.set(((M * z2) / 2 - 1.25 * M) * 0.72, 0, W / 2 + 0.002);
      g2.label.setText(`피동 기어 Z=${z2}`);
    }
    const c = (M * (z1 + z2)) / 2;
    g1.root.position.set(-c / 2, 0, 0);
    g2.root.position.set(c / 2, 0, 0);
    g1.label.object.position.set(0, (M * z1) / 2 + 0.01, W / 2);
    g2.label.object.position.set(0, (M * z2) / 2 + 0.01, W / 2);
    contact.position.set(-c / 2 + (M * z1) / 2, 0, W / 2 + 0.004);
  };

  // ---- controls (control bar)
  const sZ1 = slider({ label: '입력 기어 잇수 Z₁', min: 12, max: 40, step: 1, value: z1, onInput: (v) => ((z1 = v), apply(), readout()) });
  const sZ2 = slider({ label: '출력 기어 잇수 Z₂', min: 12, max: 60, step: 1, value: z2, onInput: (v) => ((z2 = v), apply(), readout()) });
  const sRpm = slider({ label: '입력 회전수', min: 10, max: 120, step: 5, value: rpm1, unit: 'rpm', onInput: (v) => ((rpm1 = v), readout()) });
  const sT = slider({ label: '입력 토크', min: 10, max: 200, step: 5, value: t1, unit: 'N·m', onInput: (v) => ((t1 = v), readout()) });

  // ---- rail panel
  const panel = h('div', { class: 'gx-panel' });
  const intro = h('div', { class: 'gx-intro' }, [h('h2', { text: SECTION_INTRO.ratio.title }), h('p', { text: SECTION_INTRO.ratio.sub })]);
  const rd = card('실시간 계기 · READOUT', '01');
  const kv = (label: string): { row: HTMLElement; val: HTMLElement } => {
    const val = h('b', { class: 'gx-val', text: '--' });
    return { row: h('div', { class: 'gx-row' }, [h('span', { text: label }), val]), val };
  };
  const rRatio = kv('기어비 i');
  rRatio.row.classList.add('gx-nowrap');
  const rIn = kv('입력 (구동)');
  const rOut = kv('출력 (피동)');
  const rTq = kv('출력 토크');
  const rP = kv('동력 (P = T·ω)');
  const mkBar = (label: string): { el: HTMLElement; fill: HTMLElement; in: HTMLElement; val: HTMLElement } => {
    const fill = h('div', { class: 'gx-fill' });
    const inn = h('div', { class: 'gx-in' });
    const val = h('b', { text: '' });
    return { el: h('div', { class: 'gx-bar' }, [h('div', { class: 'gx-bar-head' }, [h('span', { text: label }), val]), h('div', { class: 'gx-track' }, [fill, inn])]), fill, in: inn, val };
  };
  const bSpd = mkBar('속도 (출력 / 입력)');
  const bTrq = mkBar('토크 (출력 / 입력)');
  const legend = h('div', { class: 'gx-legend' }, [
    h('span', {}, [h('i', { class: 'gx-dot gx-dot-blue' }), '파란 점 = 기어에 고정된 기준점 (회전 확인용)']),
    h('span', {}, [h('i', { class: 'gx-dot gx-dot-orange' }), '주황 점 = 두 기어의 접촉점 (피치점)']),
  ]);
  rd.body.append(rRatio.row, rIn.row, rOut.row, rTq.row, rP.row, h('div', { class: 'gx-bars' }, [bSpd.el, bTrq.el]), legend);

  const trade = card('속도 vs 토크 · TRADE-OFF', '02');
  trade.body.append(
    h('dl', { class: 'kv' }, RATIO_EDU.formulas.flatMap(([a, b]) => [h('dt', { text: a }), h('dd', { text: b })])),
    ...RATIO_EDU.tradeoff.map((t) => h('p', { text: t })),
    h('div', { class: 'fact', text: RATIO_EDU.fact }),
  );
  const meshCard = card('맞물림 · MESH', '03');
  meshCard.body.append(h('p', { text: RATIO_EDU.mesh }));
  const optCard = card('입력 조건 · INPUT', '00');
  optCard.body.append(sRpm.el, sT.el);
  panel.append(intro, optCard.el, rd.el, trade.el, meshCard.el);

  let lastKey = '';
  const readout = (): void => {
    const i = z2 / z1;
    const n2 = rpm1 / i;
    const t2 = t1 * i * EFF;
    const key = `${z1}|${z2}|${rpm1}|${t1}`;
    if (key === lastKey) return;
    lastKey = key;
    const kind = i > 1.001 ? '감속 (토크 ↑)' : i < 0.999 ? '증속 (속도 ↑)' : '1:1';
    rRatio.val.textContent = `${i.toFixed(2)} : 1 (${z2}/${z1}) · ${kind}`;
    rIn.val.textContent = `${rpm1.toFixed(0)} rpm · ${t1.toFixed(0)} N·m`;
    rOut.val.textContent = `${n2.toFixed(1)} rpm (역방향)`;
    rTq.val.textContent = `${t2.toFixed(1)} N·m  (η=${EFF})`;
    rP.val.textContent = `${((t1 * rpm1 * RPM_TO_RAD) / 1000).toFixed(2)} → ${((t2 * n2 * RPM_TO_RAD) / 1000).toFixed(2)} kW`;
    // log-ish bars: width = out/in scaled in [0.1..10] -> 0..100%, centre line = 1:1
    const pos = (r: number): number => 50 + (Math.log10(Math.max(0.1, Math.min(10, r))) * 50);
    bSpd.fill.style.width = `${pos(1 / i)}%`;
    bTrq.fill.style.width = `${pos(i * EFF)}%`;
    bSpd.val.textContent = `×${(1 / i).toFixed(2)}`;
    bTrq.val.textContent = `×${(i * EFF).toFixed(2)}`;
  };
  apply();
  readout();

  return {
    id: 'ratio',
    group,
    cam: { pos: [0.5, 0.52, 0.95], target: [0, -0.02, 0] },
    gridY: -0.34,
    panel,
    controls: [sZ1.el, sZ2.el],
    hl,
    labels: [g1.label, g2.label, ...dotLabels],
    update(dt) {
      theta += rpm1 * RPM_TO_RAD * dt;
      const a1 = theta;
      const a2 = meshAngle(a1, z1, z2, 0);
      g1.spin.rotation.z = a1;
      g2.spin.rotation.z = a2;
      const pulse = 1 + 0.18 * Math.sin(performance.now() * 0.008);
      halo.scale.setScalar(pulse);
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
      g1.label.dispose();
      g2.label.dispose();
      for (const l of dotLabels) l.dispose();
      disposeGroup(group);
      ringPts.dispose();
      hubGeo.dispose();
      dotGeo.dispose();
      dotMat.dispose();
      ringMat.dispose();
      plateMat.dispose();
      mats.dispose();
      own.length = 0;
    },
  };
}
