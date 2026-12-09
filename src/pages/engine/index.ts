import * as THREE from 'three';
import type { Page } from '../../router';
import { audio } from '../../core/audio';
import { EngineVoice } from './audio';
import { Viewer } from '../../core/Viewer';
import { DEG, clamp, damp } from '../../core/math';
import { createLayout, hudTag, isPhone, type PageLayout } from '../../ui/layout';
import { button, card, h, icons, iconButton, phaseStepper, segmented, slider, toggle } from '../../ui/controls';
import { MiniChart, type ChartPath } from '../../ui/chart';
import { buildEngine, type EngineScene } from './scene';
import { quiz } from '../../ui/quiz';
import { COMPARE_ROWS, INJECTOR, PV_NOTE, QUIZ, FIRING_NOTE, PARTS, PART_HINT, STROKES, STROKES_DIESEL, STROKE_NAMES, STROKE_START_DEG } from './content';
import { RATIO, RATIO_D, cyclePath, cyclePathDiesel, pressure, volume, type FuelMode } from './pv';
import './engine.css';

const REAL_SCALE = 50; // learning rpm → "real" rpm readout
const FIRING_SEQ = [0, 2, 3, 1]; // cylinders 1-3-4-2 (0-based)
const SVG_NS = 'http://www.w3.org/2000/svg';
const STROKE_COLOR = ['#4FC3F7', '#FFB547', '#FF4D2E', '#9AA3A8'];
const PV_TICKS = {
  gasoline: { lin: [0, 20, 40, 60], log: [1, 2, 5, 10, 20, 50], linMax: 65, logMin: 0.7, logMax: 70, x: [1, 5, 10.5], xMax: 11 },
  diesel: { lin: [0, 35, 70, 105, 140], log: [1, 3, 10, 30, 100], linMax: 140, logMin: 0.7, logMax: 160, x: [1, 6, 12, 18], xMax: 19 },
};

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

export default function create(): Page {
  let viewer: Viewer | null = null;
  let layout: PageLayout | null = null;
  let engine: EngineScene | null = null;
  let chart: MiniChart | null = null;
  let unsub: (() => void) | null = null;
  let disposed = false;
  const snd = audio.attach((c, o) => new EngineVoice(c, o));
  const cleanups: Array<() => void> = [];

  return {
    async mount(root) {
      disposed = false;
      layout = createLayout(root, {
        kicker: 'MODULE 01',
        title: '4행정 엔진',
        subtitle: '직렬 4기통 엔진의 흡입·압축·폭발·배기 — 가솔린 / 디젤',
      });
      const L = layout;
      viewer = new Viewer(L.canvasHost, { grid: true, gridSize: 4, fov: 38 });
      const V = viewer;
      V.grid.position.y = -0.14;
      V.controls.minDistance = 0.25;
      V.controls.maxDistance = 4;
      V.controls.maxPolarAngle = Math.PI * 0.62;

      // lighting on top of the Viewer's key light + environment
      V.keyLight.position.set(0.8, 1.6, 1.2);
      V.keyLight.intensity = 1.8;
      const hemi = new THREE.HemisphereLight(0xbfd4e0, 0x1a2024, 0.55);
      const fill = new THREE.DirectionalLight(0x9fc4dd, 0.7);
      fill.position.set(-1.2, 0.6, -0.8);
      V.scene.add(hemi, fill);

      // ---------------------------------------------------------------- state
      let theta = 0; // cylinder-1 cycle angle, deg [0, 720)
      let playing = true;
      let rpm = 30; // slow "learning" rpm
      let stepTarget: number | null = null;
      let showReal = false;
      let selected: string | null = null;
      let hover: string | null = null;
      let zoomMul = 1;
      let zoomTarget = 1;
      // exploded view: raise the look-at point so cams/plugs (+0.58 in y) fit above the bottom control bar
      const EXPLODED_ZOOM = 2.7;
      const EXPLODED_SHIFT_Y = 0.2;
      let shiftTarget = 0;
      let shiftCur = 0;
      let focusTimer = 0;
      let fuel: FuelMode = 'gasoline';
      const strokeSet = (): typeof STROKES | typeof STROKES_DIESEL => (fuel === 'diesel' ? STROKES_DIESEL : STROKES);
      cleanups.push(() => window.clearTimeout(focusTimer));

      let lastStroke = -1;
      let hintShown = sessionStorage.getItem('rivet-eng-hint') === '1';

      // ---------------------------------------------------------------- HUD
      const loading = hudTag('LOADING', '부품 불러오는 중…');
      L.hud.append(loading.el);
      const cylTags = [0, 1, 2, 3].map((i) => hudTag(`CYL ${i + 1}`, '—'));
      const rpmTag = hudTag('RPM', '');
      rpmTag.el.classList.add('is-minor');

      // ---------------------------------------------------------------- rail: strokes
      // fuel mode
      const fuelCard = card('연료 방식', '01');
      const fuelSeg = segmented<FuelMode>({
        ariaLabel: '연료 방식',
        value: 'gasoline',
        options: [
          { value: 'gasoline', label: '가솔린' },
          { value: 'diesel', label: '디젤' },
        ],
        onChange: (m) => applyFuel(m),
      });
      const crVal = h('b', { text: `${RATIO} : 1` });
      const crSub = h('small', { text: '점화 플러그 · 스파크 점화' });
      fuelCard.body.append(
        h('div', { class: 'fuel-row' }, [h('span', { class: 'eng-lab', text: '연료' }), fuelSeg.el, h('div', { class: 'fuel-cr' }, [h('small', { text: '압축비' }), crVal, crSub])]),
      );
      const stepperCard = card('4행정 사이클 · 1번 실린더', '03');
      const stepper = phaseStepper(
        STROKES.map((s) => ({ label: s.name, sub: s.sub })),
        (i) => goStroke(i),
      );
      stepper.el.querySelectorAll('button').forEach((b, i) => b.setAttribute('data-stroke', String(i)));
      const stepDesc = h('p', { class: 'eng-desc' });
      stepperCard.body.append(stepper.el, stepDesc);

      // crank dial
      const dialCard = card('크랭크 각도', '04');
      const dialSvg = svg('svg', { viewBox: '-60 -60 120 120', 'aria-hidden': 'true' });
      dialSvg.append(svg('circle', { class: 'dial-ring', cx: '0', cy: '0', r: '54' }));
      for (let a = 0; a < 360; a += 15) {
        const major = a % 90 === 0;
        const r0 = major ? 44 : 49;
        const rad = a * DEG;
        dialSvg.append(
          svg('line', {
            class: 'dial-tick' + (major ? ' major' : ''),
            x1: String(Math.sin(rad) * r0),
            y1: String(-Math.cos(rad) * r0),
            x2: String(Math.sin(rad) * 53),
            y2: String(-Math.cos(rad) * 53),
          }),
        );
      }
      for (const [a, t] of [[0, '0°'], [90, '90°'], [180, '180°'], [270, '270°']] as const) {
        const rad = a * DEG;
        const tx = svg('text', { class: 'dial-text', x: String(Math.sin(rad) * 34), y: String(-Math.cos(rad) * 34 + 3) });
        tx.textContent = t;
        dialSvg.append(tx);
      }
      const camHand = svg('line', { class: 'dial-cam', x1: '0', y1: '0', x2: '0', y2: '-38' });
      const crankHand = svg('line', { class: 'dial-crank', x1: '0', y1: '0', x2: '0', y2: '-44' });
      dialSvg.append(camHand, crankHand, svg('circle', { class: 'dial-hub', cx: '0', cy: '0', r: '4' }));
      const dialEl = h('div', { class: 'dial', attrs: { role: 'img', 'aria-label': '크랭크 각도 다이얼' } });
      dialEl.append(dialSvg);
      const crankVal = h('b', { text: '0°' });
      const cycleVal = h('small', { text: '사이클 0 / 720°' });
      const camVal = h('small', { text: '캠축 0°' });
      const legend = h('div', { class: 'dial-legend' });
      legend.innerHTML = '<small><i></i>크랭크 &nbsp; <i class="cam"></i>캠축(1/2 속도)</small>';
      dialCard.body.append(h('div', { class: 'dial-row' }, [dialEl, h('div', { class: 'dial-read' }, [h('div', {}, [crankVal, cycleVal]), camVal, legend])]));

      // firing order
      const fireCard = card('점화 순서 1-3-4-2', '05');
      const fireCells = FIRING_SEQ.map((c) => {
        const b = h('b', { text: String(c + 1) });
        const s = h('span', { text: '—' });
        const el = h('div', { class: 'fire-cell', attrs: { 'data-stroke': '0' } }, [h('small', { text: 'CYL' }), b, s]);
        return { c, el, s };
      });
      const fireNote = h('p', { class: 'fire-note', text: FIRING_NOTE });
      const FIRING_NOTE_D = '점화 순서 1-3-4-2: 디젤도 같은 순서로 크랭크 180°마다 한 실린더씩 연료를 분사해 착화합니다. 스파크 대신 분사 시점이 "점화 시기"입니다.';
      fireCard.body.append(h('div', { class: 'fire-row' }, fireCells.map((f) => f.el)), fireNote);

      // P-V
      const pvCard = card('P-V 선도 · 1번 실린더', '06');
      let logP = false;
      chart = new MiniChart({ xMin: 0, xMax: 11, yMin: 0, yMax: 65, xLabel: 'V / Vc', yLabel: 'P (bar)', grid: 4, xTicks: PV_TICKS.gasoline.x, yTicks: PV_TICKS.gasoline.lin });
      chart.setAriaLabel('1번 실린더의 압력-부피 선도');
      /** Cycle outline split into 4 stroke-coloured legs (+ pumping loop), plus an unstroked fill. */
      const pvPaths = (d: boolean): ChartPath[] => {
        const pts = d ? cyclePathDiesel() : cyclePath();
        const nc = 49 * 2; // compression leg = first 49 points (n = 48)
        const hot = pts.slice(nc - 2);
        const rc = d ? RATIO_D : RATIO;
        const pEx = pressure(300, 1, fuel);
        const pIn = pressure(450, 1, fuel);
        return [
          { points: pts, color: 'rgba(0,0,0,0)', width: 1, closed: true, fill: d ? 'rgba(127, 214, 194, 0.12)' : 'rgba(255, 122, 26, 0.12)' },
          { points: [1, pIn, rc, pIn], color: STROKE_COLOR[0], width: 1.75 },
          { points: pts.slice(0, nc), color: STROKE_COLOR[1], width: 2 },
          { points: hot, color: STROKE_COLOR[2], width: 2 },
          { points: [hot[hot.length - 2], hot[hot.length - 1], rc, pEx, 1, pEx], color: STROKE_COLOR[3], width: 1.75 },
        ];
      };
      const applyPvAxes = (): void => {
        const t = PV_TICKS[fuel];
        chart?.setBounds({ xMax: t.xMax, xTicks: t.x, yLog: logP, yMin: logP ? t.logMin : 0, yMax: logP ? t.logMax : t.linMax, yTicks: logP ? t.log : t.lin, yLabel: logP ? 'P (bar, log)' : 'P (bar)' });
      };
      const pvScale = segmented<'lin' | 'log'>({
        ariaLabel: 'P축 스케일',
        value: 'lin',
        options: [
          { value: 'lin', label: '선형 P' },
          { value: 'log', label: '로그 P' },
        ],
        onChange: (m) => {
          logP = m === 'log';
          applyPvAxes();
        },
      });
      const pvLive = h('p', { class: 'pv-live', attrs: { 'aria-live': 'off' }, text: 'P — bar · V/Vc — · 크랭크 —°' });
      chart.setPaths(pvPaths(false));
      const pvNote = h('p', { class: 'pv-note', text: PV_NOTE.gasoline });
      pvCard.body.append(chart.el, pvLive, h('div', { class: 'pv-tools' }, [h('span', { class: 'eng-lab', text: '축' }), pvScale.el]), pvNote);

      // gasoline vs diesel comparison
      const cmpCard = card('가솔린 vs 디젤', '07');
      const cmp = h('table', { class: 'cmp-table' });
      cmp.append(h('thead', {}, [h('tr', {}, [h('th', { text: '' }), h('th', { text: '가솔린' }), h('th', { text: '디젤' })])]));
      cmp.append(h('tbody', {}, COMPARE_ROWS.map((r) => h('tr', {}, [h('th', { text: r[0] }), h('td', { text: r[1] }), h('td', { text: r[2] })]))));
      cmpCard.body.append(cmp);
      const cmpCols = (): void => {
        cmp.classList.toggle('is-diesel', fuel === 'diesel');
        cmp.classList.toggle('is-gasoline', fuel === 'gasoline');
      };
      cmpCols();

      // part card
      const partCard = card('부품 정보', '08');
      partCard.el.classList.add('part-card');
      const showPart = (id: string | null): void => {
        const body = partCard.body;
        body.textContent = '';
        const p = id ? (id === 'plug' && fuel === 'diesel' ? INJECTOR : PARTS[id]) : null;
        if (!p) {
          body.append(h('div', { class: 'empty-note' }, [h('strong', { text: '부품을 선택하세요' }), PART_HINT]));
          return;
        }
        body.append(
          h('div', { class: 'part-name' }, [h('h3', { text: p.name }), h('small', { text: p.en.toUpperCase() })]),
          h('p', { text: p.role }),
          h('dl', { class: 'kv' }, [h('dt', { text: '재질' }), h('dd', { text: p.material })]),
          h('div', { class: 'part-fact' }, [h('b', { text: '알아두기' }), p.fact]),
        );
      };
      showPart(null);

      L.rail.append(fuelCard.el, stepperCard.el, dialCard.el, fireCard.el, pvCard.el, cmpCard.el, partCard.el);
      const quizCard = card('확인 퀴즈', '09');
      const quizCtl = quiz(QUIZ, { title: '개념 확인' });
      quizCard.body.append(quizCtl.el);
      cleanups.push(() => quizCtl.dispose());
      L.rail.append(quizCard.el);

      // ---------------------------------------------------------------- control bar
      const playBtn = iconButton({
        icon: icons.pause,
        label: '일시정지',
        onClick: () => {
          if (stepTarget !== null) stepTarget = null;
          setPlaying(!playing);
        },
      });
      const resetBtn = iconButton({
        icon: icons.reset,
        label: '처음으로',
        onClick: () => {
          stepTarget = null;
          theta = 0;
        },
      });
      const fmtRpm = (v: number): string => (showReal ? String(Math.round(v * REAL_SCALE)) : String(v));
      const speed = slider({
        label: '속도',
        min: 6,
        max: 120,
        step: 1,
        value: rpm,
        unit: 'rpm',
        format: fmtRpm,
        onInput: (v) => {
          rpm = v;
          if (stepTarget === null && !playing) setPlaying(true);
        },
      });
      const realToggle = toggle({
        label: '실제값',
        checked: false,
        onChange: (c) => {
          showReal = c;
          speed.setUnit(c ? 'RPM' : 'rpm');
          speed.set(rpm);
        },
      });
      const stepBtns = STROKE_NAMES.map((n, i) => {
        const b = button(n, () => goStroke(i));
        b.classList.add('btn-sm');
        b.setAttribute('data-stroke', String(i));
        b.setAttribute('aria-label', `${n} 행정으로 이동 (1번 실린더)`);
        return b;
      });
      const mkToggle = (label: string, checked: boolean, fn: (c: boolean) => void) => toggle({ label, checked, onChange: fn });
      const tCut = mkToggle('단면', true, (c) => engine?.setCutaway(c));
      const tXray = mkToggle('X-ray', false, (c) => engine?.setXray(c));
      const tExp = mkToggle('분해도', false, (c) => {
        engine?.setExploded(c);
        zoomTarget = c ? EXPLODED_ZOOM : 1;
        shiftTarget = c ? EXPLODED_SHIFT_Y : 0;
      });
      const labSeg = segmented<'core' | 'all' | 'off'>({
        ariaLabel: '라벨 표시',
        value: isPhone() ? 'off' : 'core',
        options: [
          { value: 'core', label: '핵심' },
          { value: 'all', label: '전체' },
          { value: 'off', label: '끔' },
        ],
        onChange: (m) => setLabelMode(m),
      });
      const scrub = slider({
        label: '크랭크각',
        min: 0,
        max: 720,
        step: 1,
        value: 0,
        unit: '',
        format: (v) => `${Math.round(v)}°`,
        onInput: (v) => {
          stepTarget = null;
          setPlaying(false);
          theta = v;
          if (v >= 700 || v <= 15) maybeHint();
        },
      });
      scrub.el.classList.add('eng-scrub');
      L.controlBar.append(
        h('div', { class: 'eng-group' }, [playBtn.el, resetBtn.el, speed.el, realToggle.el]),
        h('span', { class: 'eng-sep' }),
        scrub.el,
        h('span', { class: 'eng-sep' }),
        h('div', { class: 'eng-group', attrs: { role: 'group', 'aria-label': '행정 스텝' } }, stepBtns),
        h('span', { class: 'eng-sep' }),
        h('div', { class: 'eng-group' }, [tCut.el]),
      );
      const viewCard = card('보기 옵션', '02');
      viewCard.body.append(
        h('div', { class: 'view-opts' }, [
          h('div', { class: 'view-row' }, [h('span', { class: 'eng-lab', text: '라벨' }), labSeg.el]),
          h('div', { class: 'view-row' }, [tXray.el, tExp.el]),
        ]),
      );
      fuelCard.el.after(viewCard.el);
      // close-up camera toggle + hint toast
      const stage = L.hud.parentElement as HTMLElement;
      let closeUp = false;
      let camTween: { pos: THREE.Vector3; tgt: THREE.Vector3 } | null = null;
      const savedPos = new THREE.Vector3();
      const savedTgt = new THREE.Vector3();
      const CLOSE_POS = new THREE.Vector3(0.03, 0.232, 0.17);
      const CLOSE_TGT = new THREE.Vector3(0, 0.224, 0);
      const zoomSeg = segmented<'default' | 'close'>({
        ariaLabel: '카메라 시점',
        value: 'default',
        options: [
          { value: 'default', label: '기본 뷰' },
          { value: 'close', label: '1번 실린더 확대' },
        ],
        onChange: (m) => setCloseUp(m === 'close'),
      });
      const zoomBox = h('div', { class: 'eng-zoom' }, [zoomSeg.el]);
      const hint = h('div', { class: 'eng-hint', attrs: { role: 'status' }, text: "분사를 자세히 보려면 '1번 실린더 확대'" });
      stage.append(zoomBox, hint);
      cleanups.push(() => window.clearTimeout(hintTimer));
      let hintTimer = 0;
      function maybeHint(): void {
        if (fuel !== 'diesel' || closeUp || hintShown) return;
        hintShown = true;
        sessionStorage.setItem('rivet-eng-hint', '1');
        hint.dataset.show = 'true';
        window.clearTimeout(hintTimer);
        hintTimer = window.setTimeout(() => (hint.dataset.show = 'false'), 4500);
      }
      function setCloseUp(on: boolean): void {
        if (on === closeUp) return;
        if (on) {
          savedPos.copy(V.camera.position);
          savedTgt.copy(V.controls.target);
          camTween = { pos: CLOSE_POS, tgt: CLOSE_TGT };
          V.controls.minDistance = 0.05;
          hint.dataset.show = 'false';
        } else {
          camTween = { pos: savedPos, tgt: savedTgt };
          V.controls.minDistance = 0.25;
        }
        closeUp = on;
        zoomSeg.set(on ? 'close' : 'default');
        zoomTarget = zoomMul = 1;
        shiftTarget = shiftCur = 0;
      }
      function applyFuel(m: FuelMode): void {
        fuel = m;
        const d = m === 'diesel';
        engine?.setDiesel(d);
        applyPvAxes();
        chart?.setPaths(pvPaths(d));
        pvNote.textContent = d ? PV_NOTE.diesel : PV_NOTE.gasoline;
        crVal.textContent = `${d ? RATIO_D : RATIO} : 1`;
        crSub.textContent = d ? '인젝터 · 압축 착화' : '점화 플러그 · 스파크 점화';
        stepper.el.querySelectorAll('.step-sub').forEach((el, i) => (el.textContent = strokeSet()[i].sub));
        lastStroke = -1; // force stroke text refresh
        fireNote.textContent = d ? FIRING_NOTE_D : FIRING_NOTE;
        cmpCols();
        refreshCard();
      }
      function setLabelMode(m: 'core' | 'all' | 'off'): void {
        V.setLabelsVisible(m !== 'off');
        engine?.setLabelMode(m);
      }

      function setPlaying(p: boolean): void {
        playing = p;
        playBtn.setIcon(p ? icons.pause : icons.play);
        playBtn.setLabel(p ? '일시정지' : '재생');
      }
      function goStroke(i: number): void {
        if (i === 2) maybeHint();
        stepTarget = STROKE_START_DEG[i];
        setPlaying(false);
        engine?.pulseCyl1();
        cylTags[0].el.classList.add('is-focus');
        window.clearTimeout(focusTimer);
        focusTimer = window.setTimeout(() => cylTags[0].el.classList.remove('is-focus'), 2200);
      }

      // ---------------------------------------------------------------- camera
      V.camera.position.set(-0.3, 0.62, 0.95);
      V.controls.target.set(0.14, 0.13, 0);

      // ---------------------------------------------------------------- scene
      const built = await buildEngine(V);
      if (disposed) {
        built.dispose();
        return;
      }
      engine = built;
      loading.el.remove();
      L.hud.append(...cylTags.map((t) => t.el), rpmTag.el);
      V.controls.target.set(0.11, 0.11, 0);
      V.camera.position.set(0.11, 0.11, 0).add(new THREE.Vector3(0.35, 0.19, 0.9).multiplyScalar(1.08));
      V.controls.update();
      const baseDist = V.camera.position.distanceTo(V.controls.target);
      engine.setCutaway(tCut.get());
      setLabelMode(labSeg.get());
      engine.onLabelClick((id) => select(id));

      function select(id: string | null): void {
        selected = id === selected ? null : id;
        engine?.setLabelsActive(selected);
        refreshCard();
        if (selected) L.setRailOpen(true);
      }
      function refreshCard(): void {
        showPart(hover ?? selected);
        engine?.setHighlight(hover, selected);
      }

      // ---------------------------------------------------------------- picking
      const canvas = V.renderer.domElement;
      let downX = 0;
      let downY = 0;
      const onMove = (e: PointerEvent): void => {
        if (e.buttons !== 0 || !engine) return;
        const id = engine.pickPart(e.clientX, e.clientY);
        if (id !== hover) {
          hover = id;
          canvas.style.cursor = id ? 'pointer' : '';
          refreshCard();
        }
      };
      const onLeave = (): void => {
        if (hover) {
          hover = null;
          canvas.style.cursor = '';
          refreshCard();
        }
      };
      const onDown = (e: PointerEvent): void => {
        downX = e.clientX;
        downY = e.clientY;
      };
      const onUp = (e: PointerEvent): void => {
        if (!engine || Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
        const id = engine.pickPart(e.clientX, e.clientY);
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

      const onKey = (e: KeyboardEvent): void => {
        if (e.code === 'Space' && e.target === document.body) {
          e.preventDefault();
          playBtn.el.click();
        }
      };
      window.addEventListener('keydown', onKey);
      cleanups.push(() => window.removeEventListener('keydown', onKey));

      // ---------------------------------------------------------------- per-frame
      let lastDial = -1;
      let lastRpmText = '';
      let lastLive = '';
      const strokeIdx = [-1, -1, -1, -1];
      const dir = new THREE.Vector3();

      unsub = V.onUpdate((dt) => {
        const eng = engine;
        if (!eng) return;
        // time integration
        if (stepTarget !== null) {
          let rem = (stepTarget - theta) % 720;
          if (rem < 0) rem += 720;
          if (rem < 0.35 || rem > 719.65) {
            theta = stepTarget;
            stepTarget = null;
          } else {
            theta += Math.min(rem, clamp(rem * 2.6, 30, 330) * dt);
          }
        } else if (playing) {
          theta += rpm * 6 * dt;
        }
        theta = ((theta % 720) + 720) % 720;

        eng.update(theta, dt);
        snd.v?.update(theta, rpm, fuel === 'diesel');

        // camera tween (close-up <-> default)
        if (camTween) {
          V.camera.position.x = damp(V.camera.position.x, camTween.pos.x, 5, dt);
          V.camera.position.y = damp(V.camera.position.y, camTween.pos.y, 5, dt);
          V.camera.position.z = damp(V.camera.position.z, camTween.pos.z, 5, dt);
          V.controls.target.x = damp(V.controls.target.x, camTween.tgt.x, 5, dt);
          V.controls.target.y = damp(V.controls.target.y, camTween.tgt.y, 5, dt);
          V.controls.target.z = damp(V.controls.target.z, camTween.tgt.z, 5, dt);
          if (V.camera.position.distanceTo(camTween.pos) < 0.0008 && V.controls.target.distanceTo(camTween.tgt) < 0.0008) {
            V.camera.position.copy(camTween.pos);
            V.controls.target.copy(camTween.tgt);
            camTween = null;
          }
          V.controls.update();
        }

        // zoom out for the exploded view (relative, keeps user orbit)
        if (Math.abs(zoomMul - zoomTarget) > 0.001) {
          const next = damp(zoomMul, zoomTarget, 4, dt);
          const ratio = next / zoomMul;
          zoomMul = next;
          dir.subVectors(V.camera.position, V.controls.target).multiplyScalar(ratio);
          V.camera.position.copy(V.controls.target).add(dir);
          V.controls.maxDistance = Math.max(4, baseDist * 4);
        }

        if (Math.abs(shiftCur - shiftTarget) > 0.0004) {
          const nextShift = damp(shiftCur, shiftTarget, 4, dt);
          const dy = nextShift - shiftCur;
          shiftCur = nextShift;
          V.camera.position.y += dy;
          V.controls.target.y += dy;
          V.controls.update();
        }

        // HUD
        for (let c = 0; c < 4; c++) {
          const s = eng.stroke[c];
          if (s !== strokeIdx[c]) {
            strokeIdx[c] = s;
            cylTags[c].set(`CYL ${c + 1}`, STROKE_NAMES[s]);
            cylTags[c].el.dataset.stroke = String(s);
          }
        }
        const rpmText = showReal ? `${Math.round(rpm * REAL_SCALE)} RPM (환산)` : `${rpm} rpm (학습용)`;
        if (rpmText !== lastRpmText) {
          lastRpmText = rpmText;
          rpmTag.set('RPM', rpmText);
        }

        // stroke stepper (cylinder 1)
        const s0 = eng.stroke[0];
        if (s0 !== lastStroke) {
          lastStroke = s0;
          stepper.setActive(s0);
          stepDesc.textContent = '';
          stepDesc.append(h('b', { text: strokeSet()[s0].en }), strokeSet()[s0].desc);
          stepBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(i === s0)));
        }

        // firing order indicator
        for (const f of fireCells) {
          const st = eng.stroke[f.c];
          const nm = STROKE_NAMES[st];
          if (f.s.textContent !== nm) f.s.textContent = nm;
          f.el.dataset.stroke = String(st);
          f.el.classList.toggle('is-firing', st === 2);
        }

        // scrub slider follows the cycle angle
        const th = Math.round(theta);
        if (scrub.get() !== th && document.activeElement !== scrub.input) scrub.set(th);

        // dial
        const crankDeg = theta % 360;
        const dq = Math.round(theta * 2);
        if (dq !== lastDial) {
          lastDial = dq;
          crankHand.setAttribute('transform', `rotate(${crankDeg.toFixed(1)})`);
          camHand.setAttribute('transform', `rotate(${(theta / 2).toFixed(1)})`);
          crankVal.textContent = `${Math.round(crankDeg)}°`;
          cycleVal.textContent = `사이클 ${Math.round(theta)} / 720°`;
          camVal.textContent = `캠축 ${Math.round(theta / 2)}°`;
        }

        // P-V dot (cylinder 1)
        const v = volume(eng.disp[0], fuel);
        const pNow = pressure(eng.alpha[0], v, fuel);
        chart?.setDot(v, pNow, STROKE_COLOR[s0]);
        const lt = `P ${pNow.toFixed(1)} bar · V/Vc ${v.toFixed(2)} · 크랭크 ${Math.round(eng.alpha[0])}°`;
        if (lt !== lastLive) {
          lastLive = lt;
          pvLive.textContent = lt;
        }
      });
    },

    unmount() {
      disposed = true;
      snd.dispose();
      unsub?.();
      unsub = null;
      for (const fn of cleanups.splice(0)) fn();
      engine?.dispose();
      engine = null;
      chart?.dispose();
      chart = null;
      viewer?.dispose();
      viewer = null;
      layout?.dispose();
      layout = null;
    },
  };
}
