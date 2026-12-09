import * as THREE from 'three';
import type { Page } from '../../router';
import { audio } from '../../core/audio';
import { HeliVoice } from './audio';
import { Viewer } from '../../core/Viewer';
import { DEG, clamp, damp, easeInOut } from '../../core/math';
import { createLayout, hudTag, isPhone, type PageLayout } from '../../ui/layout';
import { button, card, h, segmented, slider, toggle } from '../../ui/controls';
import { MiniChart, type ChartPath } from '../../ui/chart';
import { buildHeli, type HeliInput, type HeliScene } from './scene';
import { quiz } from '../../ui/quiz';
import { QUIZ, CONTROLS_CARD, KEYS_HINT, PARTS, PART_HINT, PHASE_CARD, PRESETS, TORQUE_CARD } from './content';
import './heli.css';

const SVG_NS = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
const setText = (el: HTMLElement | SVGElement, s: string): void => {
  if (el.textContent !== s) el.textContent = s;
};
const sgn = (v: number, d = 1): string => {
  if (Math.abs(v) < 0.5 * Math.pow(10, -d)) return (0).toFixed(d);
  return (v > 0 ? '+' : '−') + Math.abs(v).toFixed(d);
};
const CAM = {
  close: { pos: [2.7, 0.55, 3.1], target: [0, -0.5, 0] },
  full: { pos: [7.8, 2.6, 8.6], target: [-1.4, -1.5, 1.0] },
} as const;

export default function create(): Page {
  let viewer: Viewer | null = null;
  let layout: PageLayout | null = null;
  let heli: HeliScene | null = null;
  let chart: MiniChart | null = null;
  let unsub: (() => void) | null = null;
  const snd = audio.attach((c, o) => new HeliVoice(c, o));
  let panel: HTMLElement | null = null;
  const cleanups: Array<() => void> = [];

  return {
    mount(root) {
      layout = createLayout(root, {
        kicker: 'MODULE 04',
        title: '헬리콥터 로터 & 사판',
        subtitle: '조종간을 기울이면 왜 헬리콥터가 기울어지는가 — 컬렉티브·사이클릭 피치와 90° 위상 지연',
      });
      const L = layout;
      const V = new Viewer(L.canvasHost, { fov: 38, grid: true, gridSize: 30 });
      viewer = V;
      V.grid.position.y = -3.1;
      V.controls.minDistance = 0.8;
      V.controls.maxDistance = 40;
      V.keyLight.position.set(5, 8, 4);
      V.keyLight.intensity = 2.0;
      const hemi = new THREE.HemisphereLight(0xbfd4e0, 0x1a2024, 0.6);
      const fill = new THREE.DirectionalLight(0x9fc4dd, 0.8);
      fill.position.set(-5, 2, -4);
      V.scene.add(hemi, fill);
      V.camera.position.set(CAM.close.pos[0], CAM.close.pos[1], CAM.close.pos[2]);
      V.controls.target.set(CAM.close.target[0], CAM.close.target[1], CAM.close.target[2]);
      V.controls.update();

      const H = buildHeli(V);
      heli = H;
      const out = H.out;

      // ------------------------------------------------------------ state
      const T = { c: 0, f: 0, r: 0, u: 0 }; // targets
      let fracPct = 8; // slow-motion %
      let spring = false;
      let selected: string | null = null;
      let hover: string | null = null;
      let activePreset = 'hover';
      const held = new Set<string>();
      let dragPad = false;
      let dragLever = false;

      // ------------------------------------------------------------ cockpit overlay
      const stage = L.canvasHost.parentElement as HTMLElement;
      const lever = h('div', { class: 'hel-lever', attrs: { role: 'slider', tabindex: '0', 'aria-label': '컬렉티브 레버', 'aria-valuemin': '-100', 'aria-valuemax': '100', 'aria-valuenow': '0' } });
      const leverKnob = h('div', { class: 'hel-lever-knob' });
      lever.append(h('div', { class: 'hel-lever-rail' }), h('i', { class: 'hel-lever-mid' }), leverKnob);
      const leverVal = h('b', { text: '0%' });
      const pad = h('div', { class: 'hel-pad', attrs: { role: 'application', tabindex: '0', 'aria-label': '사이클릭 패드 (드래그하여 기울이기)' } });
      const padKnob = h('div', { class: 'hel-pad-knob' });
      pad.append(
        h('i', { class: 'hel-pad-h' }),
        h('i', { class: 'hel-pad-v' }),
        h('span', { class: 'hel-pad-t hel-pad-n', text: '전' }),
        h('span', { class: 'hel-pad-t hel-pad-s', text: '후' }),
        h('span', { class: 'hel-pad-t hel-pad-w', text: '좌' }),
        h('span', { class: 'hel-pad-t hel-pad-e', text: '우' }),
        padKnob,
      );
      const padVal = h('b', { text: '전 0 · 우 0' });
      const pedal = slider({
        label: '페달 (좌 ↔ 우)',
        min: -1,
        max: 1,
        step: 0.01,
        value: 0,
        format: (v) => (Math.abs(v) < 0.005 ? '중립' : v < 0 ? `좌 ${Math.round(-v * 100)}` : `우 ${Math.round(v * 100)}`),
        onInput: (v) => {
          T.u = v;
        },
      });
      pedal.el.classList.add('hel-pedal');
      panel = h('div', { class: 'hel-cockpit' }, [
        h('div', { class: 'hel-cp-row' }, [
          h('div', { class: 'hel-cp-col' }, [h('div', { class: 'hel-cp-title', text: '컬렉티브' }), lever, leverVal]),
          h('div', { class: 'hel-cp-col' }, [h('div', { class: 'hel-cp-title', text: '사이클릭' }), pad, padVal]),
        ]),
        pedal.el,
        h('div', { class: 'hel-keys', text: KEYS_HINT }),
      ]);
      stage.append(panel);

      const leverSet = (clientY: number): void => {
        const rc = lever.getBoundingClientRect();
        const k = clamp((clientY - rc.top - 10) / (rc.height - 20), 0, 1);
        T.c = Math.round((1 - 2 * k) * 100) / 100;
      };
      const onLeverDown = (e: PointerEvent): void => {
        dragLever = true;
        lever.setPointerCapture(e.pointerId);
        leverSet(e.clientY);
      };
      const onLeverMove = (e: PointerEvent): void => {
        if (dragLever) leverSet(e.clientY);
      };
      const onLeverUp = (): void => {
        dragLever = false;
      };
      lever.addEventListener('pointerdown', onLeverDown);
      lever.addEventListener('pointermove', onLeverMove);
      lever.addEventListener('pointerup', onLeverUp);
      lever.addEventListener('pointercancel', onLeverUp);

      const padSet = (cx: number, cy: number): void => {
        const rc = pad.getBoundingClientRect();
        let x = ((cx - rc.left) / rc.width) * 2 - 1;
        let y = ((cy - rc.top) / rc.height) * 2 - 1;
        const m = Math.hypot(x, y);
        if (m > 1) {
          x /= m;
          y /= m;
        }
        T.r = Math.round(x * 100) / 100;
        T.f = Math.round(-y * 100) / 100;
      };
      const onPadDown = (e: PointerEvent): void => {
        dragPad = true;
        pad.setPointerCapture(e.pointerId);
        padSet(e.clientX, e.clientY);
      };
      const onPadMove = (e: PointerEvent): void => {
        if (dragPad) padSet(e.clientX, e.clientY);
      };
      const onPadUp = (): void => {
        dragPad = false;
      };
      const onPadDbl = (): void => {
        T.f = 0;
        T.r = 0;
      };
      pad.addEventListener('pointerdown', onPadDown);
      pad.addEventListener('pointermove', onPadMove);
      pad.addEventListener('pointerup', onPadUp);
      pad.addEventListener('pointercancel', onPadUp);
      pad.addEventListener('dblclick', onPadDbl);

      // ------------------------------------------------------------ HUD
      const tagC = hudTag('컬렉티브', '');
      const tagY = hudTag('사이클릭', '');
      const tagR = hudTag('로터', '');
      L.hud.append(tagC.el, tagY.el, tagR.el);

      // ------------------------------------------------------------ rail 1: controls overview
      const c1 = card('조종 입력 개요', '01');
      const mkCtl = (info: { name: string; text: string }): { el: HTMLElement; live: HTMLElement } => {
        const live = h('div', { class: 'hel-live' });
        return { el: h('div', { class: 'hel-ctl' }, [h('h3', { text: info.name }), h('p', { text: info.text }), live]), live };
      };
      const ctlC = mkCtl(CONTROLS_CARD.collective);
      const ctlY = mkCtl(CONTROLS_CARD.cyclic);
      const ctlP = mkCtl(CONTROLS_CARD.pedal);
      const servoNames = ['서보 1 · 전방', '서보 2 · 우후방', '서보 3 · 좌후방'];
      const servoRows = servoNames.map((n) => {
        const fill = h('div', { class: 'hel-sfill' });
        const val = h('b', { text: '+0.0 mm' });
        const row = h('div', { class: 'hel-srow' }, [h('span', { text: n }), h('div', { class: 'hel-strack' }, [fill, h('i')]), val]);
        return { row, fill, val };
      });
      const servoBox = h('div', { class: 'hel-servos' }, [
        h('div', { class: 'hel-sub', text: '서보 로드 길이 변화 (호버링 대비)' }),
        ...servoRows.map((s) => s.row),
        h('p', { class: 'hel-note', text: '사판 지름 약 30 cm 기준 환산. 3개가 같이 움직이면 컬렉티브, 서로 다르게 움직이면 사이클릭입니다.' }),
      ]);
      const presetNote = h('div', { class: 'hel-pnote', text: PRESETS[0].note });
      c1.body.append(presetNote, ctlC.el, ctlY.el, ctlP.el, servoBox);

      // ------------------------------------------------------------ rail 2: azimuth-pitch chart + dial
      const c2 = card('방위각 – 피치 θ(ψ)', '02');
      chart = new MiniChart({ xMin: 0, xMax: 360, yMin: -10, yMax: 30, xLabel: 'ψ (°)  꼬리 0 → 우 90 → 앞 180 → 좌 270', yLabel: 'θ (°)', grid: 4 });
      chart.setAriaLabel('방위각에 따른 블레이드 피치와 플래핑 곡선');
      const nPts = out.curveP.length;
      const base: ChartPath = { points: [0, 8, 360, 8], color: '#76838C', width: 1, dash: [4, 4] };
      const pitchPath: ChartPath = { points: out.curveP, color: '#FF7A1A', width: 2.2 };
      const flapPath: ChartPath = { points: out.curveF, color: '#4FC3F7', width: 1.6 };
      const mkP: ChartPath = { points: [-999, 0, -999, 0], color: '#FF7A1A', width: 1, dash: [3, 3] };
      const mkF: ChartPath = { points: [-999, 0, -999, 0], color: '#4FC3F7', width: 1, dash: [3, 3] };
      const paths = [base, mkP, mkF, flapPath, pitchPath];
      chart.setPaths(paths);
      void nPts;
      const legend = h('div', { class: 'hel-legend' });
      legend.innerHTML =
        '<span><i style="background:#FF7A1A"></i>블레이드 피치 θ(ψ)</span><span><i style="background:#4FC3F7"></i>플래핑 β(ψ) (평균을 θ₀에 맞춰 표시)</span>';

      // azimuth dial (top view: nose up, tail down, rotor turns counter-clockwise)
      const dial = svg('svg', { viewBox: '-62 -62 124 124', 'aria-hidden': 'true', class: 'hel-dial-svg' });
      dial.append(svg('circle', { class: 'hd-ring', cx: '0', cy: '0', r: '52' }));
      for (let a = 0; a < 360; a += 30) {
        const r0 = a % 90 === 0 ? 44 : 48;
        const rad = a * DEG;
        dial.append(svg('line', { class: 'hd-tick', x1: String(Math.sin(rad) * r0), y1: String(Math.cos(rad) * r0), x2: String(Math.sin(rad) * 52), y2: String(Math.cos(rad) * 52) }));
      }
      const dtxt = (x: number, y: number, t: string, cls = 'hd-text'): void => {
        const e = svg('text', { class: cls, x: String(x), y: String(y) });
        e.textContent = t;
        dial.append(e);
      };
      dtxt(0, -55, '기수 180°');
      dtxt(0, 60, '꼬리 0°');
      dtxt(-46, 2, '좌 270°', 'hd-text hd-l');
      dtxt(46, 2, '우 90°', 'hd-text hd-r');
      // helicopter silhouette (nose up)
      dial.append(svg('path', { class: 'hd-heli', d: 'M0,-14 C6,-10 6,6 3,12 L2,30 L-2,30 L-3,12 C-6,6 -6,-10 0,-14 Z' }));
      const arc = svg('path', { class: 'hd-arc', d: '' });
      const bladeLines = [0, 1, 2, 3].map((k) => {
        const ln = svg('line', { class: k === 0 ? 'hd-blade1' : 'hd-blade', x1: '0', y1: '0', x2: '0', y2: '46' });
        return ln;
      });
      const spinG = svg('g', {});
      spinG.append(...bladeLines);
      const mP = svg('circle', { class: 'hd-mp', r: '5', cx: '0', cy: '0' });
      const mF = svg('circle', { class: 'hd-mf', r: '5', cx: '0', cy: '0' });
      const lowArrow = svg('line', { class: 'hd-low', x1: '0', y1: '0', x2: '0', y2: '0' });
      const mPt = svg('text', { class: 'hd-text hd-mpt', x: '0', y: '0' });
      mPt.textContent = '최대 피치';
      const mFt = svg('text', { class: 'hd-text hd-mft', x: '0', y: '0' });
      mFt.textContent = '디스크 최고';
      dial.append(arc, lowArrow, spinG, mP, mF, mPt, mFt, svg('circle', { class: 'hd-hub', cx: '0', cy: '0', r: '3' }));
      const dialRead = h('div', { class: 'hel-dial-read' });
      const rdTheta = h('b', { text: '8.0°' });
      const rdPsi = h('b', { text: '0°' });
      const rdP = h('b', { class: 'o', text: '—' });
      const rdF = h('b', { class: 'c', text: '—' });
      const rdLow = h('b', { text: '—' });
      dialRead.append(
        h('div', {}, [h('small', { text: '블레이드 1 방위각 ψ' }), rdPsi]),
        h('div', {}, [h('small', { text: '블레이드 1 피치 θ' }), rdTheta]),
        h('div', {}, [h('small', { text: '최대 피치 ψₚ' }), rdP]),
        h('div', {}, [h('small', { text: '디스크 최고점 ψf = ψₚ+90°' }), rdF]),
        h('div', {}, [h('small', { text: '디스크가 기우는 쪽' }), rdLow]),
      );
      const fit = h('div', { class: 'hel-fit' });
      c2.body.append(chart.el, legend, h('div', { class: 'hel-dial' }, [h('div', { class: 'hel-dial-box' }, [dial]), dialRead]), fit);

      // ------------------------------------------------------------ rail 3: phase lag
      const c3 = card(PHASE_CARD.title, '03');
      c3.body.append(
        h('p', { text: PHASE_CARD.lead }),
        h('ol', { class: 'hel-steps' }, PHASE_CARD.steps.map((s) => h('li', { text: s }))),
        h('div', { class: 'hel-note2', text: PHASE_CARD.note }),
      );

      // ------------------------------------------------------------ rail 4: part card
      const c4 = card('부품 정보', '04');
      c4.el.classList.add('part-card');
      const showPart = (id: string | null): void => {
        c4.body.textContent = '';
        const p = id ? PARTS[id] : null;
        if (!p) {
          c4.body.append(h('div', { class: 'empty-note' }, [h('strong', { text: '부품을 선택하세요' }), PART_HINT]));
          return;
        }
        c4.body.append(
          h('div', { class: 'part-name' }, [h('h3', { text: p.name }), h('small', { text: p.en.toUpperCase() })]),
          h('p', { text: p.role }),
          h('dl', { class: 'kv' }, [h('dt', { text: '재질' }), h('dd', { text: p.material })]),
          h('div', { class: 'part-fact' }, [h('b', { text: '알아두기' }), p.fact]),
        );
      };
      showPart(null);

      // ------------------------------------------------------------ rail 5: torque
      const c5 = card(TORQUE_CARD.title, '05');
      const torqueLive = h('div', { class: 'hel-live' });
      c5.body.append(...TORQUE_CARD.paragraphs.map((t) => h('p', { text: t })), h('div', { class: 'hel-note2', text: TORQUE_CARD.model }), torqueLive);

      L.rail.append(c1.el, c2.el, c3.el, c4.el, c5.el);
      const quizCard = card('확인 퀴즈', '06');
      const quizCtl = quiz(QUIZ, { title: '개념 확인' });
      quizCard.body.append(quizCtl.el);
      cleanups.push(() => quizCtl.dispose());
      L.rail.append(quizCard.el);

      // ------------------------------------------------------------ control bar
      const presetBtns = PRESETS.map((p) => {
        const b = button(p.label, () => applyPreset(p.id));
        b.classList.add('btn-sm');
        b.setAttribute('aria-pressed', String(p.id === activePreset));
        return b;
      });
      const rotorSl = slider({
        label: '슬로모션 (로터 회전 속도)',
        min: 0,
        max: 100,
        step: 1,
        value: fracPct,
        format: (v) => `${Math.round(v)}%`,
        onInput: (v) => {
          fracPct = v;
        },
      });
      const tBody = toggle({ label: '동체 표시', checked: true, onChange: (c) => H.setBody(c) });
      const tSpring = toggle({ label: '스틱 복귀', checked: false, onChange: (c) => (spring = c) });
      const labSeg = segmented<'core' | 'all' | 'off'>({
        ariaLabel: '라벨 표시',
        value: isPhone() ? 'off' : 'core',
        options: [
          { value: 'core', label: '핵심' },
          { value: 'all', label: '전체' },
          { value: 'off', label: '끔' },
        ],
        onChange: (m) => {
          V.setLabelsVisible(m !== 'off');
          H.setLabelMode(m);
        },
      });
      const camBtns = [
        button('사판 클로즈업', () => flyTo('close')),
        button('전체 보기', () => flyTo('full')),
      ];
      camBtns.forEach((b) => b.classList.add('btn-sm'));
      const grp = (label: string, kids: Array<HTMLElement | null>): HTMLElement =>
        h('div', { class: 'hel-group', attrs: { role: 'group', 'aria-label': label } }, kids);
      const cpBtn = button('조종', () => setCockpit(panel?.classList.contains('is-closed') ?? false));
      cpBtn.classList.add('btn-sm', 'hel-cp-toggle');
      let onCockpitToggle: (() => void) | null = null;
      const setCockpit = (open: boolean): void => {
        panel?.classList.toggle('is-closed', !open);
        cpBtn.setAttribute('aria-pressed', String(open));
        placePanel();
        // compact layout: re-frame the close-up so the open panel doesn't cover the swashplate
        if (matchMedia('(max-width: 900px)').matches) onCockpitToggle?.();
      };
      const camGrp = h('div', { class: 'hel-cam', attrs: { role: 'group', 'aria-label': '카메라' } }, [...camBtns, cpBtn]);
      stage.append(camGrp);
      // compact cockpit (<=900px) floats just above the control bar, wherever the bar currently sits
      function placePanel(): void {
        if (!panel) return;
        if (!matchMedia('(max-width: 900px)').matches) {
          if (panel.style.bottom) panel.style.bottom = '';
          return;
        }
        const sr = stage.getBoundingClientRect();
        const br = L.controlBar.getBoundingClientRect();
        const b = `${Math.round(sr.bottom - br.top + 8)}px`;
        if (panel.style.bottom !== b) panel.style.bottom = b;
      }
      setCockpit(!isPhone());
      L.controlBar.append(
        grp('프리셋', presetBtns),
        h('span', { class: 'hel-sep' }),
        rotorSl.el,
        h('span', { class: 'hel-sep' }),
        grp('표시', [tBody.el, tSpring.el, labSeg.el]),
      );

      function applyPreset(id: string): void {
        const p = PRESETS.find((x) => x.id === id);
        if (!p) return;
        activePreset = id;
        T.c = p.c;
        T.f = p.f;
        T.r = p.r;
        T.u = p.u;
        pedal.set(p.u);
        H.resetYaw();
        setText(presetNote, p.note);
        presetBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(PRESETS[i].id === id)));
      }

      // ------------------------------------------------------------ camera
      const camFrom = new THREE.Vector3();
      const camTo = new THREE.Vector3();
      const tgFrom = new THREE.Vector3();
      const tgTo = new THREE.Vector3();
      let tw = 1;
      let placeAcc = 0;
      let mode: 'close' | 'full' = 'close';
      const bx = new THREE.Box3();
      const bs = new THREE.Sphere();
      const vDir = new THREE.Vector3();
      const vRight = new THREE.Vector3();
      const vUp = new THREE.Vector3();
      const vC = new THREE.Vector3();
      const WUP = new THREE.Vector3(0, 1, 0);
      // Fit the whole helicopter into the part of the canvas not covered by pad / bars / camera buttons.
      function fitFull(): void {
        const hr = L.canvasHost.getBoundingClientRect();
        const W = hr.width;
        const Hh = hr.height;
        if (W < 1 || Hh < 1) return;
        const rel = (el: HTMLElement): DOMRect | null => (el.offsetParent === null ? null : el.getBoundingClientRect());
        let x0 = 12;
        let x1 = W - 12;
        let y0 = 12;
        let y1 = Hh - 12;
        const cp = panel && !matchMedia('(max-width: 900px)').matches ? rel(panel) : null;
        if (cp) x0 = Math.max(x0, cp.right - hr.left + 12);
        const br = rel(L.controlBar);
        if (br) y1 = Math.min(y1, br.top - hr.top - 8);
        const cr = rel(camGrp);
        if (cr) y0 = Math.max(y0, cr.bottom - hr.top + 8);
        const hud = rel(L.canvasHost.parentElement!.querySelector('.hud') as HTMLElement);
        if (hud && hud.top - hr.top < Hh * 0.3) y0 = Math.max(y0, hud.bottom - hr.top + 8);
        if (y1 - y0 < 60) y0 = Math.max(0, y1 - 60);
        const uw = Math.max(60, x1 - x0);
        const uh = y1 - y0;
        H.getBounds(bx);
        bx.getBoundingSphere(bs);
        vDir.set(CAM.full.pos[0] - CAM.full.target[0], CAM.full.pos[1] - CAM.full.target[1], CAM.full.pos[2] - CAM.full.target[2]).normalize();
        vRight.crossVectors(WUP, vDir).normalize();
        vUp.crossVectors(vDir, vRight).normalize();
        const cam = V.camera;
        const tv = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) / cam.zoom;
        const kpx = Hh / 2 / tv; // pixels per unit of (lateral / depth)
        const rcx = (x0 + x1) / 2 - W / 2;
        const rcy = Hh / 2 - (y0 + y1) / 2; // positive: usable centre is above canvas centre
        tgTo.copy(bs.center);
        let dist = bs.radius * 3;
        // Fit the 8 bbox corners into the usable rect: iterate distance and target shift (perspective is non-linear).
        for (let it = 0; it < 10; it++) {
          let mnX = Infinity;
          let mxX = -Infinity;
          let mnY = Infinity;
          let mxY = -Infinity;
          for (let i = 0; i < 8; i++) {
            vC.set(i & 1 ? bx.max.x : bx.min.x, i & 2 ? bx.max.y : bx.min.y, i & 4 ? bx.max.z : bx.min.z).sub(tgTo);
            const d = Math.max(0.1, dist - vC.dot(vDir));
            const px = (vC.dot(vRight) / d) * kpx;
            const py = (vC.dot(vUp) / d) * kpx;
            if (px < mnX) mnX = px;
            if (px > mxX) mxX = px;
            if (py < mnY) mnY = py;
            if (py > mxY) mxY = py;
          }
          const ex = mxX - mnX;
          const ey = mxY - mnY;
          dist *= Math.max(ex / uw, ey / uh) / 0.96;
          // move the projected extents' centre onto the usable rect's centre
          const wpp = dist / kpx;
          tgTo.addScaledVector(vRight, ((mnX + mxX) / 2 - rcx) * wpp).addScaledVector(vUp, ((mnY + mxY) / 2 - rcy) * wpp);
        }
        camTo.copy(tgTo).addScaledVector(vDir, dist);
      }
      // Compact + cockpit open: move the close-up down in world space so the subject sits above the panel.
      function closeShift(): void {
        if (!panel || panel.classList.contains('is-closed') || !matchMedia('(max-width: 900px)').matches) return;
        const hr = L.canvasHost.getBoundingClientRect();
        const pr = panel.getBoundingClientRect();
        if (hr.height < 1 || panel.offsetParent === null) return;
        const covered = Math.max(0, hr.bottom - pr.top);
        const dir = vDir.copy(camTo).sub(tgTo);
        const dist = dir.length();
        dir.normalize();
        vRight.crossVectors(WUP, dir).normalize();
        vUp.crossVectors(dir, vRight).normalize();
        const tv = Math.tan(THREE.MathUtils.degToRad(V.camera.fov) / 2) / V.camera.zoom;
        const shift = (covered / 2) * (dist * tv) / (hr.height / 2);
        camTo.addScaledVector(vUp, -shift);
        tgTo.addScaledVector(vUp, -shift);
      }
      function flyTo(k: 'close' | 'full'): void {
        camFrom.copy(V.camera.position);
        tgFrom.copy(V.controls.target);
        mode = k;
        if (k === 'full') fitFull();
        else {
          camTo.set(CAM.close.pos[0], CAM.close.pos[1], CAM.close.pos[2]);
          tgTo.set(CAM.close.target[0], CAM.close.target[1], CAM.close.target[2]);
          closeShift();
        }
        tw = 0;
        heli?.setView(k);
        camBtns[0].setAttribute('aria-pressed', String(k === 'close'));
        camBtns[1].setAttribute('aria-pressed', String(k === 'full'));
      }
      onCockpitToggle = () => {
        if (mode === 'close') flyTo('close');
      };
      // keep the full view fitted when the stage / bars change size
      let fitTimer = 0;
      const onStageResize = (): void => {
        placePanel();
        if (mode !== 'full') return;
        V.resize();
        window.clearTimeout(fitTimer);
        fitTimer = window.setTimeout(() => {
          if (mode !== 'full') return;
          fitFull();
          if (tw >= 1) {
            V.camera.position.copy(camTo);
            V.controls.target.copy(tgTo);
            V.controls.update();
          }
        }, 60);
      };
      const stageRO = new ResizeObserver(onStageResize);
      stageRO.observe(L.canvasHost);
      stageRO.observe(L.controlBar);
      cleanups.push(() => {
        stageRO.disconnect();
        window.clearTimeout(fitTimer);
      });
      const cancelTween = (): void => {
        tw = 1;
        mode = 'close'; // user took over the camera: stop auto-refitting
      };
      V.controls.addEventListener('start', cancelTween);
      cleanups.push(() => V.controls.removeEventListener('start', cancelTween));
      camBtns[0].setAttribute('aria-pressed', 'true');

      // ------------------------------------------------------------ picking
      const canvas = V.renderer.domElement;
      let downX = 0;
      let downY = 0;
      let lastMove = 0;
      const refresh = (): void => {
        showPart(hover ?? selected);
        H.setHighlight(hover, selected);
      };
      const onMove = (e: PointerEvent): void => {
        if (e.buttons !== 0) return;
        const now = performance.now();
        if (now - lastMove < 40) return;
        lastMove = now;
        const id = H.pick(e.clientX, e.clientY);
        if (id !== hover) {
          hover = id;
          canvas.style.cursor = id ? 'pointer' : '';
          refresh();
        }
      };
      const onLeave = (): void => {
        if (hover) {
          hover = null;
          canvas.style.cursor = '';
          refresh();
        }
      };
      const onDown = (e: PointerEvent): void => {
        downX = e.clientX;
        downY = e.clientY;
      };
      const select = (id: string | null): void => {
        selected = id === selected ? null : id;
        H.setLabelsActive(selected);
        refresh();
        if (selected) L.setRailOpen(true);
      };
      const onUp = (e: PointerEvent): void => {
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
        const id = H.pick(e.clientX, e.clientY);
        if (id) select(id);
        else if (selected) select(selected);
      };
      canvas.addEventListener('pointermove', onMove);
      canvas.addEventListener('pointerleave', onLeave);
      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointerup', onUp);
      cleanups.push(() => {
        canvas.removeEventListener('pointermove', onMove);
        canvas.removeEventListener('pointerleave', onLeave);
        canvas.removeEventListener('pointerdown', onDown);
        canvas.removeEventListener('pointerup', onUp);
      });
      H.onLabelClick((id) => {
        if (PARTS[id]) select(id);
      });

      // ------------------------------------------------------------ keyboard
      const KEYS = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'KeyQ', 'KeyE']);
      const onKeyDown = (e: KeyboardEvent): void => {
        if (!KEYS.has(e.code) || e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range'))) return;
        held.add(e.code);
        if (e.code.startsWith('Arrow')) e.preventDefault();
      };
      const onKeyUp = (e: KeyboardEvent): void => {
        held.delete(e.code);
      };
      const onBlur = (): void => held.clear();
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onBlur);
      const onSliderUp = (e: Event): void => {
        const t = e.target as HTMLElement;
        if (t.tagName === 'INPUT') (t as HTMLInputElement).blur();
      };
      L.controlBar.addEventListener('pointerup', onSliderUp);
      panel.addEventListener('pointerup', onSliderUp);
      cleanups.push(() => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onBlur);
        L.controlBar.removeEventListener('pointerup', onSliderUp);
        lever.removeEventListener('pointerdown', onLeverDown);
        lever.removeEventListener('pointermove', onLeverMove);
        lever.removeEventListener('pointerup', onLeverUp);
        lever.removeEventListener('pointercancel', onLeverUp);
        pad.removeEventListener('pointerdown', onPadDown);
        pad.removeEventListener('pointermove', onPadMove);
        pad.removeEventListener('pointerup', onPadUp);
        pad.removeEventListener('pointercancel', onPadUp);
        pad.removeEventListener('dblclick', onPadDbl);
      });

      // ------------------------------------------------------------ per-frame
      const inp: HeliInput = { c: 0, f: 0, r: 0, u: 0, rotorFrac: 0 };
      const KEY_STICK = 1.5;
      const KEY_COLL = 0.8;
      const KEY_PED = 1.6;
      let lastQ = '';
      let lastDial = '';
      unsub = V.onUpdate((dt) => {
        // keyboard / spring
        let stick = dragPad;
        if (held.has('KeyW')) { T.f = clamp(T.f + KEY_STICK * dt, -1, 1); stick = true; }
        if (held.has('KeyS')) { T.f = clamp(T.f - KEY_STICK * dt, -1, 1); stick = true; }
        if (held.has('KeyD')) { T.r = clamp(T.r + KEY_STICK * dt, -1, 1); stick = true; }
        if (held.has('KeyA')) { T.r = clamp(T.r - KEY_STICK * dt, -1, 1); stick = true; }
        const m = Math.hypot(T.f, T.r);
        if (m > 1) {
          T.f /= m;
          T.r /= m;
        }
        if (held.has('ArrowUp')) T.c = clamp(T.c + KEY_COLL * dt, -1, 1);
        if (held.has('ArrowDown')) T.c = clamp(T.c - KEY_COLL * dt, -1, 1);
        if (held.has('KeyE')) { T.u = clamp(T.u + KEY_PED * dt, -1, 1); pedal.set(T.u); }
        if (held.has('KeyQ')) { T.u = clamp(T.u - KEY_PED * dt, -1, 1); pedal.set(T.u); }
        if (spring && !stick) {
          T.f = Math.abs(T.f) < 0.003 ? 0 : damp(T.f, 0, 5, dt);
          T.r = Math.abs(T.r) < 0.003 ? 0 : damp(T.r, 0, 5, dt);
        }
        if (document.activeElement !== pedal.input && Math.abs(Number(pedal.get()) - T.u) > 0.004) pedal.set(T.u);

        inp.c = T.c;
        inp.f = T.f;
        inp.r = T.r;
        inp.u = T.u;
        inp.rotorFrac = fracPct / 100;

        placeAcc += dt;
        if (placeAcc > 0.2) {
          placeAcc = 0;
          placePanel();
        }
        if (tw < 1) {
          tw = Math.min(1, tw + dt / 1.1);
          const k = easeInOut(tw);
          V.camera.position.lerpVectors(camFrom, camTo, k);
          V.controls.target.lerpVectors(tgFrom, tgTo, k);
        }

        H.update(inp, dt);
        snd.v?.update(dt, fracPct / 100, T.c);

        // presets active state
        const pm = PRESETS.find((p) => Math.abs(p.c - T.c) < 0.02 && Math.abs(p.f - T.f) < 0.02 && Math.abs(p.r - T.r) < 0.02 && Math.abs(p.u - T.u) < 0.02);
        const pid = pm ? pm.id : '';
        if (pid !== activePreset) {
          activePreset = pid;
          presetBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(PRESETS[i].id === pid)));
        }

        // cockpit visuals
        leverKnob.style.top = `calc(10px + (100% - 20px) * ${((1 - T.c) / 2).toFixed(3)})`;
        padKnob.style.left = `${50 + T.r * 50}%`;
        padKnob.style.top = `${50 - T.f * 50}%`;
        setText(leverVal, `${T.c >= 0 ? '+' : '−'}${Math.abs(Math.round(T.c * 100))}%`);
        setText(padVal, `${T.f >= 0 ? '전' : '후'} ${Math.abs(Math.round(T.f * 100))} · ${T.r >= 0 ? '우' : '좌'} ${Math.abs(Math.round(T.r * 100))}`);
        lever.setAttribute('aria-valuenow', String(Math.round(T.c * 100)));

        // HUD
        setText(tagC.el.lastChild as HTMLElement, `${sgn(T.c * 100, 0)}%  θ₀ ${out.theta0.toFixed(1)}°`);
        setText(tagY.el.lastChild as HTMLElement, `A ${sgn(out.A)}°  B ${sgn(out.B)}°`);
        const rpm = Math.round((400 * fracPct) / 100);
        setText(tagR.el.lastChild as HTMLElement, `${rpm} rpm (실제 400의 ${Math.round(fracPct)}%)`);

        // chart + dial
        base.points = [0, out.theta0, 360, out.theta0];
        mkP.points = Number.isNaN(out.psiP) ? [-999, 0, -999, 0] : [out.psiP, -10, out.psiP, 30];
        mkF.points = Number.isNaN(out.psiF) ? [-999, 0, -999, 0] : [out.psiF, -10, out.psiF, 30];
        chart?.setDot(out.psi1, out.pitch1, '#FFFFFF');

        spinG.setAttribute('transform', `rotate(${(-out.psi1).toFixed(1)})`);
        const place = (el: SVGElement, deg: number, r: number): void => {
          el.setAttribute('cx', (r * Math.sin(deg * DEG)).toFixed(1));
          el.setAttribute('cy', (r * Math.cos(deg * DEG)).toFixed(1));
        };
        const dq = `${Math.round(out.psiP)}|${Math.round(out.psiF)}|${out.amp > 0.4}`;
        if (dq !== lastDial) {
          lastDial = dq;
          const hasP = !Number.isNaN(out.psiP);
          const hasF = !Number.isNaN(out.psiF);
          mP.style.display = mPt.style.display = hasP ? '' : 'none';
          mF.style.display = mFt.style.display = hasF ? '' : 'none';
          lowArrow.style.display = arc.style.display = hasF ? '' : 'none';
          if (hasP) {
            place(mP, out.psiP, 52);
            mPt.setAttribute('x', (36 * Math.sin(out.psiP * DEG)).toFixed(1));
            mPt.setAttribute('y', (36 * Math.cos(out.psiP * DEG) + 3).toFixed(1));
          }
          if (hasF) {
            place(mF, out.psiF, 52);
            mFt.setAttribute('x', (36 * Math.sin(out.psiF * DEG)).toFixed(1));
            mFt.setAttribute('y', (36 * Math.cos(out.psiF * DEG) + 3).toFixed(1));
            const lo = (out.psiF + 180) * DEG;
            lowArrow.setAttribute('x1', '0');
            lowArrow.setAttribute('y1', '0');
            lowArrow.setAttribute('x2', (24 * Math.sin(lo)).toFixed(1));
            lowArrow.setAttribute('y2', (24 * Math.cos(lo)).toFixed(1));
          }
          if (hasP && hasF) {
            const a0 = out.psiP * DEG;
            const a1 = out.psiF * DEG;
            const r = 40;
            arc.setAttribute('d', `M${(r * Math.sin(a0)).toFixed(1)},${(r * Math.cos(a0)).toFixed(1)} A${r},${r} 0 0 0 ${(r * Math.sin(a1)).toFixed(1)},${(r * Math.cos(a1)).toFixed(1)}`);
            arc.style.display = '';
          } else arc.style.display = 'none';
        }

        // rail readouts (throttled by value)
        const q = [
          T.c.toFixed(2), T.f.toFixed(2), T.r.toFixed(2), T.u.toFixed(2), out.theta0.toFixed(1), out.A.toFixed(1), out.B.toFixed(1),
          out.tilt.toFixed(1), out.servoMm[0].toFixed(0), out.servoMm[1].toFixed(0), out.servoMm[2].toFixed(0), Math.round(out.pitch1),
        ].join('|');
        const dirName = (d: number): string => {
          if (Number.isNaN(d)) return '—';
          const n = ['꼬리', '우후방', '우', '우전방', '전방', '좌전방', '좌', '좌후방'];
          return `${n[Math.round(((d % 360) + 360) % 360 / 45) % 8]} (${Math.round(d)}°)`;
        };
        setText(rdPsi, `${Math.round(out.psi1)}°`);
        setText(rdTheta, `${out.pitch1.toFixed(1)}°`);
        if (q !== lastQ) {
          lastQ = q;
          setText(ctlC.live, `레버 ${sgn(T.c * 100, 0)}% → 평균 피치 θ₀ = ${out.theta0.toFixed(1)}° (호버링 8°)`);
          setText(ctlY.live, `θ = ${out.theta0.toFixed(1)}° ${sgn(out.A)}°·cosψ ${sgn(out.B)}°·sinψ  →  디스크 기울기 ${out.tilt.toFixed(1)}°`);
          setText(ctlP.live, `테일 로터 추력 ${Math.round(out.tailT * 100)}% (50% = 호버링 균형)`);
          servoRows.forEach((s, i) => {
            const mm = out.servoMm[i];
            const k = clamp(mm / 24, -1, 1);
            s.fill.style.left = `${50 + Math.min(0, k) * 50}%`;
            s.fill.style.width = `${Math.abs(k) * 50}%`;
            setText(s.val, `${mm >= 0 ? '+' : '−'}${Math.abs(mm).toFixed(1)} mm`);
          });
          setText(rdP, Number.isNaN(out.psiP) ? '—' : `${Math.round(out.psiP)}° (${dirName(out.psiP)})`);
          setText(rdF, Number.isNaN(out.psiF) ? '—' : `${Math.round(out.psiF)}° (${dirName(out.psiF)})`);
          setText(rdLow, dirName(out.psiLow));
          setText(fit, `θ₀ ${out.theta0.toFixed(1)}° · A ${sgn(out.A)}° · B ${sgn(out.B)}° · 진폭 ${out.amp.toFixed(1)}° — 피치 링크가 실제로 만드는 값(사판 평면 → 링크 → 혼)에서 읽은 값`);
          setText(torqueLive, `메인 토크 ${Math.round((0.5 + 0.5 * out.c) * 100)}% · 테일 추력 ${Math.round(out.tailT * 100)}% → 요 회전 ${out.yawRate >= 0 ? '좌' : '우'} ${Math.abs(out.yawRate / DEG).toFixed(1)}°/s`);
        }
      });

      H.setLabelMode(labSeg.get());
      V.setLabelsVisible(labSeg.get() !== 'off');
      if (window.innerWidth <= 900) L.setRailOpen(false);
    },

    unmount() {
      snd.dispose();
      unsub?.();
      unsub = null;
      for (const fn of cleanups.splice(0)) fn();
      panel?.remove();
      panel = null;
      heli?.dispose();
      heli = null;
      chart?.dispose();
      chart = null;
      viewer?.dispose();
      viewer = null;
      layout?.dispose();
      layout = null;
    },
  };
}
